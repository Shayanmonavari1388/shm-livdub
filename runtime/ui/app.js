/**
 * Control panel for the local engine.
 *
 * The page is served from the same 127.0.0.1 port as the engine, so it pairs
 * itself with /v1/pair/auto and needs no typing. Every button calls a real
 * endpoint; nothing is simulated.
 */
const $ = (id) => document.getElementById(id);

const STAGE_LABEL = { stt: 'تشخیص گفتار', translate: 'ترجمه', tts: 'صدا', vad: 'تشخیص سکوت' };
const SIZE_LABEL = { small: 'کوچک', medium: 'متوسط', large: 'بزرگ', huge: 'خیلی بزرگ' };
const QUALITY_LABEL = { basic: 'پایه', good: 'خوب', high: 'بالا', best: 'بهترین' };

const state = { token: null, busy: false, translated: '', videoJob: null, videoUrls: [], videoLastLine: '' };

async function pair() {
  const response = await fetch('/v1/pair/auto', { method: 'POST' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data.error === 'pairing-code-required'
        ? 'اتصال خودکار خاموش است. کد شش‌رقمی را در افزونه بزنید.'
        : 'اتصال به موتور نشد.',
    );
  }
  state.token = data.token;
  return state.token;
}

/** Fetch with the pairing token; a 401 pairs again once and retries. */
async function rawFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers['x-livdub-token'] = state.token;
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401 && !options.retried) {
    await pair();
    return rawFetch(path, { ...options, retried: true });
  }
  return response;
}

/** JSON helper: sends JSON when there is a body and throws the server error. */
async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers['content-type'] = 'application/json';
  const response = await rawFetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `خطای ${response.status}`);
  return data;
}

function log(text, kind = 'info') {
  const box = $('setup-log');
  const line = document.createElement('div');
  line.className = `line ${kind}`;
  line.textContent = text;
  box.prepend(line);
  while (box.childElementCount > 40) box.lastElementChild.remove();
}

function setNote(text) {
  $('setup-note').textContent = text;
}

function setProgress(percent) {
  $('bar-fill').style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['btn-setup', 'btn-prereq', 'setup-profile', 'btn-bench', 'btn-translate', 'btn-speak', 'btn-folder', 'btn-copy', 'btn-report', 'btn-stop']) {
    $(id).disabled = busy;
  }
  document.querySelectorAll('#models button').forEach((button) => {
    button.disabled = busy;
  });
}

function benchLine(bench) {
  const parts = [];
  for (const stage of ['stt', 'translate']) {
    const row = bench && bench[stage];
    if (!row) continue;
    parts.push(
      `${STAGE_LABEL[stage]}: ضریب ${row.rtf} (${Math.round(row.wallMs)} میلی‌ثانیه برای ${Math.round(row.audioMs)} میلی‌ثانیه صدا)`,
    );
  }
  return parts.length ? parts.join(' · ') : 'نتیجه‌ای ثبت نشد.';
}

function renderStatus(status) {
  const pill = $('state-pill');
  if (status.ready) {
    pill.textContent = 'آماده';
    pill.className = 'pill ok';
    setNote('همه‌ی قطعه‌ها نصب است.');
  } else {
    pill.textContent = 'نصب لازم است';
    pill.className = 'pill warn';
    setNote(`کم است: ${status.missing.join('، ')}`);
  }
  $('version').textContent = status.version;
  $('port').textContent = location.port;
  $('code').textContent = status.pairingCode || '—';
  $('models-dir').textContent = status.modelsDir;
}

function renderHardware(hardware, status) {
  const gpus = hardware.gpus.map((gpu) => `${gpu.name}${gpu.vramMb ? ` (${gpu.vramMb} MB)` : ''}`);
  const warm = [];
  if (status.warm && status.warm.transcriber) warm.push(`گفتار: ${status.warm.transcriber}`);
  if (status.warm && status.warm.translator) warm.push(`ترجمه: ${status.warm.translator}`);
  const os = hardware.os ? `${hardware.os.name} ${hardware.os.release} (${hardware.os.arch})` : 'شناسایی نشد';
  const rows = [
    ['سیستم‌عامل', os],
    ['پردازنده', `${hardware.cpu.model} — ${hardware.cpu.cores} هسته`],
    ['حافظه', `${hardware.memory.totalMb} MB کل، ${hardware.memory.freeMb} MB آزاد`],
    ['کارت گرافیک', gpus.length ? gpus.join(' · ') : 'شناسایی نشد'],
    ['موتورهای گرم', warm.length ? warm.join(' · ') : 'هنوز گرم نشده'],
  ];
  $('hardware').innerHTML = rows
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join('');
}

