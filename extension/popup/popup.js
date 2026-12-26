/** Popup: live controls for one dubbing session. */
import { MSG, SESSION_STATE } from '../core/constants.js';
import { LANGUAGES, SOURCE_LANGUAGES } from '../core/languages.js';
import { applyI18n, errorToMessageKey, t } from '../core/i18n.js';
import { sendRuntime } from '../core/messages.js';
import { listProviders } from '../providers/registry.js';
import { formatDuration } from '../utils/format.js';

const $ = (id) => document.getElementById(id);

let settings = null;
let runtime = null;
let keys = [];
let pollTimer = null;
let saveTimer = null;
let messageKey = null;
let messageKind = '';
let draggingRange = false;

function currentLang() {
  return settings ? settings.ui.lang : 'fa';
}

function setMessage(text, kind = '') {
  const el = $('message');
  el.textContent = text || '';
  el.className = `message ${kind}`.trim();
}

function stateLabel(state) {
  const map = {
    [SESSION_STATE.IDLE]: 'state.idle',
    [SESSION_STATE.STARTING]: 'state.starting',
    [SESSION_STATE.CONNECTING]: 'state.connecting',
    [SESSION_STATE.LIVE]: 'state.live',
    [SESSION_STATE.RECONNECTING]: 'state.reconnecting',
    [SESSION_STATE.ERROR]: 'state.error',
    [SESSION_STATE.STOPPING]: 'state.stopping',
  };
  return t(map[state] || 'state.idle', currentLang());
}

/** Known errors get a short Persian text; unknown ones keep the real reason. */
function describeError(value) {
  const key = errorToMessageKey(value);
  if (key !== 'msg.startFailed') return t(key, currentLang());
  const raw = String(value || '').trim().slice(0, 160);
  return raw ? `${t('msg.startFailed', currentLang())} — ${raw}` : t('msg.startFailed', currentLang());
}

function fillSelect(select, items, selected, labelFor) {
  select.innerHTML = '';
  for (const item of items) {
    const option = document.createElement('option');
    option.value = item.value;
    option.textContent = labelFor(item);
    if (item.value === selected) option.selected = true;
    select.appendChild(option);
  }
}

function fillLanguages() {
  const lang = currentLang();
  fillSelect(
    $('sourceLang'),
    SOURCE_LANGUAGES.map((l) => ({ value: l.code, label: lang === 'fa' ? l.fa : l.en })),
    settings.session.sourceLang,
    (item) => item.label,
  );
  fillSelect(
    $('targetLang'),
    LANGUAGES.map((l) => ({ value: l.code, label: lang === 'fa' ? l.fa : l.en })),
    settings.session.targetLang,
    (item) => item.label,
  );
}

function fillProviders() {
  const lang = currentLang();
  const items = listProviders()
    .filter((p) => !p.hidden)
    .map((p) => ({
    value: p.id,
    label: lang === 'fa' ? p.labelFa : p.labelEn,
  }));
  fillSelect($('provider'), items, settings.session.providerId, (item) => item.label);
}

function fillKeys() {
  const lang = currentLang();
  const providerId = settings.session.providerId;
  const usable = keys.filter((k) => k.providerId === providerId && k.enabled !== false);
  const items = [];
  items.push({ value: '', label: t('label.autoKey', lang) });
  for (const key of usable) {
    items.push({
      value: key.id,
      label: `${key.name} — ${key.health.state === 'ok' ? '●' : '○'}`,
    });
  }
  if (settings.keys.activeKeyId && !usable.some((k) => k.id === settings.keys.activeKeyId)) {
    items.push({ value: settings.keys.activeKeyId, label: '⚠' });
  }
  fillSelect($('keySelect'), items, settings.keys.activeKeyId || '', (item) => item.label);
}

