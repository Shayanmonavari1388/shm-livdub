/** Options page: keys, settings, history, logs and real diagnostics. */
import { MSG } from '../core/constants.js';
import { LANGUAGES, SOURCE_LANGUAGES } from '../core/languages.js';
import { applyI18n, t } from '../core/i18n.js';
import { sendRuntime } from '../core/messages.js';
import { explainProbeFailure } from '../api-manager/key-probe.js';
import { listProviders, providerDescriptor } from '../providers/registry.js';
import { voicePickerModel } from '../speech/voices.js';
import { formatTime } from '../utils/format.js';
import { createEnginePanel } from './engine-panel.js';

const $ = (id) => document.getElementById(id);
let settings = null;
let keys = [];
let editingId = null;
let toastTimer = null;
let saveTimer = null;
let enginePanel = null;
let engineStarted = false;

/* ---------------- helpers ---------------- */

function getPath(object, path) {
  return path.split('.').reduce((acc, part) => (acc == null ? acc : acc[part]), object);
}

function setPath(object, path, value) {
  const parts = path.split('.');
  let cursor = object;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (typeof cursor[parts[i]] !== 'object' || cursor[parts[i]] === null) cursor[parts[i]] = {};
    cursor = cursor[parts[i]];
  }
  cursor[parts[parts.length - 1]] = value;
  return object;
}

function toast(text, bad = false) {
  const el = $('toast');
  el.textContent = text;
  el.className = `toast show ${bad ? 'bad' : ''}`.trim();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, 2200);
}

function lang() {
  return settings ? settings.ui.lang : 'fa';
}

function label(item, uiLang) {
  return uiLang === 'fa' ? item.fa : item.en;
}

function providerLabel(id, uiLang) {
  const descriptor = providerDescriptor(id);
  if (!descriptor) return id;
  return uiLang === 'fa' ? descriptor.labelFa : descriptor.labelEn;
}

function fillSelect(el, items, selected) {
  el.innerHTML = '';
  for (const item of items) {
    const option = document.createElement('option');
    option.value = item.value;
    option.textContent = item.label;
    if (item.value === selected) option.selected = true;
    el.appendChild(option);
  }
}

function healthChip(state, uiLang) {
  const chip = document.createElement('span');
  const map = {
    ok: 'health.ok',
    auth: 'health.auth',
    quota: 'health.quota',
    rate: 'health.rate',
    error: 'health.error',
    unknown: 'health.unknown',
  };
  chip.className = `chip ${state || 'unknown'}`;
  chip.textContent = t(map[state] || 'health.unknown', uiLang);
  return chip;
}

function button(text, className, onClick) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = text;
  el.addEventListener('click', onClick);
  return el;
}

/* ---------------- binding ---------------- */

function fillLanguageSelects() {
  const uiLang = lang();
  const sourceItems = SOURCE_LANGUAGES.map((l) => ({ value: l.code, label: label(l, uiLang) }));
  const targetItems = LANGUAGES.map((l) => ({ value: l.code, label: label(l, uiLang) }));
  fillSelect($('sourceLang'), sourceItems, settings.session.sourceLang);
  fillSelect($('targetLang'), targetItems, settings.session.targetLang);

  // The local runtime provider is chosen by the AI Engine mode, not here.
  const providers = listProviders().filter((p) => !p.hidden).map((p) => ({
    value: p.id,
    label: uiLang === 'fa' ? p.labelFa : p.labelEn,
  }));
  fillSelect($('defaultProvider'), providers, settings.session.providerId);
  fillSelect($('keyProvider'), providers, settings.session.providerId);
}

