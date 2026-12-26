/**
 * Provider base classes.
 *
 * Both classes expose the same public surface, so the dub controller does not
 * care whether a provider is a real-time socket provider or an HTTP cascade:
 *   start() -> Promise<void>
 *   pushAudio(int16) -> void
 *   sendText(text) -> void
 *   stop(reason) -> void
 *   get state
 *
 * Callbacks:
 *   onStatus({state, message})
 *   onAudio({pcm:Int16Array, sampleRate})
 *   onSubtitle({stream:'source'|'target', text, final})
 *   onUsage({inputTokens, outputTokens})
 *   onError({kind, message, fatal})
 *   onStats({sentBytes, recvBytes, reconnects})
 *   onKeyFailover() -> Promise<void>  (asked when the key must rotate)
 */
import { LiveSocket } from '../ai/live-socket.js';
import { AUDIO, FAILURE, GEMINI_WS_URL, SESSION_STATE } from '../core/constants.js';
import { backoffDelay, classifyFailure } from '../api-manager/errors.js';
import { TranscriptBuffer } from '../subtitle/transcript-buffer.js';
import { base64ToInt16, int16ToBase64 } from '../utils/audio-utils.js';

const SETUP_TIMEOUT_MS = 12000;
const MAX_RECONNECTS = 6;
/** Audio older than this is dropped when a socket opens: late dubbing is worse. */
const STALE_AUDIO_MS = 400;

function noop() {}

export class LiveProviderSession {
  constructor({ model, settings, secret, callbacks = {}, setupTimeoutMs = SETUP_TIMEOUT_MS }) {
    this.model = model;
    this.settings = settings;
    this.secret = secret;
    this.setupTimeoutMs = setupTimeoutMs || SETUP_TIMEOUT_MS;
    this.cb = {
      onStatus: callbacks.onStatus || noop,
      onAudio: callbacks.onAudio || noop,
      onSubtitle: callbacks.onSubtitle || noop,
      onUsage: callbacks.onUsage || noop,
      onError: callbacks.onError || noop,
      onStats: callbacks.onStats || noop,
      onInterrupt: callbacks.onInterrupt || noop,
      onKeyFailover: callbacks.onKeyFailover || (async () => {}),
    };
    this.state = SESSION_STATE.IDLE;
    this.socket = null;
    this.pending = [];
    this.pendingMs = 0;
    this.resumeHandle = null;
    this.reconnectAttempt = 0;
    this.closedByUser = false;
    this.reconnectTimer = null;
    this.goAwayTimer = null;
    this.setupTimer = null;
    this.buffers = { source: new TranscriptBuffer(), target: new TranscriptBuffer() };
    this.bytesIn = 0;
    this.bytesOut = 0;
    this.reconnects = 0;
    this.startedAt = 0;
    this.fatalFailure = null;
    this.connecting = false;
    // A setup field the model rejects is retried once without the tuning.
    this.relaxed = false;
    this.relaxTried = false;
    this.droppedStaleMs = 0;
  }

  /* ---------- to be provided by subclasses ---------- */
  buildUrl() {
    return `${GEMINI_WS_URL}?key=${encodeURIComponent(this.secret)}`;
  }

  // eslint-disable-next-line no-unused-vars
  buildSetup(extra = {}) {
    throw new Error('buildSetup-not-implemented');
  }

  handleServerContent(content) {
    // Subclass: turn serverContent into audio + subtitles.
    void content;
  }

  /* ---------- public API ---------- */
  async start() {
    this.closedByUser = false;
    this.startedAt = Date.now();
    this.relaxed = false;
    this.relaxTried = false;
    this.#setState(SESSION_STATE.CONNECTING, 'connecting');
    await this.#connect({ resume: false });
  }

