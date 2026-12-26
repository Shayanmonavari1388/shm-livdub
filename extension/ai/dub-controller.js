/**
 * Dub controller: one live dubbing session.
 * Wires the audio engine to a provider session and reports events upward.
 */
import { FAILURE, SESSION_STATE } from '../core/constants.js';
import { classifyFailure, retryDecision } from '../api-manager/errors.js';
import { createProviderSession, providerDescriptor } from '../providers/registry.js';
import { LineHistory } from '../subtitle/transcript-buffer.js';

/**
 * True when a setting is part of the socket setup, so a running session must
 * be reopened. Volume, mix mode and subtitle style apply without a restart.
 */
export function needsNewSession(previous, next) {
  if (!previous || !next) return false;
  const a = previous.session;
  const b = next.session;
  return (
    a.providerId !== b.providerId ||
    a.targetLang !== b.targetLang ||
    a.echoTargetLanguage !== b.echoTargetLanguage ||
    a.systemInstruction !== b.systemInstruction ||
    previous.audio.voiceName !== next.audio.voiceName ||
    previous.advanced.contextCompression !== next.advanced.contextCompression
  );
}

/**
 * True when the failure says the model itself cannot be used. A handshake
 * timeout is only a model problem after a retry: one slow network start must
 * not switch the user's key from live translation to a slow cascade model.
 */
export function isModelProblem(kind, message, timeouts = 0) {
  if (kind === FAILURE.INVALID) return true;
  if (kind === FAILURE.TRANSIENT && /setup-timeout/.test(String(message || ''))) {
    return timeouts >= 2;
  }
  return false;
}

export class DubController {
  /**
   * @param {{settings:object, audio:object, key:object, secret:string,
   *          emit:Function, requestFailover:Function}} options
   */
  constructor({ settings, audio, key, secret, emit, requestFailover, requestModelFallback, sessionOptions }) {
    this.settings = settings;
    // Extra options for the provider session, e.g. the online key used by a
    // hybrid local plan. It never contains the local runtime token.
    this.sessionOptions = sessionOptions || {};
    this.audio = audio;
    this.key = key;
    this.secret = secret;
    this.emit = emit || (() => {});
    this.requestFailover = requestFailover || (async () => null);
    this.requestModelFallback = requestModelFallback || (async () => null);
    this.triedModels = [];
    this.modelTries = 0;
    this.setupTimeouts = 0;

    this.session = null;
    this.lines = new LineHistory({ maxLines: settings.subtitles.maxLines });
    this.state = SESSION_STATE.IDLE;
    this.startedAt = 0;
    this.attempt = 0;
    this.excludeIds = [];
    this.lastError = null;
    this.usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    this.stats = { sentBytes: 0, recvBytes: 0, reconnects: 0, lines: 0 };
    this.subtitleTimer = null;
    this.failoverTimer = null;
    this.settingsTimer = null;
    this.pendingSettingsRestart = false;
    this.restarting = false;
    this.restartCount = 0;
    this.pendingSource = '';
    this.pendingTarget = '';
    this.closed = false;
  }

  async start(streamId) {
    this.closed = false;
    this.startedAt = Date.now();
    this.attempt = 0;
    this.restartCount = 0;
    this.recoveries = 0;
    this.pendingSettingsRestart = false;
    this.excludeIds = [];
    this.triedModels = [];
    this.modelTries = 0;
    this.#setState(SESSION_STATE.STARTING, 'starting');
    const info = await this.audio.start(streamId, this.settings);
    this.#emit({ type: 'audio-ready', info });
    await this.#openSession();
  }

  async #openSession() {
    this.excludeIds = [];
    this.setupTimeouts = 0;
    let attempt = 0;
    const maxAttempts = this.settings.keys.maxAttempts;
    let lastError = null;

    while (attempt < maxAttempts && !this.closed) {
      attempt += 1;
      this.attempt = attempt;
      try {
        await this.#createAndStart();
        return;
      } catch (error) {
        const kind = error.kind || classifyFailure({ message: error.message, httpStatus: error.httpStatus });
        const message = error.message || String(error);
        lastError = { kind, message };
        this.#emit({ type: 'error', kind, message, attempt });
        this.setupTimeouts = /setup-timeout/.test(message) ? this.setupTimeouts + 1 : 0;
        // A model that this key may not use is not a key failure: try the next
        // model of the same key before touching the key list.
        if (isModelProblem(kind, message, this.setupTimeouts) && (await this.#tryNextModel())) {
          attempt -= 1;
          continue;
        }
        const decision = retryDecision(kind, attempt, maxAttempts);
        if (!decision.retry) break;
        if (decision.rotate) {
          this.excludeIds.push(this.key.id);
          const next = await this.requestFailover({ excludeIds: this.excludeIds, kind });
          if (!next || !next.ok) {
            lastError = { kind: FAILURE.CONFIG, message: next ? next.reason : 'no-key' };
            break;
          }
          this.key = next.record;
          this.secret = next.secret;
        } else {
          await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
        }
      }
    }

    this.#setState(SESSION_STATE.ERROR, lastError ? lastError.message : 'unknown');
    this.lastError = lastError;
    this.#emit({ type: 'fatal', error: lastError });
    await this.audio.stop();
    this.#finish(lastError);
  }