function renderMeasured(measured) {
  const box = $('measured');
  const rows = [];
  for (const stage of ['stt', 'translate']) {
    const row = measured && measured[stage];
    if (!row) continue;
    rows.push(
      `<div><dt>${STAGE_LABEL[stage]}</dt><dd>ضریب ${row.rtf} — ${escapeHtml(row.model)}</dd></div>`,
    );
  }
  box.innerHTML = rows.length
    ? rows.join('')
    : '<p class="muted">هنوز اندازه‌گیری نشده است.</p>';
}

function renderModels(models) {
  const order = ['stt', 'translate', 'tts'];
  const groups = order
    .map((stage) => [stage, models.filter((model) => model.stage === stage)])
    .filter(([, rows]) => rows.length);

  $('models').innerHTML = groups
    .map(
      ([stage, rows]) => `
        <div class="stage">
          <h3>${STAGE_LABEL[stage] || stage}</h3>
          ${rows
            .map((model) => {
              const badges = [
                `<span class="badge">${SIZE_LABEL[model.sizeClass] || model.sizeClass}</span>`,
                `<span class="badge">کیفیت ${QUALITY_LABEL[model.qualityClass] || model.qualityClass}</span>`,
                model.installed ? '<span class="badge installed">نصب‌شده</span>' : '',
              ]
                .filter(Boolean)
                .join('');
              const action = model.installed
                ? `<button class="tiny danger" data-action="remove" data-id="${model.id}">حذف</button>`
                : model.installable
                  ? `<button class="tiny" data-action="install" data-id="${model.id}">نصب</button>`
                  : '<span class="meta">قابل نصب نیست</span>';
              return `
                <div class="model">
                  <div class="name">
                    <b>${escapeHtml(model.name)}</b>
                    ${badges}
                    <span class="meta">${model.downloadMb} MB</span>
                  </div>
                  ${action}
                </div>`;
            })
            .join('')}
        </div>`,
    )
    .join('');
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

async function refresh() {
  const [status, hardware, models] = await Promise.all([
    api('/v1/status'),
    api('/v1/hardware'),
    api('/v1/models'),
  ]);
  renderStatus(status);
  renderHardware(hardware.hardware, status);
  renderMeasured(status.measured);
  renderModels(models.models);
  return status;
}

async function followJob(id, onUpdate = () => {}) {
  for (;;) {
    const { job } = await api(`/v1/jobs/${id}`);
    onUpdate(job);
    if (['done', 'failed', 'cancelled'].includes(job.state)) return job;
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
}


const PROFILE_LABEL = { auto: 'خودکار', performance: 'سبک', balanced: 'متعادل', quality: 'بهترین کیفیت' };

function selectedProfile() {
  return $('setup-profile').value || 'auto';
}

function rememberPanelChoices() {
  try {
    localStorage.setItem('livdub-panel-choices', JSON.stringify({
      profile: selectedProfile(),
      source: $('video-source').value,
      target: $('video-target').value,
      mode: $('video-mode').value,
    }));
  } catch { /* private mode */ }
}

function restorePanelChoices() {
  try {
    const saved = JSON.parse(localStorage.getItem('livdub-panel-choices') || '{}');
    if (['auto', 'performance', 'balanced', 'quality'].includes(saved.profile)) $('setup-profile').value = saved.profile;
    if ([...$('video-source').options].some((o) => o.value === saved.source)) $('video-source').value = saved.source;
    if ([...$('video-target').options].some((o) => o.value === saved.target)) $('video-target').value = saved.target;
    if (['offline', 'online'].includes(saved.mode)) $('video-mode').value = saved.mode;
    $('video-online-box').classList.toggle('hidden', $('video-mode').value !== 'online');
  } catch { /* first run */ }
}

/** Show exactly which models auto/manual selection will download, before downloading. */
async function refreshSetupPlan() {
  const profile = selectedProfile();
  const source = $('video-source').value || 'auto';
  const target = $('video-target').value || 'fa';
  rememberPanelChoices();
  try {
    const query = new URLSearchParams({ profile, source, target });
    const data = await api(`/v1/recommend?${query}`);
    const plan = data.plans && data.plans[0];
    if (!plan || !plan.ready) {
      $('setup-plan').textContent = 'برای این زبان و سیستم، مدل آفلاین کامل پیدا نشد؛ روش آنلاین یا زبان مقصد فارسی/انگلیسی را انتخاب کنید.';
      return null;
    }
    const names = [plan.stt, plan.translate, plan.tts].filter(Boolean).map((item) => item.model.name).join(' + ');
    const remainingMb = plan.remainingDownloadMb ?? plan.downloadMb;
    const size = remainingMb >= 1024 ? `${faNumber(remainingMb / 1024, 2)} گیگابایت` : `${faNumber(remainingMb, 0)} مگابایت`;
    $('setup-plan').textContent = remainingMb === 0
      ? `${PROFILE_LABEL[profile]} برای این سیستم: ${names} — همه مدل‌ها نصب‌اند و دوباره دانلود نمی‌شوند.`
      : `${PROFILE_LABEL[profile]} برای این سیستم: ${names} — فقط مدل‌های نصب‌نشده دانلود می‌شوند، حدود ${size}.`;
    return plan;
  } catch (error) {
    $('setup-plan').textContent = `برنامه مدل خوانده نشد: ${error.message}`;
    return null;
  }
}

async function runSetup({ automatic = false, prerequisitesOnly = false } = {}) {
  if (state.busy) return;
  setBusy(true);
  setProgress(3);
  log(prerequisitesOnly ? 'فقط پیش‌نیازها نصب می‌شوند؛ هیچ مدلی دانلود نمی‌شود.' : automatic ? 'بررسی خودکار شروع شد.' : `نصب با انتخاب ${PROFILE_LABEL[selectedProfile()]} شروع شد.`);
  try {
    const started = await api('/v1/setup', {
      method: 'POST',
      body: JSON.stringify({ profile: selectedProfile(), targetLang: $('video-target').value || 'fa', sourceLang: $('video-source').value || 'auto', prerequisitesOnly }),
    });
    const job = await followJob(started.job.id, (update) => {
      const percent = update.total ? (update.done / update.total) * 100 : 12;
      setProgress(percent);
      if (update.current) setNote(String(update.current).slice(0, 120));
    });
    if (job.state === 'done') {
      setProgress(100);
      const result = job.result || {};
      log(result.prerequisitesOnly ? 'پیش‌نیازها آماده شد؛ مدلی دانلود نشد.' : result.reusedInstalled ? 'مدل‌های نصب‌شده دوباره استفاده شدند؛ دانلود تازه‌ای انجام نشد.' : `آماده شد. پروفایل: ${result.profile}${result.autoReason ? ` — ${result.autoReason}` : ''}`, 'ok');
      if (result.benchmark) log(benchLine(result.benchmark), 'ok');
      if (result.failed && result.failed.length) {
        log(`نصب نشد: ${result.failed.map((item) => item.id || item).join('، ')}`, 'bad');
      }
      await refresh();
    } else {
      log(`نصب کامل نشد: ${job.error || job.state}`, 'bad');
    }
  } catch (error) {
    log(error.message, 'bad');
  } finally {
    setBusy(false);
  }
}

async function runBench() {
  if (state.busy) return;
  setBusy(true);
  setNote('اندازه‌گیری با موتور گرم…');
  log('اندازه‌گیری شروع شد.');
  try {
    const { bench } = await api('/v1/bench', { method: 'POST' });
    log(benchLine(bench), 'ok');
    await refresh();
  } catch (error) {
    log(error.message, 'bad');
  } finally {
    setBusy(false);
  }
}

async function translateNow() {
  const text = $('src').value.trim();
  if (!text) {
    $('out').textContent = 'متن خالی است.';
    return;
  }
  setBusy(true);
  $('out').textContent = 'در حال ترجمه…';
  try {
    const data = await api('/v1/translate', {
      method: 'POST',
      body: JSON.stringify({ text, source: 'auto', target: 'fa' }),
    });
    state.translated = data.text;
    $('out').textContent = `فارسی: ${data.text}  (مسیر: ${data.path})`;
  } catch (error) {
    $('out').textContent = `ترجمه نشد: ${error.message}`;
  } finally {
    setBusy(false);
  }
}

function playPcm(base64, sampleRate) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2));
  const context = new AudioContext();
  const buffer = context.createBuffer(1, pcm.length, sampleRate || 22050);
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < pcm.length; index += 1) channel[index] = pcm[index] / 32768;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
  source.onended = () => context.close();
}