  pushAudio(int16) {
    if (!int16 || !int16.length) return;
    if (this.state === SESSION_STATE.LIVE && this.socket && this.socket.isOpen) {
      this.#sendAudio(int16);
      return;
    }
    if (this.closedByUser) return;
    // Keep a short catch-up buffer while the socket opens or reconnects.
    this.pending.push({ at: Date.now(), data: int16 });
    this.pendingMs += (int16.length / AUDIO.MODEL_SAMPLE_RATE) * 1000;
    while (this.pendingMs > AUDIO.MAX_PENDING_AUDIO_MS && this.pending.length > 1) {
      const dropped = this.pending.shift();
      this.pendingMs -= (dropped.data.length / AUDIO.MODEL_SAMPLE_RATE) * 1000;
    }
  }

  sendText(text) {
    if (!text || !this.socket) return;
    this.socket.sendJson({ realtimeInput: { text: String(text).slice(0, 2000) } });
  }

  stop(reason = 'user') {
    this.closedByUser = true;
    this.connecting = false;
    this.#clearTimers();
    this.pending = [];
    this.pendingMs = 0;
    if (this.socket) {
      this.socket.close(1000, 'client-stop');
      this.socket = null;
    }
    this.#setState(SESSION_STATE.IDLE, reason);
  }

  get durationMs() {
    return this.startedAt ? Date.now() - this.startedAt : 0;
  }