/** Ask for host access to a custom OpenAI-compatible base URL (user gesture). */
async function ensureOriginPermission(rawUrl) {
  try {
    const origin = new URL(rawUrl).origin;
    if (!origin.startsWith('https://')) return false;
    const pattern = `${origin}/*`;
    if (!chrome.permissions) return true;
    const has = await chrome.permissions.contains({ origins: [pattern] });
    if (has) return true;
    return await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}

function isPercentPath(path) {
  return path === 'audio.dubVolume' || path === 'audio.originalVolume';
}

function readControl(el) {
  const path = el.dataset.path;
  const type = el.dataset.type || (el.type === 'checkbox' ? 'bool' : 'text');
  if (type === 'bool') return el.checked;
  if (type === 'percent' || isPercentPath(path)) return Number(el.value) / 100;
  if (type === 'rate') return Number(el.value) / 100;
  if (type === 'number') return Number(el.value);
  return el.value;
}

function writeControl(el, value) {
  const type = el.dataset.type || (el.type === 'checkbox' ? 'bool' : 'text');
  if (type === 'bool') el.checked = Boolean(value);
  else if (type === 'percent' || isPercentPath(el.dataset.path)) el.value = String(Math.round(Number(value) * 100));
  else if (type === 'rate') el.value = String(Math.round(Number(value) * 100));
  else el.value = value == null ? '' : String(value);
  if (el.type === 'range') paintRange(el);
}

function formatRangeValue(el) {
  if (isPercentPath(el.dataset.path)) return `${el.value}%`;
  if (el.dataset.type === 'rate') return `${(Number(el.value) / 100).toFixed(2)}×`;
  return el.value;
}

function attachRangeReadouts() {
  for (const el of document.querySelectorAll('input[type="range"]')) {
    if (el.dataset.readout) continue;
    el.dataset.readout = '1';
    const out = document.createElement('span');
    out.className = 'range-value';
    out.textContent = formatRangeValue(el);
    el.insertAdjacentElement('afterend', out);
    const update = () => {
      out.textContent = formatRangeValue(el);
    };
    el.addEventListener('input', update);
    el.addEventListener('change', update);
  }
}

function refreshRangeReadouts() {
  for (const el of document.querySelectorAll('input[type="range"][data-readout]')) {
    const out = el.nextElementSibling;
    if (out && out.classList.contains('range-value')) out.textContent = formatRangeValue(el);
  }
}

function paintRange(el) {
  const min = Number(el.min || 0);
  const max = Number(el.max || 100);
  const value = Number(el.value);
  const percent = max === min ? 0 : ((value - min) / (max - min)) * 100;
  el.style.background = `linear-gradient(90deg, var(--accent) ${percent}%, #33363c ${percent}%)`;
}

function syncForm() {
  for (const el of document.querySelectorAll('[data-path]')) {
    const value = getPath(settings, el.dataset.path);
    if (value !== undefined) writeControl(el, value);
  }
  paintSeg('audioModeSeg', settings.audio.mode);
  paintSeg('subsModeSeg', settings.subtitles.mode);
  $('uiLang').value = settings.ui.lang;
  refreshRangeReadouts();
  renderSubtitlePreview();
}

function paintSeg(id, value) {
  const container = $(id);
  if (!container) return;
  for (const el of container.querySelectorAll('button')) {
    el.classList.toggle('active', el.dataset.value === value);
  }
}

function renderSubtitlePreview() {
  const box = $('subtitlePreview');
  const source = box.querySelector('.p-source');
  const target = box.querySelector('.p-target');
  box.style.background = settings.subtitles.background;
  source.style.color = settings.subtitles.color;
  target.style.color = settings.subtitles.translatedColor;
  target.style.fontSize = `${settings.subtitles.fontSize}px`;
  source.style.webkitLineClamp = String(settings.subtitles.maxLines);
  target.style.webkitLineClamp = String(settings.subtitles.maxLines);
  source.style.display = settings.subtitles.mode === 'target' ? 'none' : '';
  target.style.display = settings.subtitles.mode === 'source' ? 'none' : '';
}

async function save(patch, message) {
  const response = await sendRuntime(MSG.UPDATE_SETTINGS, { patch });
  if (!response || !response.ok) {
    toast(t('msg.startFailed', lang()), true);
    return;
  }
  settings = response.settings;
  syncForm();
  if (message) toast(message);
}

function scheduleSave(path, value) {
  settings = setPath(settings, path, value);
  renderSubtitlePreview();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    save(settings, t('msg.saved', lang()));
  }, 300);
}

/* ---------------- keys ---------------- */

