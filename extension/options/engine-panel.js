/**
 * AI Engine panel: Online, Local and Hybrid modes plus the local runtime.
 *
 * Every value shown here comes from the runtime or from the stored settings.
 * When the runtime is offline the panel says so and disables nothing else.
 */
import { MSG } from '../core/constants.js';
import { sendRuntime } from '../core/messages.js';
import { ENGINE_STAGES, resolveEnginePlan } from '../core/engine.js';

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createEnginePanel({ getSettings, setSettings, toast, lang, t }) {
  let jobTimer = null;
  let autoSetupStarted = false;

  function tr(key) {
    return t(key, lang());
  }

  function paintSeg(id, value) {
    const container = $(id);
    if (!container) return;
    for (const button of container.querySelectorAll('button')) {
      button.classList.toggle('active', button.dataset.value === value);
    }
  }

  function settings() {
    return getSettings();
  }

  function hintText(plan) {
    if (plan.mode === 'online') return tr('engine.hintOnline');
    if (plan.mode === 'local') return tr('engine.hintLocal');
    const parts = ENGINE_STAGES.map(
      (stage) => `${tr(`engine.${stage}`)}: ${tr(plan.stages[stage] === 'local' ? 'engine.local' : 'engine.online')}`,
    );
    return `${tr('engine.hintHybrid')} ${parts.join(' · ')}`;
  }

  function render() {
    const current = settings();
    if (!current) return;
    const plan = resolveEnginePlan(current);
    paintSeg('engineModeSeg', plan.mode);
    paintSeg('engineProfileSeg', current.engine.profile);
    $('engineHint').textContent = hintText(plan);
    $('hybridStages').style.display = plan.mode === 'hybrid' ? '' : 'none';
    for (const stage of ENGINE_STAGES) {
      const select = $(`stage_${stage}`);
      if (select) select.value = current.engine.stages[stage];
    }
    if ($('runtimeUrl') !== document.activeElement) $('runtimeUrl').value = current.engine.runtimeUrl;
    const paired = Boolean(current.engine.runtimeToken);
    $('runtimeState').textContent = paired ? tr('engine.paired') : tr('engine.notPaired');
    $('runtimeState').className = paired ? 'chip ok' : 'chip';
    $('localBox').style.display = plan.mode === 'online' ? 'none' : '';
  }

  async function save(patch, message) {
    const response = await sendRuntime(MSG.UPDATE_SETTINGS, { patch });
    if (!response || !response.ok) {
      toast(tr('msg.startFailed'), true);
      return null;
    }
    setSettings(response.settings);
    render();
    if (message) toast(message);
    return response.settings;
  }

  /* ----------------------------- runtime ----------------------------- */

  async function refreshStatus(quiet = false) {
    const response = await sendRuntime(MSG.ENGINE_STATUS);
    const box = $('runtimeStatus');
    if (!response || !response.ok) {
      box.className = 'runtime-line bad';
      box.textContent = `${tr('engine.offline')} — ${(response && response.error) || 'runtime-offline'}`;
      if (!quiet) toast(tr('engine.offline'), true);
      $('engineReady').textContent = tr('engine.offline');
      return null;
    }
    const missing = (response.missing || []).join(', ');
    box.className = response.ready ? 'runtime-line ok' : 'runtime-line warn';
    box.textContent = response.ready
      ? `${tr('engine.ready')} — ${response.modelsDir}`
      : `${tr('engine.missingParts')}: ${missing || tr('engine.offline')}`;
    $('engineReady').textContent = response.ready ? tr('engine.ready') : tr('engine.missingParts');
    $('engineReady').className = response.ready ? 'chip ok' : 'chip warn';
    return response;
  }

  /** Ask the runtime for the token, so the user never types a code. */
  async function tryAutoPair() {
    const response = await sendRuntime(MSG.ENGINE_AUTOPAIR);
    if (!response || !response.ok) return false;
    setSettings(response.settings);
    render();
    toast(tr('engine.autoPairDone'));
    return true;
  }

  async function pair() {
    const code = $('runtimePairCode').value.trim();
    if (!code) {
      toast(tr('engine.enterCode'), true);
      return;
    }
    const response = await sendRuntime(MSG.ENGINE_PAIR, { code });
    if (!response || !response.ok) {
      toast(`${tr('engine.pairFailed')}: ${(response && response.error) || 'error'}`, true);
      return;
    }
    setSettings(response.settings);
    $('runtimePairCode').value = '';
    toast(tr('engine.pairOk'));
    render();
    refreshStatus(true);
    loadModels();
  }

  /* ---------------------------- hardware ----------------------------- */

  function hardwareRows(hardware) {
    const gpus = (hardware.gpus || []).map(
      (gpu) =>
        `${gpu.name}${gpu.vramMb ? ` — ${gpu.vramMb} MB VRAM` : ''}${
          gpu.cudaVersion ? ` — CUDA ${gpu.cudaVersion}` : ''
        }`,
    );
    const avx = [hardware.cpu.avx && 'AVX', hardware.cpu.avx2 && 'AVX2'].filter(Boolean).join(', ');
    return [
      [tr('engine.cpu'), hardware.cpu.model || '—', `${hardware.cpu.cores} ${tr('engine.cores')} / ${hardware.cpu.threads} ${tr('engine.threads')}${avx ? ` · ${avx}` : ''}`],
      [tr('engine.gpu'), gpus.length ? gpus[0] : tr('engine.noGpu'), gpus.slice(1).join(' | ')],
      [tr('engine.ram'), `${hardware.memory.totalMb} MB`, `${hardware.memory.freeMb} MB ${tr('engine.free')}`],
      [tr('engine.os'), `${hardware.os.name} ${hardware.os.release}`, hardware.os.arch],
      [tr('engine.backend'), hardware.suggestions.backend, ''],
      [
        tr('engine.disk'),
        hardware.disks.length ? `${Math.round(hardware.disks[0].freeBytes / 1024 ** 3)} GB ${tr('engine.free')}` : '—',
        hardware.suggestions.largestFreeMount || '',
      ],
    ];
  }

  async function detect() {
    $('hardwareBox').textContent = tr('engine.detecting');
    const response = await sendRuntime(MSG.ENGINE_HARDWARE);
    if (!response || !response.ok) {
      $('hardwareBox').textContent = `${tr('engine.offline')} — ${(response && response.error) || ''}`;
      return;
    }
    const table = el('table', 'hw-table');
    for (const [label, value, note] of hardwareRows(response.hardware)) {
      const row = el('tr');
      row.appendChild(el('th', '', label));
      row.appendChild(el('td', '', value || '—'));
      row.appendChild(el('td', 'muted', note || ''));
      table.appendChild(row);
    }
    $('hardwareBox').textContent = '';
    $('hardwareBox').appendChild(table);
    await recommend();
  }

  /* ------------------------- recommendation -------------------------- */

  function modelLine(item) {
    if (!item) return el('li', 'muted', tr('engine.noModelFits'));
    const model = item.model;
    const li = el('li');
    li.appendChild(el('strong', '', model.name));
    li.appendChild(
      el(
        'span',
        'muted',
        ` — ${model.downloadMb} MB · RAM ${model.ramMb} MB · ${item.place} · ${tr(`engine.latency_${item.latency}`)} · ${tr('engine.faQuality')} ${model.faQuality}/5 · ${tr(`engine.licence_${model.commercial}`)}`,
      ),
    );
    return li;
  }

  async function recommend() {
    const current = settings();
    $('planBox').textContent = tr('engine.loading');
    const response = await sendRuntime(MSG.ENGINE_RECOMMEND, {
      sourceLang: current.session.sourceLang,
      targetLang: current.session.targetLang,
    });
    if (!response || !response.ok) {
      $('planBox').textContent = `${tr('engine.offline')} — ${(response && response.error) || ''}`;
      return;
    }
    $('planBox').textContent = '';
    for (const plan of response.plans || []) {
      const card = el('div', 'plan-card');
      card.appendChild(el('h4', '', tr(`engine.profile_${plan.profile}`)));
      const list = el('ul', 'plan-list');
      for (const stage of ENGINE_STAGES) list.appendChild(modelLine(plan[stage]));
      card.appendChild(list);
      card.appendChild(
        el(
          'p',
          'muted',
          `${tr('engine.totalDownload')}: ${plan.downloadMb} MB · ${tr('engine.peakRam')}: ${plan.ramMb} MB · VRAM: ${plan.vramMb} MB`,
        ),
      );
      if (plan.warnings && plan.warnings.length) {
        card.appendChild(el('p', 'warn-text', plan.warnings.map((w) => tr(`engine.warn_${w}`)).join(' · ')));
      }
      const button = el('button', 'btn primary', tr('engine.install'));
      button.type = 'button';
      button.disabled = !plan.ready;
      button.addEventListener('click', () => installPlan(plan));
      card.appendChild(button);
      $('planBox').appendChild(card);
    }
  }

  /** Install the programs and the models that fit this machine, with no choice. */
  async function autoSetup(profile) {
    if (autoSetupStarted) return;
    autoSetupStarted = true;
    const box = $('installBox');
    const current = settings();
    box.className = 'panel-inner';
    box.textContent = tr('engine.autoSetup');
    const response = await sendRuntime(MSG.ENGINE_SETUP, {
      profile: profile || (current && current.engine.profile) || 'auto',
      sourceLang: (current && current.session.sourceLang) || 'auto',
      targetLang: (current && current.session.targetLang) || 'fa',
    });
    if (!response || !response.ok) {
      autoSetupStarted = false;
      box.className = 'panel-inner bad-text';
      box.textContent = `${tr('engine.autoSetupFailed')} — ${(response && response.error) || ''}`;
      return;
    }
    pollJob(response.job.id);
  }

  async function installPlan(plan) {
    const ids = ENGINE_STAGES.map((stage) => (plan[stage] ? plan[stage].model.id : null)).filter(Boolean);
    if (!ids.length) {
      toast(tr('engine.noModelFits'), true);
      return;
    }
    const response = await sendRuntime(MSG.ENGINE_INSTALL, { models: ids });
    if (!response || !response.ok) {
      toast(`${tr('engine.installFailed')}: ${(response && response.error) || ''}`, true);
      return;
    }
    // Store the plan so the local provider knows which stages it owns.
    await save({ engine: { profile: plan.profile } });
    pollJob(response.job.id);
  }

  function pollJob(id) {
    if (jobTimer) clearTimeout(jobTimer);
    const box = $('installBox');
    box.className = 'panel-inner';
    const tick = async () => {
      const response = await sendRuntime(MSG.ENGINE_JOB, { id });
      if (!response || !response.ok) {
        box.textContent = `${tr('engine.offline')} — ${(response && response.error) || ''}`;
        return;
      }
      const job = response.job;
      const percent = job.totalBytes ? Math.round((job.bytes / job.totalBytes) * 100) : job.total ? Math.round((job.done / job.total) * 100) : 0;
      box.textContent = `${tr('engine.installing')} ${job.current || ''} — ${job.done}/${job.total} (${percent}%)`;
      if (job.state === 'done') {
        const chosen = job.result && job.result.profile;
        box.textContent = chosen
          ? `${tr('engine.installDone')} — ${chosen}`
          : tr('engine.installDone');
        box.className = 'panel-inner ok-text';
        await save({ engine: { mode: settings().engine.mode } });
        if (chosen) await save({ engine: { profile: chosen } });
        refreshStatus(true);
        loadModels();
        return;
      }
      if (job.state === 'failed' || job.state === 'cancelled') {
        box.textContent = `${tr('engine.installFailed')}: ${job.error || job.state}`;
        box.className = 'panel-inner bad-text';
        return;
      }
      jobTimer = setTimeout(tick, 1000);
    };
    tick();
  }

  /* ------------------------------ models ----------------------------- */

  async function loadModels() {
    const box = $('modelBox');
    const response = await sendRuntime(MSG.ENGINE_MODELS);
    if (!response || !response.ok) {
      box.textContent = `${tr('engine.offline')} — ${(response && response.error) || ''}`;
      return;
    }
    box.textContent = '';
    const table = el('table', 'hw-table');
    const head = el('tr');
    for (const key of ['engine.model', 'engine.stage', 'engine.size', 'engine.quality', 'engine.state', '']) {
      head.appendChild(el('th', '', key ? tr(key) : ''));
    }
    table.appendChild(head);
    const models = (response.models || []).filter((model) => model.installable);
    for (const model of models) {
      const row = el('tr');
      row.appendChild(el('td', '', model.name));
      row.appendChild(el('td', '', tr(`engine.${model.stage}`)));
      const sizeText = model.sizeClass
        ? `${model.downloadMb} MB — ${tr(`engine.sizeClass_${model.sizeClass}`)}`
        : `${model.downloadMb} MB`;
      row.appendChild(el('td', '', sizeText));
      row.appendChild(
        el(
          'td',
          'muted',
          model.qualityClass ? `${tr(`engine.quality_${model.qualityClass}`)} · ${tr('engine.faQuality')} ${model.faQuality}/5` : '',
        ),
      );
      row.appendChild(
        el(
          'td',
          model.installed ? 'ok-text' : 'muted',
          model.installed ? tr('engine.installed') : tr('engine.notInstalled'),
        ),
      );
      const actions = el('td');
      if (model.installed) {
        const remove = el('button', 'btn small', tr('engine.remove'));
        remove.type = 'button';
        remove.addEventListener('click', async () => {
          if (!confirm(`${tr('engine.remove')} ${model.name}?`)) return;
          const answer = await sendRuntime(MSG.ENGINE_DELETE, { id: model.id });
          if (!answer || !answer.ok) {
            toast(`${tr('engine.removeFailed')}: ${(answer && answer.error) || ''}`, true);
            return;
          }
          loadModels();
          refreshStatus(true);
        });
        actions.appendChild(remove);
      } else {
        const add = el('button', 'btn small', tr('engine.download'));
        add.type = 'button';
        add.addEventListener('click', async () => {
          const answer = await sendRuntime(MSG.ENGINE_INSTALL, { models: [model.id] });
          if (!answer || !answer.ok) {
            toast(`${tr('engine.installFailed')}: ${(answer && answer.error) || ''}`, true);
            return;
          }
          pollJob(answer.job.id);
        });
        actions.appendChild(add);
      }
      row.appendChild(actions);
      table.appendChild(row);
    }
    box.appendChild(table);
  }

  /* ------------------------------ wiring ----------------------------- */

  function bind() {
    $('engineModeSeg').addEventListener('click', (event) => {
      const button = event.target.closest('button[data-value]');
      if (!button) return;
      save({ engine: { mode: button.dataset.value } }, tr('msg.saved'));
    });
    $('engineProfileSeg').addEventListener('click', (event) => {
      const button = event.target.closest('button[data-value]');
      if (!button) return;
      save({ engine: { profile: button.dataset.value } }, tr('msg.saved'));
    });
    for (const stage of ENGINE_STAGES) {
      const select = $(`stage_${stage}`);
      if (!select) continue;
      select.addEventListener('change', () => {
        save({ engine: { stages: { [stage]: select.value } } }, tr('msg.saved'));
      });
    }
    $('runtimeUrl').addEventListener('change', () => {
      const value = $('runtimeUrl').value.trim();
      if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(value)) {
        toast(tr('engine.badUrl'), true);
        render();
        return;
      }
      save({ engine: { runtimeUrl: value } }, tr('msg.saved')).then(() => refreshStatus(true));
    });
    $('pairRuntime').addEventListener('click', pair);
    $('detectHardware').addEventListener('click', detect);
    $('refreshEngine').addEventListener('click', async () => {
      render();
      await refreshStatus();
      await loadModels();
    });
  }

  async function init() {
    bind();
    render();
    let status = await refreshStatus(true);
    // A fresh install has no token: pair automatically, then read the status
    // again. The pairing code stays as a manual fallback.
    if (!status && (await tryAutoPair())) status = await refreshStatus(true);
    if (!status) return;
    await loadModels();
    // Nothing installed yet: start the automatic setup without a click.
    if (!status.ready) await autoSetup();
  }

  return { init, render, refreshStatus, loadModels, detect, recommend };
}