  /* ---------- internals ---------- */
  #setState(state, message = '') {
    this.state = state;
    this.cb.onStatus({ state, message });
  }

  #clearTimers() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.goAwayTimer) clearTimeout(this.goAwayTimer);
    if (this.setupTimer) clearTimeout(this.setupTimer);
    this.reconnectTimer = null;
    this.goAwayTimer = null;
    this.setupTimer = null;
  }

  #sendAudio(int16) {
    if (!this.socket) return;
    const data = int16ToBase64(int16);
    this.bytesOut += data.length;
    const ok = this.socket.sendJson({
      realtimeInput: { audio: { data, mimeType: `audio/pcm;rate=${AUDIO.MODEL_SAMPLE_RATE}` } },
    });
    if (!ok) {
      this.pending.push({ at: Date.now(), data: int16 });
    }
    this.#emitStats();
  }

  #emitStats() {
    this.cb.onStats({
      sentBytes: this.bytesOut,
      recvBytes: this.bytesIn,
      reconnects: this.reconnects,
    });
  }

  /**
   * Send the newest buffered audio only. After a reconnect the old backlog is
   * out of sync with the picture, so it is dropped instead of being played.
   */
  #flushPending() {
    const queued = this.pending;
    const bufferedMs = this.pendingMs;
    this.pending = [];
    this.pendingMs = 0;
    if (!queued.length) return;
    const keep = [];
    let keptMs = 0;
    for (let i = queued.length - 1; i >= 0; i -= 1) {
      const item = queued[i];
      const itemMs = (item.data.length / AUDIO.MODEL_SAMPLE_RATE) * 1000;
      if (keptMs + itemMs > STALE_AUDIO_MS && keep.length) break;
      keep.push(item);
      keptMs += itemMs;
    }
    for (let i = keep.length - 1; i >= 0; i -= 1) this.#sendAudio(keep[i].data);
    this.droppedStaleMs += Math.max(0, Math.round(bufferedMs - keptMs));
  }

  async #connect({ resume }) {
    this.#clearTimers();
    this.connecting = true;
    let socket = null;
    socket = new LiveSocket({
      url: this.buildUrl(),
      onOpen: () => this.#sendSetup(resume),
      onMessage: (message) => {
        if (socket.abandoned) return;
        this.#handleMessage(message);
      },
      onClose: (info) => {
        // A socket that already failed the handshake must not start a second
        // reconnect on top of the one the caller is running.
        if (socket.abandoned) return;
        this.#handleClose(info);
      },
      onError: (error) => {
        if (socket.abandoned) return;
        this.cb.onError({ kind: FAILURE.TRANSIENT, message: error.message, fatal: false });
      },
    });
    this.socket = socket;

    try {
      await new Promise((resolve, reject) => {
        this.setupTimer = setTimeout(() => {
          socket.abandoned = true;
          if (this.socket === socket) this.socket = null;
          reject(new Error('setup-timeout'));
          socket.close(1000, 'setup-timeout');
        }, this.setupTimeoutMs || SETUP_TIMEOUT_MS);
        this._resolveSetup = (error) => {
          this._resolveSetup = null;
          if (error) reject(error);
          else resolve();
        };
        socket.connect();
      });
      this.connecting = false;
      return;
    } catch (error) {
      this.#clearTimers();
      this._resolveSetup = null;
      this.connecting = false;
      socket.abandoned = true;
      if (this.socket === socket) this.socket = null;
      try {
        socket.close(1000, 'start-failed');
      } catch {
        // already closed
      }
      // The model refused an optional setup field, or the handshake hung on
      // it: retry once without the tuning before the caller switches model.
      if (
        !this.relaxTried &&
        (error.kind === FAILURE.INVALID || /setup-timeout/.test(error.message))
      ) {
        this.relaxTried = true;
        this.relaxed = true;
        return this.#connect({ resume: false });
      }
      throw error;
    }
  }

  #sendSetup(resume) {
    const extra = { relaxed: this.relaxed };
    if (resume && this.resumeHandle) extra.sessionHandle = this.resumeHandle;
    this.socket.sendJson({ setup: this.buildSetup(extra) });
  }

  #handleMessage(message) {
    if (message.setupComplete) {
      this.#clearTimers();
      this.reconnectAttempt = 0;
      this.#setState(SESSION_STATE.LIVE, 'live');
      if (this._resolveSetup) {
        this._resolveSetup(null);
        this._resolveSetup = null;
      }
      this.#flushPending();
      return;
    }

    if (message.serverContent) {
      const content = message.serverContent;
      if (content.interrupted) this.cb.onInterrupt({ reason: 'server-interrupt' });
      for (const part of (content.modelTurn && content.modelTurn.parts) || []) {
        const inline = part.inlineData || part.inline_data;
        if (inline && inline.data && /audio\//.test(inline.mimeType || inline.mime_type || 'audio')) {
          this.bytesIn += inline.data.length;
          const rateMatch = /rate=(\d+)/.exec(inline.mimeType || inline.mime_type || '');
          this.cb.onAudio({
            pcm: base64ToInt16(inline.data),
            sampleRate: rateMatch ? Number(rateMatch[1]) : AUDIO.DEFAULT_OUTPUT_RATE,
          });
        }
      }
      this.handleServerContent(content);
      this.#emitStats();
      return;
    }

    if (message.usageMetadata) {
      this.cb.onUsage({
        inputTokens: message.usageMetadata.promptTokenCount || 0,
        outputTokens: message.usageMetadata.responseTokenCount || 0,
        totalTokens:
          message.usageMetadata.totalTokenCount ||
          (message.usageMetadata.promptTokenCount || 0) + (message.usageMetadata.responseTokenCount || 0),
      });
      return;
    }

    if (message.sessionResumptionUpdate && message.sessionResumptionUpdate.resumable) {
      this.resumeHandle = message.sessionResumptionUpdate.newHandle || this.resumeHandle;
      return;
    }

    if (message.error) {
      const text = JSON.stringify(message.error).slice(0, 300);
      const status = String(message.error.status || message.error.code || '');
      const error = new Error(text);
      // INVALID_ARGUMENT is a bad setup or a bad model, not a network hiccup.
      error.kind = classifyFailure({
        message: text,
        reason: status,
        httpStatus: /invalid_argument/i.test(status) ? 400 : undefined,
      });
      if (this._resolveSetup) {
        this._resolveSetup(error);
        this.socket?.close(1000, 'setup-error');
      } else {
        this.cb.onError({
          kind: error.kind,
          message: text,
          fatal: error.kind === FAILURE.AUTH || error.kind === FAILURE.INVALID,
        });
      }
      return;
    }

    if (message.goAway) {
      if (this.goAwayTimer) return;
      const timeLeft = Number(message.goAway.timeLeftMs) || 8000;
      this.#setState(SESSION_STATE.RECONNECTING, 'go-away');
      this.#clearTimers();
      this.goAwayTimer = setTimeout(() => this.#reconnect('go-away'), Math.max(500, timeLeft - 1500));
    }
  }

  #handleClose(info) {
    this.connecting = false;
    if (this.closedByUser) return;
    // A close before setupComplete is a start failure, not a reconnect case.
    if (this._resolveSetup) {
      const message = info.reason || `socket closed (${info.code})`;
      const error = new Error(message);
      error.kind = classifyFailure({ closeCode: info.code, message });
      this._resolveSetup(error);
      this._resolveSetup = null;
      this.#setState(SESSION_STATE.ERROR, message);
      return;
    }
    const kind = classifyFailure({
      closeCode: info.code,
      message: info.reason || `socket closed (${info.code})`,
    });
    if (kind === FAILURE.AUTH || kind === FAILURE.INVALID) {
      const error = new Error(info.reason || `socket closed (${info.code})`);
      error.kind = kind;
      this.fatalFailure = kind;
      if (this._resolveSetup) {
        this._resolveSetup(error);
        this._resolveSetup = null;
      }
      this.#setState(SESSION_STATE.ERROR, info.reason || 'closed');
      this.cb.onError({ kind, message: info.reason || `closed ${info.code}`, fatal: true });
      return;
    }
    this.#reconnect('socket-closed');
  }

  async #reconnect(reason) {
    if (this.closedByUser) return;
    // A pending goAway reconnect is replaced by this one, never added to it.
    if (this.goAwayTimer) {
      clearTimeout(this.goAwayTimer);
      this.goAwayTimer = null;
    }
    // One reconnect at a time. A goAway and the close that follows it used to
    // open two sockets and leave the session half dead.
    if (this.reconnectTimer || this.connecting) return;
    this.reconnectAttempt += 1;
    if (this.reconnectAttempt > MAX_RECONNECTS) {
      this.#setState(SESSION_STATE.ERROR, 'reconnect-exhausted');
      this.cb.onError({ kind: FAILURE.TRANSIENT, message: 'reconnect-exhausted', fatal: true });
      return;
    }
    this.#setState(SESSION_STATE.RECONNECTING, reason);
    const delay = backoffDelay(this.reconnectAttempt, 400, 4000);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.closedByUser) return;
      // Ask for a fresh key only when the failure looks key related.
      if (this.reconnectAttempt > 2) await this.cb.onKeyFailover();
      if (this.closedByUser) return;
      try {
        await this.#connect({ resume: Boolean(this.resumeHandle) });
        this.reconnects += 1;
      } catch (error) {
        const kind = error.kind || classifyFailure({ message: error.message });
        if (kind === FAILURE.AUTH || kind === FAILURE.INVALID) {
          this.fatalFailure = kind;
          this.#setState(SESSION_STATE.ERROR, error.message);
          this.cb.onError({ kind, message: error.message, fatal: true });
          return;
        }
        this.#reconnect('retry');
      }
    }, delay);
  }
}