function renderKeys() {
  const container = $('keysList');
  container.innerHTML = '';
  const uiLang = lang();
  if (!keys.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = t('keys.empty', uiLang);
    container.appendChild(empty);
    return;
  }

  for (const key of keys) {
    const card = document.createElement('div');
    card.className = `key-card ${key.enabled ? '' : 'disabled'}`;

    const info = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'key-title';
    const name = document.createElement('strong');
    name.textContent = key.name;
    title.appendChild(name);
    title.appendChild(healthChip(key.health.state, uiLang));
    if (settings.keys.activeKeyId === key.id) {
      const active = document.createElement('span');
      active.className = 'chip ok';
      active.textContent = t('label.api', uiLang);
      title.appendChild(active);
    }
    info.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'key-meta';
    const provider = document.createElement('span');
    provider.textContent = providerLabel(key.providerId, uiLang);
    meta.appendChild(provider);
    const model = document.createElement('span');
    model.append(`${t('label.model', uiLang)}: `);
    const code = document.createElement('code');
    code.textContent = key.model || '—';
    model.appendChild(code);
    meta.appendChild(model);
    const hint = document.createElement('span');
    hint.textContent = key.hint || '—';
    meta.appendChild(hint);
    const usage = document.createElement('span');
    usage.textContent = `${t('keys.usage', uiLang)}: ${key.usage.requests} ${t(
      'keys.requests',
      uiLang,
    )} · ${key.usage.minutes.toFixed(1)} ${t('keys.minutes', uiLang)}`;
    meta.appendChild(usage);
    if (key.health.message) {
      const msg = document.createElement('span');
      msg.className = 'detail';
      msg.textContent = key.health.message.slice(0, 120);
      meta.appendChild(msg);
    }
    info.appendChild(meta);
    card.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'key-actions';

    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'toggle';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = Boolean(key.enabled);
    toggle.addEventListener('change', async () => {
      const response = await sendRuntime(MSG.KEY_UPDATE, {
        id: key.id,
        patch: { enabled: toggle.checked },
      });
      if (response.ok) {
        await loadKeys();
        toast(t('msg.saved', lang()));
      }
    });
    toggleLabel.appendChild(toggle);
    toggleLabel.appendChild(document.createTextNode(t('label.enabled', uiLang)));
    actions.appendChild(toggleLabel);

    actions.appendChild(
      button(t('btn.test', uiLang), 'mini', async () => {
        toast(t('test.running', lang()));
        const response = await sendRuntime(MSG.KEY_TEST, { id: key.id });
        await loadKeys();
        if (response.ok) {
          fillModelList(response.models || []);
          toast(`${t('msg.testOk', lang())} (${response.total} models)`);
        } else {
          toast(`${t('msg.testFail', lang())}: ${response.error}`, true);
        }
      }),
    );

    actions.appendChild(
      button(t('btn.models', uiLang), 'mini', async () => {
        const response = await sendRuntime(MSG.KEY_MODELS, { id: key.id });
        if (response.ok) {
          fillModelList(response.models || []);
          toast(`${response.models.length} models`);
        } else {
          toast(response.error, true);
        }
      }),
    );

    actions.appendChild(
      button(t('btn.edit', uiLang), 'mini', () => startEdit(key)),
    );
    actions.appendChild(
      button(t('btn.delete', uiLang), 'mini danger', async () => {
        if (!window.confirm(t('msg.confirmDelete', lang()))) return;
        const response = await sendRuntime(MSG.KEY_DELETE, { id: key.id });
        if (response.ok) {
          if (settings.keys.activeKeyId === key.id) {
            await save({ keys: { activeKeyId: null } });
          }
          await loadKeys();
          toast(t('msg.saved', lang()));
        }
      }),
    );

    card.appendChild(actions);
    container.appendChild(card);
  }
}

/**
 * Voice picker. "Automatic" sends no voice, so Live Translate keeps the voice
 * of each speaker; the groups let the user force one voice for the whole video.
 */
function fillVoiceList(providerId) {
  const select = $('voiceSelect');
  if (!select) return;
  const uiLang = lang();
  const kept = select.value || (settings && settings.audio.voiceName) || '';
  const model = voicePickerModel(
    providerId,
    {
      auto: t('audio.voiceAuto', uiLang),
      female: t('audio.voiceFemale', uiLang),
      male: t('audio.voiceMale', uiLang),
      custom: t('audio.voiceCustom', uiLang),
    },
    kept,
  );
  select.innerHTML = '';
  const option = (item) => {
    const el = document.createElement('option');
    el.value = item.value;
    el.textContent = item.label;
    return el;
  };
  for (const item of model.options) select.appendChild(option(item));
  for (const group of model.groups) {
    if (!group.options.length) continue;
    const box = document.createElement('optgroup');
    box.label = group.label;
    for (const item of group.options) box.appendChild(option(item));
    select.appendChild(box);
  }
  if (model.extra) select.appendChild(option(model.extra));
  select.value = kept;
}