async function speakNow() {
  const text = state.translated || $('src').value.trim();
  if (!text) {
    $('out').textContent = 'اول متن را ترجمه کنید.';
    return;
  }
  setBusy(true);
  try {
    const data = await api('/v1/tts', {
      method: 'POST',
      body: JSON.stringify({ text, target: 'fa' }),
    });
    playPcm(data.pcmBase64, data.sampleRate);
    $('out').textContent = `صدا ساخته شد (${data.sampleRate} هرتز).`;
  } catch (error) {
    $('out').textContent = `صدا ساخته نشد: ${error.message}`;
  } finally {
    setBusy(false);
  }
}

async function openFolder() {
  try {
    const data = await api('/v1/open-folder', { method: 'POST' });
    log(`پوشه باز شد: ${data.dir}`, 'ok');
  } catch (error) {
    log(`پوشه باز نشد: ${error.message}`, 'bad');
  }
}

async function copyCode() {
  const code = $('code').textContent.trim();
  if (!code || code === '—') {
    log('کد اتصال آماده نیست.', 'bad');
    return;
  }
  try {
    await navigator.clipboard.writeText(code);
    log('کد اتصال کپی شد.', 'ok');
  } catch {
    // Older browsers without the async clipboard.
    const area = document.createElement('textarea');
    area.value = code;
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    area.remove();
    log(copied ? 'کد اتصال کپی شد.' : 'کد کپی نشد؛ آن را دستی یادداشت کنید.', copied ? 'ok' : 'bad');
  }
}