/** Shared HTTP cascade base: segment audio, then run STT -> translate -> TTS. */
export class CascadeProviderSession {
  constructor({ model, settings, secret, callbacks = {} }) {
    this.model = model;
    this.settings = settings;
    this.secret = secret;
    this.cb = {
      onStatus: callbacks.onStatus || noop,
      onAudio: callbacks.onAudio || noop,
      onSubtitle: callbacks.onSubtitle || noop,
      onUsage: callbacks.onUsage || noop,
      onError: callbacks.onError || noop,
      onStats: callbacks.onStats || noop,
      onInterrupt: callbacks.onInterrupt || noop,
      onKeyFailover: callbacks.onKeyFailover || (async () => {}),
    };
    this.state = SESSION_STATE.IDLE;
    this.buffers = { source: new TranscriptBuffer(), target: new TranscriptBuffer() };
    this.segments = [];
    this.processing = false;
    this.queue = [];
    this.closedByUser = false;
    this.bytesIn = 0;
    this.bytesOut = 0;
    this.reconnects = 0;
    this.startedAt = 0;
    this.segmentSamples = 0;
    this.silenceFrames = 0;
    this.abort = null;
  }

  /* ---------- to be provided by subclasses ---------- */
  // eslint-disable-next-line no-unused-vars
  async translateSegment(int16) {
    throw new Error('translateSegment-not-implemented');
  }