  async #createAndStart() {
    const descriptor = providerDescriptor(this.key.providerId) || {};
    const model = this.key.model || descriptor.defaultModel;
    this.#setState(SESSION_STATE.CONNECTING, 'connecting');
    const session = createProviderSession({
      providerId: this.key.providerId,
      model,
      settings: this.settings,
      secret: this.secret,
      ...this.sessionOptions,
      callbacks: {
        onStatus: (status) => this.#handleStatus(status),
        onAudio: ({ pcm, sampleRate }) => this.audio.playPcm(pcm, sampleRate),
        onSubtitle: (event) => this.#handleSubtitle(event),
        onUsage: (usage) => {
          this.usage.inputTokens += usage.inputTokens || 0;
          this.usage.outputTokens += usage.outputTokens || 0;
          this.usage.totalTokens += usage.totalTokens || 0;
          this.#emit({ type: 'usage', usage: this.usage });
        },
        onError: (error) => this.#handleError(error),
        onStats: (stats) => {
          this.stats.sentBytes = stats.sentBytes;
          this.stats.recvBytes = stats.recvBytes;
          this.stats.reconnects = stats.reconnects;
          this.#emit({ type: 'stats', stats: this.stats });
        },
        onInterrupt: () => {
          this.audio.clearPlayback();
          this.#emit({ type: 'interrupt' });
        },
        onKeyFailover: async () => {
          if (!this.settings.keys.autoSelect) return;
          const next = await this.requestFailover({ excludeIds: this.excludeIds, kind: 'transient' });
          if (next && next.ok) {
            this.key = next.record;
            this.secret = next.secret;
            this.#emit({ type: 'key-rotated', keyId: next.record.id, name: next.record.name });
          }
        },
      },
    });
    this.session = session;
    await session.start();
    this.#emit({ type: 'key-in-use', keyId: this.key.id, name: this.key.name, model });
  }

  #handleStatus({ state, message }) {
    if (state === SESSION_STATE.LIVE) {
      // The session is healthy again: the recovery budget starts over.
      this.recoveries = 0;
      this.lastError = null;
      this.#setState(SESSION_STATE.LIVE, message);
      // A setting that needs a new socket was changed while this one opened.
      if (this.pendingSettingsRestart) {
        this.pendingSettingsRestart = false;
        this.#scheduleSettingsRestart();
      }
    } else if (state === SESSION_STATE.RECONNECTING) {
      this.#setState(SESSION_STATE.RECONNECTING, message);
    } else if (state === SESSION_STATE.ERROR) {
      this.#setState(SESSION_STATE.ERROR, message);
    }
  }

  #handleError({ kind, message, fatal }) {
    this.lastError = { kind, message };
    this.#emit({ type: 'error', kind, message, fatal });
    if (kind === FAILURE.AUTH && this.key) {
      this.#emit({ type: 'auth-failed', keyId: this.key.id });
    }
    if (!fatal) return;
    // A socket that could not reconnect is a network problem, not a bad key:
    // reopen the same session instead of leaving the user with dead audio.
    if (kind === FAILURE.TRANSIENT && !this.closed) {
      this.#scheduleRecover();
      return;
    }
    // The model stopped working mid-session: switch model on the same key.
    if (kind === FAILURE.INVALID) {
      if (this.closed || this.failoverTimer || this.modelTries >= 3) return;
      this.failoverTimer = setTimeout(() => this.#restartWithNextModel(), 400);
      return;
    }
    const keyRelated = kind === FAILURE.AUTH || kind === FAILURE.QUOTA || kind === FAILURE.CONFIG;
    if (!keyRelated || this.closed || !this.settings.keys.autoSelect) return;
    if (this.failoverTimer || this.restartCount >= this.settings.keys.maxAttempts) return;
    this.failoverTimer = setTimeout(() => this.#restartWithNextKey(kind, message), 400);
  }

  /** Reopen the same session after a transient failure, with a short backoff. */
  #scheduleRecover() {
    if (this.closed || this.failoverTimer) return;
    const delay = Math.min(4000, 700 * (this.recoveries + 1));
    this.failoverTimer = setTimeout(() => this.#recoverSession(), delay);
  }

  async #recoverSession() {
    this.failoverTimer = null;
    if (this.closed) return;
    this.recoveries += 1;
    if (this.recoveries > 3) {
      const error = this.lastError || { kind: FAILURE.TRANSIENT, message: 'reconnect-exhausted' };
      this.#emit({ type: 'fatal', error });
      await this.audio.stop();
      this.#finish(error, 'error');
      return;
    }
    if (this.session) {
      this.session.stop('recover');
      this.session = null;
    }
    this.audio.clearPlayback();
    this.#emit({ type: 'state', state: SESSION_STATE.CONNECTING, message: 'recovering' });
    try {
      await this.#createAndStart();
    } catch (error) {
      const kind = error.kind || classifyFailure({ message: error.message });
      this.#handleError({ kind, message: error.message, fatal: true });
    }
  }

  /** Ask the service worker for another model of the same key. */
  async #tryNextModel() {
    if (this.modelTries >= 3) return false;
    if (this.key.model) this.triedModels.push(this.key.model);
    const next = await this.requestModelFallback({
      keyId: this.key.id,
      triedModels: this.triedModels,
    });
    if (!next || !next.ok) return false;
    this.modelTries += 1;
    this.key = {
      ...this.key,
      model: next.model,
      providerId: next.providerId || this.key.providerId,
    };
    this.#emit({
      type: 'model-rotated',
      keyId: this.key.id,
      model: next.model,
      providerId: this.key.providerId,
    });
    return true;
  }

  /** A fatal model error mid-session: reopen with another model, same key. */
  async #restartWithNextModel() {
    this.failoverTimer = null;
    if (this.closed) return;
    if (this.session) {
      this.session.stop('model-failover');
      this.session = null;
    }
    this.audio.clearPlayback();
    this.#emit({ type: 'state', state: SESSION_STATE.CONNECTING, message: 'switching-model' });
    const swapped = await this.#tryNextModel();
    if (!swapped) {
      await this.#restartWithNextKey(FAILURE.INVALID, 'no-model');
      return;
    }
    try {
      await this.#createAndStart();
    } catch (error) {
      const kind = error.kind || classifyFailure({ message: error.message });
      this.#handleError({ kind, message: error.message, fatal: true });
    }
  }

  /** A fatal key error mid-session: switch key and reopen without user input. */
  async #restartWithNextKey(kind, message) {
    this.failoverTimer = null;
    if (this.closed) return;
    this.restartCount += 1;
    if (this.session) {
      this.session.stop('failover');
      this.session = null;
    }
    this.audio.clearPlayback();
    this.excludeIds.push(this.key.id);
    this.#emit({ type: 'state', state: SESSION_STATE.CONNECTING, message: 'switching-key' });
    const next = await this.requestFailover({ excludeIds: this.excludeIds, kind });
    if (!next || !next.ok) {
      const reason = (next && next.reason) || 'no-key';
      this.#emit({ type: 'fatal', error: { kind, message: reason } });
      await this.audio.stop();
      this.#finish({ kind, message: reason }, 'failover-exhausted');
      return;
    }
    this.key = next.record;
    this.secret = next.secret;
    this.#emit({ type: 'key-rotated', keyId: next.record.id, name: next.record.name });
    try {
      await this.#createAndStart();
    } catch (error) {
      const nextKind = error.kind || classifyFailure({ message: error.message });
      this.#handleError({ kind: nextKind, message: message || error.message, fatal: true });
    }
  }

  #handleSubtitle({ stream, text, final }) {
    if (!text) return;
    if (stream === 'source') this.pendingSource = text;
    else this.pendingTarget = text;

    const layout = this.#subtitleLayout();
    this.#emit({
      type: 'subtitle',
      subtitle: {
        source: this.pendingSource,
        target: this.pendingTarget,
        final: Boolean(final),
        layout,
      },
    });

    if (!final) return;
    this.stats.lines += 1;
    if (stream === 'target') {
      this.lines.commit(text);
      this.pendingTarget = '';
      this.pendingSource = '';
    }
  }

  #subtitleLayout() {
    const s = this.settings.subtitles;
    return {
      enabled: s.enabled,
      mode: s.mode,
      fontSize: s.fontSize,
      color: s.color,
      translatedColor: s.translatedColor,
      background: s.background,
      position: s.position,
      offset: s.offset,
      maxLines: s.maxLines,
    };
  }

  #setState(state, message) {
    if (this.state === state) return;
    this.state = state;
    this.#emit({ type: 'state', state, message, startedAt: this.startedAt });
  }

  #emit(event) {
    if (this.closed && event.type !== 'ended') return;
    this.emit(event);
  }

  applySettings(settings) {
    const previous = this.settings;
    this.settings = settings;
    this.lines.setMaxLines(settings.subtitles.maxLines);
    this.audio.applySettings(settings);
    if (this.session && typeof this.session.updateSettings === 'function') {
      this.session.updateSettings(settings);
    }
    // Volume, mix mode and subtitles apply at once. Language, voice, provider
    // and instruction are part of the socket setup, so they need a new
    // session. Reopen it in place and keep the tab audio capture running.
    if (needsNewSession(previous, settings)) this.#scheduleSettingsRestart();
  }

  /**
   * The stored key of the running session changed (model, provider, name).
   * Use the fresh record so the next session opens with it.
   */
  rekey(key, secret) {
    if (!key) return;
    this.key = { ...this.key, ...key };
    if (secret) this.secret = secret;
    if (this.state === SESSION_STATE.LIVE) this.#scheduleSettingsRestart();
  }

  #scheduleSettingsRestart() {
    if (this.closed) return;
    if (this.state !== SESSION_STATE.LIVE) {
      // A session that is still opening already sent its setup. Reopen it as
      // soon as it is live, so the new value is not lost.
      if (this.session) this.pendingSettingsRestart = true;
      return;
    }
    if (this.settingsTimer) clearTimeout(this.settingsTimer);
    this.settingsTimer = setTimeout(() => {
      this.settingsTimer = null;
      this.#restartForSettings();
    }, 350);
  }

  /** Reopen the provider session with the current settings, same key. */
  async #restartForSettings() {
    if (this.closed || this.restarting) return;
    this.pendingSettingsRestart = false;
    this.restarting = true;
    try {
      if (this.session) {
        this.session.stop('settings');
        this.session = null;
      }
      this.audio.clearPlayback();
      const providerId = this.settings.session.providerId;
      if (this.key && providerId !== this.key.providerId) {
        const next = await this.requestFailover({
          excludeIds: [],
          kind: FAILURE.CONFIG,
          providerId,
        });
        if (!next || !next.ok) {
          const reason = (next && next.reason) || 'no-key-for-provider';
          this.lastError = { kind: FAILURE.CONFIG, message: reason };
          this.#emit({ type: 'error', kind: FAILURE.CONFIG, message: reason, fatal: true });
          this.#setState(SESSION_STATE.ERROR, reason);
          await this.audio.stop();
          this.#finish({ kind: FAILURE.CONFIG, message: reason }, 'settings');
          return;
        }
        this.key = next.record;
        this.secret = next.secret;
        this.#emit({ type: 'key-rotated', keyId: next.record.id, name: next.record.name });
      }
      this.#setState(SESSION_STATE.CONNECTING, 'applying-settings');
      await this.#createAndStart();
      this.#emit({ type: 'settings-applied' });
    } catch (error) {
      const kind = error.kind || classifyFailure({ message: error.message });
      this.#handleError({ kind, message: error.message, fatal: true });
    } finally {
      this.restarting = false;
    }
  }

  pause(paused) {
    this.audio.setPaused(paused);
    this.#emit({ type: 'paused', paused });
  }

  async stop(reason = 'user') {
    if (this.closed) return;
    if (this.failoverTimer) {
      clearTimeout(this.failoverTimer);
      this.failoverTimer = null;
    }
    if (this.settingsTimer) {
      clearTimeout(this.settingsTimer);
      this.settingsTimer = null;
    }
    if (this.session) {
      this.session.stop(reason);
      this.session = null;
    }
    await this.audio.stop();
    this.#finish(null, reason);
  }

  #finish(error, reason = 'stopped') {
    if (this.closed) return;
    this.#setState(SESSION_STATE.IDLE, reason);
    this.closed = true;
    if (this.subtitleTimer) clearTimeout(this.subtitleTimer);
    if (this.failoverTimer) clearTimeout(this.failoverTimer);
    if (this.settingsTimer) clearTimeout(this.settingsTimer);
    this.emit({
      type: 'ended',
      reason,
      error,
      startedAt: this.startedAt,
      endedAt: Date.now(),
      usage: this.usage,
      stats: this.stats,
      keyId: this.key ? this.key.id : null,
    });
  }
}