/** One short line that says what the selected mix mode does. */
function modeHintText(audio) {
  const lang = currentLang();
  if (audio.mode === 'original') return t('hint.modeOriginal', lang);
  if (audio.mode === 'dub') {
    return audio.keepBackground ? t('hint.modeDubKeep', lang) : t('hint.modeDubMuted', lang);
  }
  return t('hint.modeBoth', lang);
}

/**
 * Write the stored settings into the controls. `force` skips the guard that
 * keeps a slider or a switch the user is dragging from jumping back.
 */
function syncInputs(force = false) {
  // Do not move a slider under the pointer while the user drags it.
  if (!force && draggingRange) return;
  const audio = settings.audio;
  $('dubVolume').value = String(Math.round(audio.dubVolume * 100));
  $('originalVolume').value = String(Math.round(audio.originalVolume * 100));
  $('dubVolumeOut').textContent = `${Math.round(audio.dubVolume * 100)}%`;
  $('originalVolumeOut').textContent = `${Math.round(audio.originalVolume * 100)}%`;
  paintPercent('dubVolume');
  paintPercent('originalVolume');

  for (const button of $('modeSeg').querySelectorAll('button')) {
    button.classList.toggle('active', button.dataset.mode === audio.mode);
  }
  for (const button of $('subsModeSeg').querySelectorAll('button')) {
    button.classList.toggle('active', button.dataset.subs === settings.subtitles.mode);
  }
  $('subsEnabled').checked = settings.subtitles.enabled;
  $('subsModeSeg').style.opacity = settings.subtitles.enabled ? '1' : '0.45';

  $('keepBackground').checked = audio.keepBackground !== false;
  $('keepBackground').disabled = audio.mode === 'original';
  $('modeHint').textContent = modeHintText(audio);
}

function paintPercent(id) {
  const input = $(id);
  const value = Number(input.value);
  input.style.background = `linear-gradient(90deg, var(--accent) ${value}%, #33363c ${value}%)`;
}

function render() {
  if (!settings || !runtime) return;
  const state = runtime.state || SESSION_STATE.IDLE;
  const pill = $('statusPill');
  pill.className = `pill ${state}`;
  $('statusText').textContent = stateLabel(state);

  const running = state !== SESSION_STATE.IDLE && state !== SESSION_STATE.ERROR;
  $('startBtn').disabled = running;
  $('stopBtn').disabled = !running;
  $('startBtn').textContent = t('btn.start', currentLang());

  const elapsed = runtime.startedAt && running ? Date.now() - runtime.startedAt : 0;
  $('timer').textContent = formatDuration(elapsed);

  $('activeKey').textContent = runtime.keyName || '—';

  if (runtime.subtitle && settings.subtitles.enabled) {
    const preview = $('subtitlePreview');
    preview.classList.remove('hidden');
    preview.querySelector('.preview-source').textContent = runtime.subtitle.source || '';
    preview.querySelector('.preview-target').textContent = runtime.subtitle.target || '';
  } else {
    $('subtitlePreview').classList.add('hidden');
  }

  if (!messageKey) {
    if (runtime.error && state === SESSION_STATE.ERROR) {
      setMessage(describeError(runtime.error), 'bad');
    } else if (
      (state === SESSION_STATE.CONNECTING || state === SESSION_STATE.RECONNECTING) &&
      runtime.lastError
    ) {
      setMessage(String(runtime.lastError).slice(0, 160), '');
    } else if (state === SESSION_STATE.IDLE && keys.length === 0) {
      setMessage(t('msg.noKeys', currentLang()), '');
    } else {
      setMessage('', '');
    }
  }
}

async function refresh() {
  const response = await sendRuntime(MSG.GET_STATE);
  if (!response || !response.ok) {
    setMessage(t('msg.startFailed', currentLang()), 'bad');
    return;
  }
  const previousProvider = settings ? settings.session.providerId : null;
  const previousKey = settings ? settings.keys.activeKeyId : null;
  settings = response.settings;
  runtime = response.runtime;
  keys = response.keys || [];
  if (previousProvider !== settings.session.providerId) {
    fillKeys();
  } else if (previousKey !== settings.keys.activeKeyId) {
    fillKeys();
  }
  // Keep the segmented buttons, the switches and the sliders in step with the
  // stored settings, also when the options page changed them.
  syncInputs();
  render();
}