async function stopEngine() {
  if (state.busy) return;
  if (!window.confirm('موتور خاموش شود؟')) return;
  setBusy(true);
  try {
    await api('/v1/shutdown', { method: 'POST' });
    const pill = $('state-pill');
    pill.textContent = 'خاموش شد';
    pill.className = 'pill';
    setNote('موتور خاموش شد. برای اجرای دوباره، برنامه را از نو باز کنید.');
    log('موتور خاموش شد.', 'ok');
    // The server is gone now, so keep the buttons off.
  } catch (error) {
    log(`خاموش نشد: ${error.message}`, 'bad');
    setBusy(false);
  }
}

async function modelAction(action, id) {
  if (state.busy) return;
  setBusy(true);
  try {
    if (action === 'remove') {
      await api(`/v1/models/${encodeURIComponent(id)}`, { method: 'DELETE' });
      log(`${id} حذف شد.`, 'ok');
      await refresh();
    } else {
      const started = await api('/v1/install', {
        method: 'POST',
        body: JSON.stringify({ models: [id] }),
      });
      const job = await followJob(started.job.id, (update) => {
        const percent = update.totalBytes
          ? (update.bytes / update.totalBytes) * 100
          : (update.done / Math.max(1, update.total)) * 100;
        setProgress(percent);
        setNote(`دریافت ${update.current || id}`);
      });
      if (job.state === 'done') {
        log(`${id} نصب شد.`, 'ok');
        await refresh();
      } else {
        log(`${id} نصب نشد: ${job.error || job.state}`, 'bad');
      }
    }
  } catch (error) {
    log(error.message, 'bad');
  } finally {
    setBusy(false);
  }
}

/* ------------------------- video dubbing ------------------------- */

function videoLog(text, kind = 'info') {
  const box = $('video-log');
  const line = document.createElement('div');
  line.className = `line ${kind}`;
  line.textContent = text;
  box.prepend(line);
  while (box.childElementCount > 60) box.lastElementChild.remove();
}