function fillModelList(models) {
  const list = $('modelList');
  list.innerHTML = '';
  for (const model of models) {
    const option = document.createElement('option');
    option.value = model;
    list.appendChild(option);
  }
}

function startEdit(key) {
  editingId = key.id;
  $('keyManual').open = true;
  $('keyName').value = key.name;
  $('keyProvider').value = key.providerId;
  $('keyModel').value = key.model;
  $('keySecret').value = '';
  $('keySecret').placeholder = key.hint || '';
  $('keySaveBtn').textContent = t('btn.save', lang());
  const mode = $('keyFormMode');
  mode.textContent = key.name;
  mode.classList.remove('hidden');
  $('keyName').focus();
}

function resetForm() {
  editingId = null;
  $('keyForm').reset();
  $('keyManual').open = false;
  $('keyProvider').value = settings.session.providerId;
  $('keyModel').value = defaultModelFor($('keyProvider').value);
  $('keySecret').placeholder = 'AIza…';
  $('keySaveBtn').textContent = t('btn.add', lang());
  $('keyFormMode').classList.add('hidden');
}

function defaultModelFor(providerId) {
  const descriptor = providerDescriptor(providerId);
  return descriptor ? descriptor.defaultModel : '';
}

async function loadKeys() {
  const response = await sendRuntime(MSG.KEY_LIST);
  if (response.ok) {
    keys = response.keys;
    renderKeys();
  }
}

/** Re-read settings and keys after the service worker changed them. */
async function refreshState() {
  const response = await sendRuntime(MSG.GET_STATE);
  if (!response || !response.ok) return;
  settings = response.settings;
  keys = response.keys || [];
  fillLanguageSelects();
  fillVoiceList(settings.session.providerId);
  syncForm();
  renderKeys();
}

/* ---------------- history, logs, test ---------------- */

async function loadHistory() {
  const container = $('historyList');
  container.innerHTML = '';
  const response = await sendRuntime(MSG.HISTORY_LIST);
  if (!response.ok || !response.sessions.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = t('history.empty', lang());
    container.appendChild(p);
    return;
  }
  for (const row of response.sessions) {
    const line = document.createElement('div');
    line.className = 'row-line';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = row.tabTitle || row.tabUrl || '—';
    const detail = document.createElement('div');
    detail.className = 'detail';
    detail.textContent = `${formatTime(row.startedAt)} · ${row.minutes.toFixed(1)} ${t(
      'history.minutes',
      lang(),
    )} · ${row.lines} ${t('history.lines', lang())} · ${row.keyName || '—'} · ${row.reason}`;
    line.appendChild(name);
    line.appendChild(detail);
    container.appendChild(line);
  }
}

async function loadLogs() {
  const container = $('logList');
  container.innerHTML = '';
  const response = await sendRuntime(MSG.LOG_LIST);
  if (!response.ok || !response.errors.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = t('logs.empty', lang());
    container.appendChild(p);
    return;
  }
  for (const row of response.errors) {
    const line = document.createElement('div');
    line.className = 'row-line';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = `${row.scope}: ${row.message}`;
    const detail = document.createElement('div');
    detail.className = 'detail';
    detail.textContent = `${formatTime(row.at)}${row.detail ? ` — ${row.detail}` : ''}`;
    line.appendChild(name);
    line.appendChild(detail);
    container.appendChild(line);
  }
}