async function persist(patch, note) {
  const response = await sendRuntime(MSG.UPDATE_SETTINGS, { patch });
  if (response && response.ok) {
    settings = response.settings;
    // Show the change immediately, before the next poll.
    syncInputs(true);
    if (note) setMessage(t(note, currentLang()), 'good');
    render();
  } else {
    setMessage(t('msg.startFailed', currentLang()), 'bad');
  }
  return response;
}

function schedulePersist(patch, note) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persist(patch, note);
  }, 260);
}

function bind() {
  $('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('openKeys').addEventListener('click', () => chrome.runtime.openOptionsPage());

  $('sourceLang').addEventListener('change', () => {
    persist({ session: { sourceLang: $('sourceLang').value } });
  });
  $('targetLang').addEventListener('change', () => {
    persist({ session: { targetLang: $('targetLang').value } });
  });
  $('provider').addEventListener('change', () => {
    persist({ session: { providerId: $('provider').value, model: '' } }).then(() => {
      fillProviders();
      fillKeys();
    });
  });
  $('keySelect').addEventListener('change', () => {
    const value = $('keySelect').value;
    persist({ keys: { activeKeyId: value || null } });
  });

  window.addEventListener('pointerup', () => {
    draggingRange = false;
  });

  for (const id of ['dubVolume', 'originalVolume']) {
    $(id).addEventListener('pointerdown', () => {
      draggingRange = true;
    });
    $(id).addEventListener('input', () => {
      paintPercent(id);
      $(`${id}Out`).textContent = `${$(id).value}%`;
    });
    $(id).addEventListener('change', () => {
      draggingRange = false;
      const value = Number($(id).value) / 100;
      schedulePersist({ audio: { [id]: value } });
    });
  }

  $('modeSeg').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-mode]');
    if (!button) return;
    persist({ audio: { mode: button.dataset.mode } });
  });
  $('subsModeSeg').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-subs]');
    if (!button) return;
    persist({ subtitles: { mode: button.dataset.subs } });
  });
  $('subsEnabled').addEventListener('change', () => {
    persist({ subtitles: { enabled: $('subsEnabled').checked } });
  });
  $('keepBackground').addEventListener('change', () => {
    persist({ audio: { keepBackground: $('keepBackground').checked } });
  });

  $('startBtn').addEventListener('click', async () => {
    messageKey = null;
    setMessage(t('state.starting', currentLang()), '');
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tabs && tabs[0] ? tabs[0].id : null;
    const response = await sendRuntime(MSG.START_SESSION, { tabId });
    if (!response || !response.ok) {
      const error = (response && response.error) || 'start-failed';
      messageKey = error;
      setMessage(describeError(error), 'bad');
      await refresh();
      return;
    }
    setMessage('', '');
    await refresh();
  });

  $('stopBtn').addEventListener('click', async () => {
    await sendRuntime(MSG.STOP_SESSION, { reason: 'user' });
    messageKey = null;
    await refresh();
  });
}

async function init() {
  const response = await sendRuntime(MSG.GET_STATE);
  if (!response || !response.ok) {
    applyI18n(document, 'fa');
    setMessage(t('msg.startFailed', 'fa'), 'bad');
    return;
  }
  settings = response.settings;
  runtime = response.runtime;
  keys = response.keys || [];
  applyI18n(document, settings.ui.lang);
  fillLanguages();
  fillProviders();
  fillKeys();
  syncInputs(true);
  bind();
  render();
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible') refresh();
  }, 900);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
    } else if (!pollTimer) {
      pollTimer = setInterval(refresh, 900);
    }
  });
  window.addEventListener('pagehide', () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  });
}

init();