function faNumber(value, digits = 1) {
  return Number(value).toLocaleString('fa-IR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatBytes(bytes) {
  if (!bytes) return '۰';
  if (bytes < 1024 * 1024) return `${faNumber(bytes / 1024, bytes < 100 * 1024 ? 1 : 0)} کیلوبایت`;
  const mb = bytes / 1024 / 1024;
  return mb >= 1024 ? `${faNumber(mb / 1024, 2)} گیگابایت` : `${faNumber(mb, 1)} مگابایت`;
}

const ONLINE_FIELDS_FA = {
  baseUrl: 'نشانی پایه',
  apiKey: 'کلید API',
  sttModel: 'مدل تشخیص گفتار',
  chatModel: 'مدل ترجمه',
  ttsModel: 'مدل صدا',
  voice: 'صدای گفتار',
};

const RUNTIME_FIELDS_FA = {
  'stt-engine': 'موتور تشخیص گفتار',
  'translate-engine': 'موتور ترجمه',
  'tts-engine': 'موتور صدا',
  'stt-model': 'مدل تشخیص گفتار',
  'translate-model': 'مدل ترجمه',
  'tts-model': 'مدل صدا',
  'stt-file': 'فایل مدل تشخیص گفتار',
  'translate-file': 'فایل مدل ترجمه',
  'tts-file': 'فایل مدل صدا',
  ffmpeg: 'ffmpeg',
};

function translateList(items, map) {
  return (items || []).map((item) => map[item] || item).join('، ');
}

/** Turn raw server error codes into short Persian lines for the panel. */
function onlineErrorText(message) {
  const text = String(message || '');
  if (text.includes('bad-base-url')) return 'نشانی پایه درست نیست؛ باید با http:// یا https:// شروع شود.';
  const status = Number((text.match(/online-test-failed:(\d+)/) || [])[1]);
  if (status === 401 || status === 403) return 'کلید API پذیرفته نشد؛ کلید را بررسی کنید.';
  if (status === 404) return 'نشانی پیدا نشد؛ آدرس پایه را بررسی کنید (معمولاً به /v1 ختم می‌شود).';
  if (status === 429) return 'سرویس شلوغ است یا سقف مصرف پر شده؛ کمی بعد دوباره تست کنید.';
  if (status >= 500) return `سرویس خطای داخلی داد (${faNumber(status, 0)})؛ کمی بعد دوباره تست کنید.`;
  if (text.includes('unexpected-response')) return 'پاسخ سرویس فهرست مدل نبود؛ آدرس پایه را بررسی کنید (معمولاً به /v1 ختم می‌شود).';
  if (text.includes('online-config-missing')) {
    const fields = (text.split(':')[1] || '').split(',').map((item) => ONLINE_FIELDS_FA[item.trim()] || item.trim()).filter(Boolean);
    return `این بخش‌ها را پر کنید: ${fields.join('، ')}`;
  }
  if (/fetch failed|Failed to fetch|timeout|aborted|ECONNREFUSED|ENOTFOUND/i.test(text)) {
    return 'به سرویس وصل نشد؛ اینترنت و نشانی پایه را بررسی کنید.';
  }
  return text.split('\n')[0].slice(0, 140);
}

function showVideoFile() {
  const file = $('video-file').files && $('video-file').files[0];
  const name = $('video-file-name');
  name.textContent = file ? file.name : 'فایلی انتخاب نشده است';
  name.classList.toggle('has-file', Boolean(file));
  name.title = file ? file.name : '';
}

function setVideoBusy(busy) {
  for (const id of ['video-file', 'video-mode', 'video-source', 'video-target', 'btn-video-dub', 'btn-online-save', 'btn-online-test']) {
    $(id).disabled = busy;
  }
  $('btn-video-cancel').disabled = !busy;
}

const GEMINI_PRESET = {
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  sttModel: 'gemini-2.5-flash',
  chatModel: 'gemini-2.5-flash',
  ttsModel: 'gemini-2.5-flash-preview-tts',
  voice: 'Kore',
};

/** Gemini needs only a key: fill its address and models automatically. */
function applyOnlineProvider() {
  if ($('online-provider').value !== 'gemini') return;
  if (!$('online-base').value.trim() || /api\.openai\.com/.test($('online-base').value)) {
    $('online-base').value = GEMINI_PRESET.baseUrl;
  }
  if (!$('online-stt').value.trim() || $('online-stt').value.trim() === 'whisper-1') {
    $('online-stt').value = GEMINI_PRESET.sttModel;
  }
  if (!$('online-chat').value.trim() || $('online-chat').value.trim() === 'gpt-4o-mini') {
    $('online-chat').value = GEMINI_PRESET.chatModel;
  }
  if (!$('online-tts').value.trim() || $('online-tts').value.trim() === 'tts-1') {
    $('online-tts').value = GEMINI_PRESET.ttsModel;
  }
  if (!$('online-voice').value.trim() || $('online-voice').value.trim() === 'alloy') {
    $('online-voice').value = GEMINI_PRESET.voice;
  }
}

async function loadVideoInfo() {
  try {
    const info = await api('/v1/video/info');
    const online = info.online || {};
    $('online-provider').value =
      online.provider === 'gemini' || /generativelanguage/.test(online.baseUrl || '')
        ? 'gemini'
        : 'openai-compatible';
    applyOnlineProvider();
    $('online-base').value = online.baseUrl || $('online-base').value;
    if (online.sttModel) $('online-stt').value = online.sttModel;
    if (online.chatModel) $('online-chat').value = online.chatModel;
    if (online.ttsModel) $('online-tts').value = online.ttsModel;
    if (online.voice && online.voice !== 'alloy') $('online-voice').value = online.voice;
    applyOnlineProvider();
    $('online-key').placeholder = online.hasKey ? `ذخیره شده (${online.keyHint})` : 'کلید API';
    $('online-state').textContent = online.configured ? 'تنظیمات آنلاین ذخیره شده است.' : 'تنظیمات آنلاین کامل نیست.';
    if (!info.ffmpeg) {
      $('video-hint').textContent = 'ffmpeg همراه برنامه است و اگر نباشد، هنگام دوبله خودکار نصب می‌شود.';
    } else if (!info.offline.ready) {
      $('video-hint').textContent = 'روش آفلاین به مدل محلی نیاز دارد؛ روش آنلاین به مدل محلی نیاز ندارد.';
    }
    return info;
  } catch (error) {
    videoLog(`وضعیت ویدیو خوانده نشد: ${error.message}`, 'bad');
    return null;
  }
}

async function saveOnlineSettings(quiet = false) {
  try {
    const data = await api('/v1/video/online', {
      method: 'POST',
      body: JSON.stringify({
        provider: $('online-provider').value,
        baseUrl: $('online-base').value.trim(),
        apiKey: $('online-key').value.trim(),
        sttModel: $('online-stt').value.trim(),
        chatModel: $('online-chat').value.trim(),
        ttsModel: $('online-tts').value.trim(),
        voice: $('online-voice').value.trim() || 'alloy',
      }),
    });
    $('online-key').value = '';
    $('online-key').placeholder = data.online.hasKey ? `ذخیره شده (${data.online.keyHint})` : 'کلید API';
    $('online-state').textContent = data.online.configured ? 'تنظیمات آنلاین ذخیره شد.' : 'تنظیمات آنلاین کامل نیست.';
    if (!quiet) videoLog('تنظیمات آنلاین ذخیره شد.', 'ok');
    return true;
  } catch (error) {
    $('online-state').textContent = 'ذخیره نشد.';
    if (!quiet) videoLog(`تنظیمات آنلاین ذخیره نشد: ${onlineErrorText(error.message)}`, 'bad');
    return false;
  }
}

async function testOnline() {
  $('online-state').textContent = 'در حال تست…';
  try {
    const data = await api('/v1/video/online/test', {
      method: 'POST',
      body: JSON.stringify({
        provider: $('online-provider').value,
        baseUrl: $('online-base').value.trim(),
        apiKey: $('online-key').value.trim(),
      }),
    });
    $('online-state').textContent = `اتصال درست است (${data.models} مدل).`;
    videoLog(`اتصال آنلاین درست است: ${data.models} مدل پیدا شد.`, 'ok');
  } catch (error) {
    $('online-state').textContent = 'اتصال ناموفق بود.';
    videoLog(`تست آنلاین ناموفق بود: ${onlineErrorText(error.message)}`, 'bad');
  }
}

async function followVideoJob(id) {
  for (;;) {
    const { job } = await api(`/v1/jobs/${id}`);
    if (job.total) $('video-bar').style.width = `${Math.min(99, Math.round((job.done / job.total) * 100))}%`;
    if (job.current && job.current !== state.videoLastLine && !job.cancelling) {
      state.videoLastLine = job.current;
      videoLog(job.current);
    }
    if (['done', 'failed', 'cancelled'].includes(job.state)) return job;
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
}

/** Short Persian text for the start errors the video route can return. */
function videoStartError(data, status) {
  const messages = {
    'not-ready': () => `مدل‌های محلی آماده نیست: ${translateList(data.missing, RUNTIME_FIELDS_FA)}`,
    'ffmpeg-missing': () => 'نصب خودکار ffmpeg کامل نشد؛ اینترنت را بررسی و دوباره تلاش کنید.',
    'online-config-missing': () => `تنظیمات آنلاین کم است: ${translateList(data.missing, ONLINE_FIELDS_FA)}`,
    'empty-upload': () => 'فایل ویدیو خالی است.',
    busy: () => 'یک کار دیگر در حال اجراست. کمی صبر کنید.',
  };
  return messages[data.error] ? messages[data.error]() : data.error || `خطای ${status}`;
}

function videoJobError(message) {
  const text = String(message || '');
  if (text.includes('no-audio')) return 'در این ویدیو صدایی پیدا نشد.';
  if (text.includes('ffmpeg-missing')) return 'نصب خودکار ffmpeg کامل نشد؛ اینترنت را بررسی و دوباره تلاش کنید.';
  if (text.includes('no-dub-segments') || text.includes('piper')) return 'صدای دوبله ساخته نشد؛ دکمه «فقط نصب پیش‌نیازها» را بزنید و دوباره تلاش کنید.';
  if (text.includes('online-config-missing')) return onlineErrorText(text);
  return text.split('\n')[0].slice(0, 160);
}

async function startVideoDub() {
  if (state.videoJob) return;
  const file = $('video-file').files && $('video-file').files[0];
  if (!file) {
    videoLog('اول یک فایل ویدیو انتخاب کنید.', 'bad');
    return;
  }
  const mode = $('video-mode').value;
  const source = $('video-source').value || 'auto';
  const target = $('video-target').value || 'fa';
  rememberPanelChoices();
  if (source !== 'auto' && source === target) {
    videoLog('زبان مبدأ و مقصد یکی است؛ زبان دوبله را عوض کنید.', 'bad');
    return;
  }
  if (mode === 'offline' && !['fa', 'en'].includes(target)) {
    videoLog('صدای آفلاین فعلاً فارسی و انگلیسی است؛ برای این زبان روش آنلاین را انتخاب کنید.', 'bad');
    return;
  }
  if (mode === 'online' && !(await saveOnlineSettings(true))) return;
  setVideoBusy(true);
  $('video-bar').style.width = '2%';
  $('video-result').classList.add('hidden');
  state.videoLastLine = '';
  videoLog(`دوبله شروع شد: ${file.name} (${mode === 'online' ? 'آنلاین' : 'آفلاین'}، ${source} ← ${target})`);
  let started;
  try {
    const query = new URLSearchParams({ name: file.name, mode, target, source });
    const response = await rawFetch(`/v1/video/dub?${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: file,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) throw new Error(videoStartError(data, response.status));
    started = data.job;
  } catch (error) {
    setVideoBusy(false);
    $('video-bar').style.width = '0%';
    videoLog(`دوبله شروع نشد: ${error.message}`, 'bad');
    return;
  }
  state.videoJob = started.id;
  try {
    const job = await followVideoJob(started.id);
    if (job.state === 'done') {
      $('video-bar').style.width = '100%';
      const result = job.result || {};
      videoLog(`تمام شد: ${result.outputName} (${formatBytes(result.bytes)}${result.segments ? `، ${faNumber(result.segments, 0)} قطعه` : ''})`, 'ok');
      if (result.failed && result.failed.length) videoLog(`${faNumber(result.failed.length, 0)} قطعه دوبله نشد.`, 'bad');
      await showOutput(result.outputName, result.srtName || null);
      await refreshOutputs();
    } else if (job.state === 'cancelled') {
      $('video-bar').style.width = '0%';
      videoLog('دوبله لغو شد.', 'bad');
    } else {
      $('video-bar').style.width = '0%';
      videoLog(`دوبله ناموفق بود: ${videoJobError(job.error || job.state)}`, 'bad');
    }
  } catch (error) {
    $('video-bar').style.width = '0%';
    videoLog(`پیگیری دوبله قطع شد: ${error.message}`, 'bad');
  } finally {
    state.videoJob = null;
    setVideoBusy(false);
  }
}

async function cancelVideoDub() {
  if (!state.videoJob) return;
  const button = $('btn-video-cancel');
  if (button.disabled) return;
  button.disabled = true;
  videoLog('در حال لغو…');
  try {
    await api(`/v1/jobs/${state.videoJob}`, { method: 'DELETE' });
  } catch (error) {
    button.disabled = false;
    videoLog(`لغو نشد: ${videoJobError(error.message)}`, 'bad');
  }
}

async function showOutput(name, srtName = null) {
  if (!name) return;
  try {
    const response = await rawFetch(`/v1/video/output?name=${encodeURIComponent(name)}`);
    if (!response.ok) throw new Error(`خطای ${response.status}`);
    const blob = await response.blob();
    for (const url of state.videoUrls) URL.revokeObjectURL(url);
    const url = URL.createObjectURL(blob);
    state.videoUrls = [url];
    $('video-preview').src = url;
    $('video-download').href = url;
    $('video-download').download = name;
    $('srt-download').classList.add('hidden');
    const srtFile = srtName || name.replace(/\.mp4$/i, '.srt');
    try {
      const srtResponse = await rawFetch(`/v1/video/output?name=${encodeURIComponent(srtFile)}`);
      if (srtResponse.ok) {
        const srtUrl = URL.createObjectURL(await srtResponse.blob());
        state.videoUrls.push(srtUrl);
        $('srt-download').href = srtUrl;
        $('srt-download').download = srtFile;
        $('srt-download').classList.remove('hidden');
      }
    } catch {
      // The subtitle file is optional.
    }
    $('video-result').classList.remove('hidden');
    $('video-result-note').textContent = `ذخیره در پوشه‌ی خروجی‌ها: ${name}`;
  } catch (error) {
    videoLog(`نمایش ویدیو نشد: ${error.message}`, 'bad');
  }
}

async function refreshOutputs() {
  const box = $('video-outputs');
  try {
    const data = await api('/v1/video/outputs');
    if (!data.outputs.length) {
      box.innerHTML = '<p class="muted">هنوز ویدیویی ذخیره نشده است.</p>';
      return;
    }
    box.innerHTML = data.outputs
      .map(
        (item) => `
        <div class="output-row">
          <div class="name">
            <b>${escapeHtml(item.name)}</b>
            <span class="meta">${formatBytes(item.bytes)}${item.srt ? ' + زیرنویس' : ''}</span>
          </div>
          <div class="row" style="margin:0">
            <button class="tiny" data-video-play="${escapeHtml(item.name)}" data-srt="${escapeHtml(item.srt || '')}">پخش و ذخیره</button>
            <button class="tiny danger" data-video-delete="${escapeHtml(item.name)}">حذف</button>
          </div>
        </div>`,
      )
      .join('');
  } catch (error) {
    box.innerHTML = `<p class="muted">فهرست خوانده نشد: ${escapeHtml(error.message)}</p>`;
  }
}

$('video-file').addEventListener('change', showVideoFile);
$('video-online-box').addEventListener('submit', (event) => {
  event.preventDefault();
  saveOnlineSettings(false);
});
$('video-mode').addEventListener('change', () => {
  $('video-online-box').classList.toggle('hidden', $('video-mode').value !== 'online');
  rememberPanelChoices();
});
$('setup-profile').addEventListener('change', refreshSetupPlan);
$('video-source').addEventListener('change', refreshSetupPlan);
$('video-target').addEventListener('change', refreshSetupPlan);
$('online-provider').addEventListener('change', applyOnlineProvider);
$('btn-online-save').addEventListener('click', () => saveOnlineSettings(false));
$('btn-online-test').addEventListener('click', testOnline);
$('btn-video-dub').addEventListener('click', startVideoDub);
$('btn-video-cancel').addEventListener('click', cancelVideoDub);
$('btn-video-folder').addEventListener('click', async () => {
  try {
    const data = await api('/v1/video/open-folder', { method: 'POST' });
    videoLog(`پوشه باز شد: ${data.dir}`, 'ok');
  } catch (error) {
    videoLog(`پوشه باز نشد: ${error.message}`, 'bad');
  }
});
$('video-outputs').addEventListener('click', async (event) => {
  const play = event.target.closest('button[data-video-play]');
  if (play) {
    await showOutput(play.dataset.videoPlay, play.dataset.srt || null);
    return;
  }
  const remove = event.target.closest('button[data-video-delete]');
  if (!remove) return;
  if (!window.confirm(`«${remove.dataset.videoDelete}» حذف شود؟`)) return;
  try {
    await api(`/v1/video/output?name=${encodeURIComponent(remove.dataset.videoDelete)}`, { method: 'DELETE' });
    videoLog('ویدیو حذف شد.', 'ok');
    await refreshOutputs();
  } catch (error) {
    videoLog(`حذف نشد: ${error.message}`, 'bad');
  }
});

async function copyReport() {
  const report = [
    'Sh.M LiveDub Local Runtime',
    `نسخه: ${$('version').textContent}`,
    `پورت: ${$('port').textContent}`,
    `کد اتصال: ${$('code').textContent}`,
    '',
    '--- گزارش نصب ---',
    $('setup-log').innerText,
    '',
    '--- گزارش ویدیو ---',
    $('video-log').innerText,
    '',
    '--- سخت‌افزار ---',
    $('hardware').innerText,
  ].join('\n');
  try {
    await navigator.clipboard.writeText(report);
    log('گزارش کپی شد.', 'ok');
  } catch {
    const area = document.createElement('textarea');
    area.value = report;
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { copied = false; }
    area.remove();
    log(copied ? 'گزارش کپی شد.' : 'گزارش کپی نشد.', copied ? 'ok' : 'bad');
  }
}

$('btn-setup').addEventListener('click', () => runSetup({}));
$('btn-prereq').addEventListener('click', () => runSetup({ prerequisitesOnly: true }));
$('btn-bench').addEventListener('click', runBench);
$('btn-folder').addEventListener('click', openFolder);
$('btn-copy').addEventListener('click', copyCode);
$('btn-report').addEventListener('click', copyReport);
$('btn-stop').addEventListener('click', stopEngine);
$('btn-translate').addEventListener('click', translateNow);
$('btn-speak').addEventListener('click', speakNow);
$('models').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  modelAction(button.dataset.action, button.dataset.id);
});

async function boot() {
  try {
    await pair();
    $('port').textContent = location.port;
    restorePanelChoices();
    const status = await refresh();
    loadVideoInfo();
    refreshOutputs();
    await refreshSetupPlan();
    if (!status.ready) {
      setNote('حجم مدل بالا مشخص است؛ برای شروع دانلود دکمه نصب را بزنید.');
      log('دانلود خودکار شروع نشد تا حجم مدل را ببینید و اگر خواستید سبک‌ترش کنید.');
    } else {
      setNote('همه‌ی قطعه‌ها نصب است.');
    }
  } catch (error) {
    $('state-pill').textContent = 'اتصال نشد';
    $('state-pill').className = 'pill bad';
    log(error.message, 'bad');
  }
}

boot();