function renderTest(result) {
  const container = $('testOutput');
  container.innerHTML = '';
  if (!result) return;
  if (!result.steps) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = result.error || '—';
    container.appendChild(p);
    return;
  }
  for (const step of result.steps) {
    const row = document.createElement('div');
    row.className = `test-step ${step.ok ? 'ok' : 'bad'}`;
    const mark = document.createElement('span');
    mark.className = 'mark';
    mark.textContent = step.ok ? '✓' : '✕';
    const body = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'step-name';
    name.textContent = step.name;
    const detail = document.createElement('div');
    detail.className = 'step-detail';
    detail.textContent = step.detail || '';
    body.appendChild(name);
    body.appendChild(detail);
    row.appendChild(mark);
    row.appendChild(body);
    container.appendChild(row);
  }
  const summary = document.createElement('div');
  summary.className = `test-step ${result.ok ? 'ok' : 'bad'}`;
  const mark = document.createElement('span');
  mark.className = 'mark';
  mark.textContent = result.ok ? '✓' : '✕';
  const body = document.createElement('div');
  const name = document.createElement('div');
  name.className = 'step-name';
  name.textContent = result.ok ? t('msg.testOk', lang()) : t('msg.testFail', lang());
  body.appendChild(name);
  summary.appendChild(mark);
  summary.appendChild(body);
  container.appendChild(summary);
}

/* ---------------- init ---------------- */