  async start() {
    this.closedByUser = false;
    this.startedAt = Date.now();
    this.state = SESSION_STATE.LIVE;
    this.cb.onStatus({ state: SESSION_STATE.LIVE, message: 'cascade-ready' });
  }

  pushAudio(int16) {
    if (!int16 || !int16.length || this.closedByUser) return;
    this.bytesOut += int16.byteLength;
    this.segments.push(int16);
    this.segmentSamples += int16.length;
    const level = this.#rms(int16);
    if (level < (this.settings.audio.silenceThreshold || 0.0035)) this.silenceFrames += 1;
    else this.silenceFrames = 0;

    const segmentMs = (this.segmentSamples / AUDIO.MODEL_SAMPLE_RATE) * 1000;
    const silenceMs = (this.silenceFrames * int16.length * 1000) / AUDIO.MODEL_SAMPLE_RATE;
    const maxMs = 9000;
    const doneBySilence = segmentMs > 1200 && silenceMs > 700;
    if (segmentMs >= maxMs || doneBySilence) this.#flushSegment();
  }

  sendText() {
    // Text input is not part of the cascade path.
  }

  stop(reason = 'user') {
    this.closedByUser = true;
    this.state = SESSION_STATE.IDLE;
    if (this.abort) this.abort.abort();
    this.segments = [];
    this.queue = [];
    this.cb.onStatus({ state: SESSION_STATE.IDLE, message: reason });
  }

  get durationMs() {
    return this.startedAt ? Date.now() - this.startedAt : 0;
  }

  #rms(int16) {
    if (!int16.length) return 0;
    let sum = 0;
    for (let i = 0; i < int16.length; i += 1) {
      const v = int16[i] / 32768;
      sum += v * v;
    }
    return Math.sqrt(sum / int16.length);
  }

  #flushSegment() {
    if (!this.segments.length) return;
    const total = this.segments.reduce((sum, s) => sum + s.length, 0);
    const merged = new Int16Array(total);
    let offset = 0;
    for (const part of this.segments) {
      merged.set(part, offset);
      offset += part.length;
    }
    this.segments = [];
    this.segmentSamples = 0;
    this.silenceFrames = 0;
    // Bounded queue: bread behind the speaker is worse than a skipped segment.
    if (this.queue.length >= 2) this.queue.shift();
    this.queue.push(merged);
    if (!this.processing) this.#drain();
  }

  async #drain() {
    this.processing = true;
    try {
      while (this.queue.length && !this.closedByUser) {
        const segment = this.queue.shift();
        try {
          await this.translateSegment(segment);
        } catch (error) {
          const kind = classifyFailure({ message: error.message, httpStatus: error.httpStatus });
          this.cb.onError({ kind, message: error.message, fatal: false });
          if (kind === FAILURE.AUTH) break;
        }
      }
    } finally {
      this.processing = false;
    }
    this.cb.onStats({ sentBytes: this.bytesOut, recvBytes: this.bytesIn, reconnects: this.reconnects });
  }
}