function bind() {
  for (const navButton of $('nav').querySelectorAll('button')) {
    navButton.addEventListener('click', () => {
      for (const el of $('nav').querySelectorAll('button')) el.classList.remove('active');
      navButton.classList.add('active');
      const target = navButton.dataset.section;
      for (const section of document.querySelectorAll('.section')) {
        section.classList.toggle('active', section.id === `sec-${target}`);
      }
      if (target === 'diagnostics') {
        loadHistory();
        loadLogs();
      }
      if (target === 'engine') {
        enginePanel.render();
        if (!engineStarted) {
          engineStarted = true;
          enginePanel.init();
        }
      }
    });
  }

  for (const el of document.querySelectorAll('[data-path]')) {
    const handler = () => {
      const value = readControl(el);
      const path = el.dataset.path;
      if (path === 'session.providerId') {
        const model = defaultModelFor(value);
        settings = setPath(settings, 'session.model', model);
        $('defaultModel').value = model;
        // A Gemini voice name is not valid for another provider.
        settings.audio.voiceName = '';
        fillVoiceList(value);
      }
      scheduleSave(path, value);
    };
    el.addEventListener('input', () => {
      if (el.type === 'range') paintRange(el);
      if (el.type === 'color' || el.type === 'range') {
        renderSubtitlePreviewFromControl(el);
        return;
      }
      if (el.tagName === 'SELECT' || el.type === 'checkbox') handler();
    });
    el.addEventListener('change', () => {
      if (el.type === 'color' || el.type === 'range') {
        renderSubtitlePreviewFromControl(el);
        handler();
      } else if (el.tagName === 'SELECT' || el.type === 'checkbox') {
        handler();
      } else {
        handler();
      }
    });
  }

  $('audioModeSeg').addEventListener('click', (event) => {
    const target = event.target.closest('button[data-value]');
    if (!target) return;
    settings.audio.mode = target.dataset.value;
    paintSeg('audioModeSeg', settings.audio.mode);
    save({ audio: { mode: settings.audio.mode } }, t('msg.saved', lang()));
  });

  $('subsModeSeg').addEventListener('click', (event) => {
    const target = event.target.closest('button[data-value]');
    if (!target) return;
    settings.subtitles.mode = target.dataset.value;
    paintSeg('subsModeSeg', settings.subtitles.mode);
    renderSubtitlePreview();
    save({ subtitles: { mode: settings.subtitles.mode } }, t('msg.saved', lang()));
  });

  const baseUrlInput = document.querySelector('[data-path="advanced.openaiBaseUrl"]');
  if (baseUrlInput) {
    baseUrlInput.addEventListener('change', async () => {
      const allowed = await ensureOriginPermission(baseUrlInput.value);
      if (!allowed) toast(t('msg.captureNotAllowed', lang()), true);
    });
  }

  $('uiLang').addEventListener('change', async () => {
    const next = $('uiLang').value;
    const response = await sendRuntime(MSG.UPDATE_SETTINGS, { patch: { ui: { lang: next } } });
    if (response.ok) {
      settings = response.settings;
      applyI18n(document, next);
      fillLanguageSelects();
      renderKeys();
      syncForm();
      toast(t('msg.saved', next));
    }
  });

  $('keyProvider').addEventListener('change', () => {
    if (!editingId) $('keyModel').value = defaultModelFor($('keyProvider').value);
  });

  $('keyForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const payload = {
      name: $('keyName').value.trim(),
      providerId: $('keyProvider').value,
      model: $('keyModel').value.trim() || defaultModelFor($('keyProvider').value),
      secret: $('keySecret').value.trim(),
    };
    if (!payload.secret) {
      toast(t('msg.secretMissing', lang()), true);
      return;
    }

    // One-field flow: the key alone. The service worker checks the key and
    // picks the provider and model that the key is allowed to use.
    if (!editingId && !$('keyManual').open) {
      const saveBtn = $('keySaveBtn');
      const idleText = saveBtn.textContent;
      saveBtn.disabled = true;
      saveBtn.textContent = t('keys.probing', lang());
      const probe = await sendRuntime(MSG.KEY_QUICK_ADD, { secret: payload.secret, force: true });
      saveBtn.disabled = false;
      saveBtn.textContent = idleText;
      if (!probe.ok) {
        const plan = explainProbeFailure(probe);
        const reason =
          probe.error === 'no-usable-model'
            ? t('msg.noUsableModel', lang())
            : t(`probe.${plan.code}`, lang());
        toast(`${t('msg.probeFail', lang())}: ${reason}`, true);
        return;
      }
      resetForm();
      await refreshState();
      if (probe.unchecked) {
        toast(`${t('msg.keySavedUnchecked', lang())} — ${t(`probe.${probe.unchecked}`, lang())}`, true);
        return;
      }
      toast(`${t('msg.keyAddedAuto', lang())} · ${probe.model}`);
      return;
    }

    let response;
    if (editingId) {
      response = await sendRuntime(MSG.KEY_UPDATE, {
        id: editingId,
        patch: {
          name: payload.name,
          providerId: payload.providerId,
          model: payload.model,
          secret: payload.secret,
        },
      });
    } else {
      response = await sendRuntime(MSG.KEY_ADD, payload);
    }
    if (!response.ok) {
      toast(response.error || t('msg.startFailed', lang()), true);
      return;
    }
    const wasEditing = Boolean(editingId);
    resetForm();
    await loadKeys();
    toast(t(wasEditing ? 'msg.saved' : 'msg.keyAdded', lang()));
  });

  $('keyCancelBtn').addEventListener('click', resetForm);
  $('refreshHistory').addEventListener('click', loadHistory);
  $('clearHistory').addEventListener('click', async () => {
    await sendRuntime(MSG.HISTORY_CLEAR);
    loadHistory();
  });
  $('refreshLogs').addEventListener('click', loadLogs);
  $('clearLogs').addEventListener('click', async () => {
    await sendRuntime(MSG.LOG_CLEAR);
    loadLogs();
  });

  $('runTest').addEventListener('click', async () => {
    const output = $('testOutput');
    output.innerHTML = `<div class="test-step"><span class="mark">…</span><div><div class="step-name">${t(
      'test.running',
      lang(),
    )}</div></div></div>`;
    const response = await sendRuntime(MSG.SELF_TEST);
    renderTest(response);
    await loadKeys();
  });
}

function renderSubtitlePreviewFromControl(el) {
  const path = el.dataset.path;
  settings = setPath(settings, path, readControl(el));
  renderSubtitlePreview();
}

async function init() {
  const response = await sendRuntime(MSG.GET_STATE);
  if (!response || !response.ok) {
    document.body.innerHTML = '<p style="padding:24px">Sh.M LiveDub AI could not load its settings.</p>';
    return;
  }
  settings = response.settings;
  keys = response.keys || [];
  applyI18n(document, settings.ui.lang);
  const versionTag = $('extVersion');
  if (versionTag) versionTag.textContent = `v${chrome.runtime.getManifest().version}`;
  fillLanguageSelects();
  fillModelList([]);
  resetForm();
  fillVoiceList(settings.session.providerId);
  syncForm();
  attachRangeReadouts();
  refreshRangeReadouts();
  renderKeys();
  bind();
  enginePanel = createEnginePanel({
    getSettings: () => settings,
    setSettings: (next) => {
      settings = next;
    },
    toast,
    lang,
    t,
  });
  enginePanel.render();
}

init();
