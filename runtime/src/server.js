/**
 * Local runtime HTTP server.
 *
 * Only 127.0.0.1, only this port. Every data endpoint needs the pairing token.
 * The token is created on first start and stored with mode 0600.
 */
import http from 'node:http';
import { promises as fs, createReadStream, createWriteStream } from 'node:fs';
import { pipeline as streamPipeline } from 'node:stream/promises';
import { join, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir, networkInterfaces } from 'node:os';
import { openFolder } from './window.js';
import { detectHardware } from './hardware.js';
import { sendWebhook } from './webhooks.js';
import { detectEngines } from './engines.js';
import {
  getModel,
  listModels,
  catalogue,
  sizeClass,
  qualityClass,
  commercialStatus,
  validateRegistry,
} from './registry.js';
import { recommend, recommendAll, installedModels, AUTO_PROFILE } from './recommend.js';
import { downloadFile, createJob } from './downloader.js';
import { runSetup, downloadModelFiles, ensureEngines, ensureFfmpeg, repairInstalled, modelFilesPresent } from './setup.js';
import { WarmPool } from './warm.js';
import { dubVideo, safeBaseName } from './video.js';
import {
  readOnlineConfig,
  writeOnlineConfig,
  onlineSummary,
  testOnlineConnection,
  missingOnlineParts,
  normalizeBaseUrl,
  OnlinePipeline,
} from './online.js';
import { runBenchmark, loadMeasured } from './bench.js';
import {
  LocalPipeline,
  normalizePersian,
  probePipeline,
  modelPath,
  readInstalled,
  writeInstalled,
} from './pipeline.js';

export const DEFAULT_PORT = 8747;
export const RUNTIME_VERSION = '1.4.8';

export function homeDir() {
  return process.env.LIVDUB_HOME || join(homedir(), '.shm-livdub');
}

export function modelsDir() {
  return process.env.LIVDUB_MODELS || join(homeDir(), 'models');
}

async function loadToken() {
  const file = join(homeDir(), 'token');
  try {
    const token = (await fs.readFile(file, 'utf8')).trim();
    if (token.length >= 32) return token;
  } catch {
    // create below
  }
  const token = randomBytes(24).toString('hex');
  await fs.mkdir(homeDir(), { recursive: true });
  await fs.writeFile(file, token, { mode: 0o600 });
  return token;
}

export function newPairingCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  res.end(data);
}

async function readBody(req, limit = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('body-too-large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const body = await readBody(req, 256 * 1024);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new Error('bad-json');
  }
}

function sameToken(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function allowOrigin(origin) {
  if (!origin) return null;
  if (/^chrome-extension:\/\//.test(origin)) return origin;
  // The Android app serves its page from this fixed local origin.
  if (origin === 'https://livdub.local') return origin;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return origin;
  return null;
}

/** True when the request came from this computer itself. */
function isLoopbackRequest(req) {
  const remote = String((req.socket && req.socket.remoteAddress) || '');
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}

/** LAN IPv4 addresses of this computer, for a phone on the same network. */
export function lanAddresses(port) {
  const out = [];
  const interfaces = networkInterfaces();
  for (const list of Object.values(interfaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) out.push(`http://${item.address}:${port}`);
    }
  }
  return out;
}

/* --------------------------- control panel -------------------------- */

// The panel is plain HTML, CSS and JS. It needs no build step and no network.
const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));
const UI_FILES = {
  '/': 'index.html',
  '/ui': 'index.html',
  '/ui/style.css': 'style.css',
  '/ui/app.js': 'app.js',
};
const UI_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

async function sendUiFile(res, name) {
  const body = await fs.readFile(join(UI_DIR, name));
  res.writeHead(200, {
    'content-type': UI_TYPES[extname(name)] || 'application/octet-stream',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

/* --------------------------- install job --------------------------- */

async function installModels({ ids, dir, onProgress, signal }) {
  const installed = await repairInstalled(dir);
  let index = 0;
  for (const id of ids) {
    const model = getModel(id);
    if (!model) throw new Error(`unknown-model:${id}`);
    if (!model.installable) throw new Error(`not-installable:${id}`);
    index += 1;
    onProgress({ current: id, done: index - 1 });
    if (installed[id] && (await modelFilesPresent(dir, model))) {
      onProgress({ current: `${id} already installed, skipped`, done: index });
      continue;
    }

    if (model.engine === 'tinyasr') {
      // Installing the light model from the catalogue also installs its
      // small local engine; whisper.cpp is not downloaded for it.
      await ensureEngines({
        dir,
        sttEngine: 'tinyasr',
        download: (options) => downloadFile({ ...options, signal }),
      });
    }
    const target = await downloadModelFiles({
      dir,
      model,
      signal,
      download: (options) => downloadFile({ ...options, signal }),
      onProgress: (event) =>
        onProgress({ current: id, bytes: event.bytes, totalBytes: event.total, done: index - 1 }),
    });

    const entry = {
      id,
      stage: model.stage,
      name: model.name,
      version: model.version,
      file: target,
      installedAt: new Date().toISOString(),
      commercial: commercialStatus(model),
    };

    if (model.voiceIndexUrl) {
      // The Piper index carries the licence of each voice. Record it.
      try {
        const response = await fetch(model.voiceIndexUrl, { signal });
        const index2 = await response.json();
        const key = Object.keys(index2).find((voicePath) => voicePath.endsWith(model.file));
        const licence = key && index2[key] ? index2[key].license : null;
        if (licence) entry.voiceLicense = licence;
      } catch {
        entry.voiceLicense = 'unread';
      }
    }

    installed[id] = entry;
    await writeInstalled(dir, installed);
    onProgress({ current: id, done: index });
  }
  return installed;
}

/* ----------------------------- server ------------------------------ */

export async function createRuntimeServer({
  port = DEFAULT_PORT,
  dir = modelsDir(),
  onShutdown = null,
  outputDir = join(homeDir(), 'output'),
  host = '127.0.0.1',
} = {}) {
  const token = await loadToken();
  let pairing = { code: newPairingCode(), createdAt: Date.now() };
  // A LAN address must not allow unlimited guesses of the 6 digit code.
  let pairFailures = [];
  const tooManyPairFailures = () => {
    const now = Date.now();
    pairFailures = pairFailures.filter((at) => now - at < 60000);
    return pairFailures.length >= 20;
  };
  const jobs = new Map();
  const startedAt = Date.now();
  let busy = false;

  /** Keep only the newest finished jobs so old results do not pile up in memory. */
  function pruneJobs(keep = 20) {
    if (jobs.size <= keep) return;
    for (const [id, item] of jobs) {
      if (jobs.size <= keep) break;
      if (['done', 'failed', 'cancelled'].includes(item.state)) jobs.delete(id);
    }
  }

  const OUTPUT_VIDEO = /\.mp4$/i;
  const OUTPUT_ANY = /\.(mp4|srt)$/i;

  /** A plain file name inside the output folder, or null when it is unsafe. */
  function outputFileName(raw, pattern = OUTPUT_VIDEO) {
    const name = String(raw || '');
    if (!/^[^/\\]+$/.test(name) || name.includes('..') || !pattern.test(name)) return null;
    return name;
  }

  async function statFile(full) {
    const info = await fs.stat(full).catch(() => null);
    return info && info.isFile() ? info : null;
  }

  const hardwareCache = { value: null, at: 0 };
  async function hardware() {
    if (hardwareCache.value && Date.now() - hardwareCache.at < 60000) return hardwareCache.value;
    const detected = await detectHardware({ modelsDir: dir });
    // A real benchmark of the installed models beats any size estimate.
    detected.measured = await loadMeasured(dir);
    hardwareCache.value = detected;
    hardwareCache.at = Date.now();
    return detected;
  }

  // The server builds of whisper and llama keep the models loaded, so a
  // segment does not pay the model load again.
  const warmPool = new WarmPool({
    modelsDir: dir,
    threads: Math.max(2, Math.min(8, (await hardware()).cpu.cores || 4)),
  });
  const pipelines = new Map();

  async function warmFor(state, stages = ['stt', 'translate']) {
    try {
      return await warmPool.warm(state.models, { stages });
    } catch {
      return { translator: null, transcriber: null, reason: null };
    }
  }

  /** One pipeline per language pair, so the translator keeps its context. */
  function pipelineFor(state, { source = 'auto', target = 'fa', warm = null, threads = null } = {}) {
    const key = `${source}|${target}`;
    let pipeline = pipelines.get(key);
    if (!pipeline) {
      pipeline = new LocalPipeline({ engines: state.engines, models: state.models, modelsDir: dir, sourceLang: source, targetLang: target });
      pipelines.set(key, pipeline);
    }
    pipeline.engines = state.engines;
    pipeline.models = state.models;
    pipeline.warm = warm;
    pipeline.warmReason = (warm && warm.reason) || null;
    if (threads) pipeline.threads = threads;
    return pipeline;
  }

  async function installedMap() {
    return repairInstalled(dir);
  }

  async function savedProfile() {
    try {
      const data = JSON.parse(await fs.readFile(join(dir, 'profile.json'), 'utf8'));
      return ['performance', 'balanced', 'quality'].includes(data.profile) ? data.profile : null;
    } catch {
      return null;
    }
  }

  async function localModels(sourceLang = 'auto', targetLang = 'fa') {
    const installed = await installedMap();
    const hw = await hardware();
    return installedModels(installed, hw, {
      targetLang,
      sourceLang,
      profile: await savedProfile(),
    });
  }

  // Finding the engines starts six short processes, which is real work on a
  // slow CPU. A short cache keeps a live segment from paying it every time.
  // The cache is per language pair: TinyASR en-fa is right for English or
  // Persian speech, while another source language needs an installed Whisper.
  let readinessCache = { value: null, at: 0, key: '' };
  async function readiness({ fresh = false, source = 'auto', target = 'fa' } = {}) {
    const key = `${source}|${target}`;
    if (!fresh && readinessCache.value && readinessCache.key === key && Date.now() - readinessCache.at < 15000) {
      return readinessCache.value;
    }
    const engines = await detectEngines({ binDirs: [join(dir, 'bin')] });
    const models = await localModels(source, target);
    const probe = await probePipeline({ engines, models, modelsDir: dir });
    readinessCache = { value: { engines, models, probe }, at: Date.now(), key };
    return readinessCache.value;
  }

  function authorised(req) {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    const direct = req.headers['x-livdub-token'] || '';
    return sameToken(bearer || direct, token);
  }

  const server = http.createServer(async (req, res) => {
    const origin = allowOrigin(req.headers.origin);
    res.setHeader('Access-Control-Allow-Origin', origin || 'null');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-livdub-token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(origin ? 204 : 403);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      // The panel itself is public: it shows only what it asks for with a token.
      if (req.method === 'GET' && UI_FILES[path]) {
        await sendUiFile(res, UI_FILES[path]);
        return;
      }

      if (path === '/favicon.ico' || path === '/favicon.png') {
        try {
          const body = await fs.readFile(join(UI_DIR, 'favicon.png'));
          res.writeHead(200, { 'content-type': 'image/png', 'content-length': body.length, 'cache-control': 'no-store' });
          res.end(body);
        } catch (e) {
          res.writeHead(204);
          res.end();
        }
        return;
      }

      if (path === '/v1/health') {
        json(res, 200, {
          ok: true,
          version: RUNTIME_VERSION,
          name: 'Sh.M LiveDub Local Runtime',
          uptimeMs: Date.now() - startedAt,
        });
        return;
      }

      /*
       * Automatic pairing. Only a Chrome extension page or a page on this
       * machine may use it, so the user never types a code. Set
       * LIVDUB_REQUIRE_CODE=1 to disable it and keep the code only.
       */
      if (path === '/v1/pair/auto' && req.method === 'POST') {
        const origin = String(req.headers.origin || '');
        const allowed =
          /^chrome-extension:\/\//.test(origin) ||
          /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
        // Over the LAN the pairing code is always required, even for a browser.
        if (process.env.LIVDUB_REQUIRE_CODE === '1' || !allowed || !isLoopbackRequest(req)) {
          json(res, 403, { ok: false, error: 'pairing-code-required' });
          return;
        }
        json(res, 200, { ok: true, token, port, automatic: true });
        return;
      }

      if (path === '/v1/pair' && req.method === 'POST') {
        const body = await readJson(req);
        if (tooManyPairFailures()) {
          json(res, 429, { ok: false, error: 'too-many-attempts' });
          return;
        }
        const fresh = Date.now() - pairing.createdAt < 10 * 60 * 1000;
        if (!fresh || String(body.code || '') !== pairing.code) {
          pairFailures.push(Date.now());
          json(res, 401, { ok: false, error: 'bad-pairing-code' });
          return;
        }
        pairing = { code: newPairingCode(), createdAt: Date.now() };
        pairFailures = [];
        json(res, 200, { ok: true, token, port });
        return;
      }

      if (!authorised(req)) {
        json(res, 401, { ok: false, error: 'unauthorised' });
        return;
      }

      if (path === '/v1/hardware') {
        json(res, 200, { ok: true, hardware: await hardware(), modelsDir: dir });
        return;
      }

      /* The panel button that closes the engine. Token is required. */
      if (path === '/v1/shutdown' && req.method === 'POST') {
        if (busy) { json(res, 429, { ok: false, error: 'busy' }); return; }
        json(res, 200, { ok: true, stopping: true });
        if (typeof onShutdown === 'function') {
          // Let the reply leave first, then stop.
          setTimeout(() => {
            try {
              onShutdown();
            } catch {
              // the process is closing anyway
            }
          }, 50);
        }
        return;
      }

      if (path === '/v1/status') {
        const state = await readiness();
        const bound = server.address();
        const boundPort = bound && typeof bound === 'object' ? bound.port : port;
        const lan = host !== '127.0.0.1' && host !== 'localhost' && host !== '::1';
        json(res, 200, {
          ok: true,
          version: RUNTIME_VERSION,
          modelsDir: dir,
          lan,
          addresses: lan ? lanAddresses(boundPort) : [],
          engines: state.engines,
          installed: await installedMap(),
          ready: state.probe.ready,
          missing: state.probe.missing,
          measured: await loadMeasured(dir),
          warm: { translator: warmPool.translator ? warmPool.translator.model : null, transcriber: warmPool.transcriber ? warmPool.transcriber.model : null },
          pairingCode: pairing.code,
        });
        return;
      }

      /* Used by the control panel button that shows the models folder. */
      if (path === '/v1/open-folder' && req.method === 'POST') {
        await fs.mkdir(dir, { recursive: true });
        const opened = openFolder(dir);
        json(res, 200, { ok: true, dir, via: opened.via || null });
        return;
      }

      /* ------------------------- video dubbing ------------------------- */

      if (path === '/v1/video/info') {
        const state = await readiness();
        const online = await readOnlineConfig(homeDir());
        await fs.mkdir(outputDir, { recursive: true }).catch(() => {});
        json(res, 200, {
          ok: true,
          ffmpeg: state.engines.ffmpeg.available,
          offline: { ready: state.probe.ready, missing: state.probe.missing },
          online: onlineSummary(online),
          outputDir,
        });
        return;
      }

      if (path === '/v1/video/online' && req.method === 'POST') {
        const body = await readJson(req);
        try {
          const saved = await writeOnlineConfig(homeDir(), body);
          json(res, 200, { ok: true, online: onlineSummary(saved) });
        } catch (error) {
          json(res, 400, { ok: false, error: error.message });
        }
        return;
      }

      if (path === '/v1/video/online/test' && req.method === 'POST') {
        const body = await readJson(req);
        try {
          const saved = await readOnlineConfig(homeDir());
          const config = { ...saved };
          if (body.provider !== undefined) config.provider = String(body.provider || '').trim();
          if (body.baseUrl !== undefined) config.baseUrl = String(body.baseUrl || '').trim() ? normalizeBaseUrl(body.baseUrl) : '';
          if (typeof body.apiKey === 'string' && body.apiKey.trim()) config.apiKey = body.apiKey.trim();
          const result = await testOnlineConnection(config);
          json(res, 200, { ok: true, ...result });
        } catch (error) {
          json(res, 400, { ok: false, error: error.message, code: error.code || 'online-test-failed' });
        }
        return;
      }

      /*
       * Dub one uploaded video and save the dubbed copy in the output folder.
       * Body: the video bytes. Query: name, mode=offline|online, target, source.
       */
      if (path === '/v1/video/dub' && req.method === 'POST') {
        if (busy) { json(res, 429, { ok: false, error: 'busy' }); return; }
        const mode = url.searchParams.get('mode') === 'online' ? 'online' : 'offline';
        const target = url.searchParams.get('target') || 'fa';
        const source = url.searchParams.get('source') || 'auto';
        const name = basename(url.searchParams.get('name') || 'video.mp4').slice(0, 160) || 'video.mp4';
        const ext = /^\.[a-z0-9]{1,8}$/i.test(extname(name)) ? extname(name).toLowerCase() : '.mp4';
        const state = await readiness({ source, target });
        // ffmpeg ships with the desktop packages; if an older install
        // has none, the job below downloads only ffmpeg by itself.
        let online = null;
        if (mode === 'online') {
          online = await readOnlineConfig(homeDir());
          const missing = missingOnlineParts(online);
          if (missing.length) {
            json(res, 400, { ok: false, error: 'online-config-missing', missing });
            return;
          }
        } else if (!state.probe.ready) {
          json(res, 503, { ok: false, error: 'not-ready', missing: state.probe.missing });
          return;
        }

        busy = true;
        const uploadDir = join(homeDir(), 'uploads');
        const inputPath = join(uploadDir, `${Date.now()}-${safeBaseName(name)}${ext}`);
        try {
          await fs.mkdir(uploadDir, { recursive: true });
          await streamPipeline(req, createWriteStream(inputPath));
          const info = await fs.stat(inputPath);
          if (!info.size) throw new Error('empty-upload');
        } catch (error) {
          busy = false;
          await fs.rm(inputPath, { force: true }).catch(() => {});
          json(res, 400, { ok: false, error: error.message || 'upload-failed' });
          return;
        }

        const job = createJob(`video-${Date.now()}`, 0);
        const controller = new AbortController();
        job.cancel = () => controller.abort();
        job.waitForCancel = true;
        job.current = 'در حال شروع';
        jobs.set(job.id, job);
        pruneJobs();

        const work = async () => {
          try {
            const hw = await hardware();
            const ffmpegPath = state.engines.ffmpeg.available
              ? state.engines.ffmpeg.path
              : await ensureFfmpeg({
                  dir,
                  log: (line) => { job.current = String(line).slice(0, 200); },
                });
            let dubPipeline;
            if (mode === 'online') {
              dubPipeline = new OnlinePipeline(online, { sourceLang: source, targetLang: target, ffmpegPath });
            } else {
              const warm = await warmFor(state);
              dubPipeline = pipelineFor(state, {
                source,
                target,
                warm,
                threads: Math.max(2, hw.cpu.cores || 4),
              });
            }
            const result = await dubVideo({
              inputPath,
              name,
              outputDir,
              ffmpegPath,
              pipeline: dubPipeline,
              mode,
              log: (line) => {
                job.current = String(line).slice(0, 200);
              },
              onProgress: (event) => {
                if (event.total !== undefined) job.total = event.total;
                if (event.done !== undefined) job.done = event.done;
                if (event.current) job.current = event.current;
              },
              signal: controller.signal,
            });
            job.result = {
              outputName: result.outputName,
              srtName: result.srtName,
              bytes: result.bytes,
              segments: result.segments,
              failed: result.failed,
              lines: result.lines,
              mode: result.mode,
              sourceName: name,
            };
            job.state = 'done';
            job.finishedAt = Date.now();
            void sendWebhook('video.dubbed', job.result);
          } catch (error) {
            job.state = controller.signal.aborted || error.code === 'cancelled' ? 'cancelled' : 'failed';
            job.error = error.message;
            job.finishedAt = Date.now();
            if (job.state === 'failed') {
              void sendWebhook('video.failed', { sourceName: name, mode, error: job.error });
            }
          } finally {
            busy = false;
            await fs.rm(inputPath, { force: true }).catch(() => {});
          }
        };
        work();
        json(res, 202, { ok: true, job: { id: job.id, total: job.total } });
        return;
      }

      if (path === '/v1/video/outputs') {
        await fs.mkdir(outputDir, { recursive: true }).catch(() => {});
        const entries = await fs.readdir(outputDir).catch(() => []);
        const outputs = [];
        for (const entry of entries) {
          if (!OUTPUT_VIDEO.test(entry)) continue;
          const info = await statFile(join(outputDir, entry));
          if (!info) continue;
          const srt = entry.replace(OUTPUT_VIDEO, '.srt');
          const hasSrt = Boolean(await statFile(join(outputDir, srt)));
          outputs.push({ name: entry, bytes: info.size, mtimeMs: info.mtimeMs, srt: hasSrt ? srt : null });
        }
        outputs.sort((a, b) => b.mtimeMs - a.mtimeMs);
        json(res, 200, { ok: true, dir: outputDir, outputs });
        return;
      }

      if (path === '/v1/video/output' && req.method === 'GET') {
        const name = outputFileName(url.searchParams.get('name'), OUTPUT_ANY);
        if (!name) {
          json(res, 400, { ok: false, error: 'bad-name' });
          return;
        }
        const full = join(outputDir, name);
        const info = await statFile(full);
        if (!info) {
          json(res, 404, { ok: false, error: 'not-found' });
          return;
        }
        res.writeHead(200, {
          'content-type': OUTPUT_VIDEO.test(name) ? 'video/mp4' : 'text/plain; charset=utf-8',
          'content-length': info.size,
          'cache-control': 'no-store',
          'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
        });
        try {
          await streamPipeline(createReadStream(full), res);
        } catch {
          // The browser stopped the download or the disk failed; headers are gone.
          res.destroy();
        }
        return;
      }

      if (path === '/v1/video/output' && req.method === 'DELETE') {
        const name = outputFileName(url.searchParams.get('name'));
        if (!name) {
          json(res, 400, { ok: false, error: 'bad-name' });
          return;
        }
        await fs.rm(join(outputDir, name), { force: true });
        await fs.rm(join(outputDir, name.replace(OUTPUT_VIDEO, '.srt')), { force: true });
        json(res, 200, { ok: true });
        return;
      }

      if (path === '/v1/video/open-folder' && req.method === 'POST') {
        await fs.mkdir(outputDir, { recursive: true });
        const opened = openFolder(outputDir);
        json(res, 200, { ok: true, dir: outputDir, via: opened.via || null });
        return;
      }

      if (path === '/v1/models') {
        const installed = await installedMap();
        json(res, 200, {
          ok: true,
          modelsDir: dir,
          models: listModels().map((model) => ({
            ...model,
            sizeClass: sizeClass(model),
            qualityClass: qualityClass(model),
            commercialStatus: commercialStatus(model),
            installed: Boolean(installed[model.id]),
            installedInfo: installed[model.id] || null,
          })),
          registryProblems: validateRegistry(),
        });
        return;
      }

      if (path === '/v1/catalogue') {
        json(res, 200, { ok: true, stages: catalogue(), stagesOrder: ['stt', 'translate', 'tts', 'vad'] });
        return;
      }

      /* One call that installs the programs and the models that fit here. */
      if (path === '/v1/setup' && req.method === 'POST') {
        const body = await readJson(req);
        const profile = ['auto', 'quality', 'balanced', 'performance'].includes(body.profile)
          ? body.profile
          : AUTO_PROFILE;
        if (busy) { json(res, 429, { ok: false, error: 'busy' }); return; }
        const job = createJob(`setup-${Date.now()}`, 0);
        const controller = new AbortController();
        job.cancel = () => controller.abort();
        job.current = 'hardware';
        jobs.set(job.id, job);
        pruneJobs();
        runSetup({
          dir,
          profile,
          targetLang: body.targetLang || 'fa',
          sourceLang: body.sourceLang || 'auto',
          prerequisitesOnly: Boolean(body.prerequisitesOnly),
          log: (line) => {
            job.current = String(line).slice(0, 200);
          },
          download: (options) => downloadFile({ ...options, signal: controller.signal }),
        })
          .then((result) => {
            job.state = 'done';
            job.finishedAt = Date.now();
            readinessCache = { value: null, at: 0 };
            job.result = {
              profile: result.plan.profile,
              requestedProfile: result.requestedProfile,
              autoReason: result.plan.autoReason,
              afterBenchmark: result.plan.afterBenchmark || null,
              benchmark: result.benchmark || null,
              ready: result.ready,
              models: result.plan.models,
              prerequisitesOnly: Boolean(result.prerequisitesOnly),
              reusedInstalled: Boolean(result.plan.reusedInstalled),
              skipped: result.models ? result.models.skipped : [],
              failed: result.models ? result.models.failed : [],
            };
            void sendWebhook('setup.completed', job.result);
          })
          .catch((error) => {
            job.state = 'failed';
            job.error = error.message;
            job.finishedAt = Date.now();
            void sendWebhook('setup.failed', { profile, error: job.error });
          });
        json(res, 202, { ok: true, job: { id: job.id, total: job.total, profile } });
        return;
      }

      if (path === '/v1/recommend') {
        const hw = await hardware();
        const options = {
          sourceLang: url.searchParams.get('source') || 'auto',
          targetLang: url.searchParams.get('target') || 'fa',
        };
        const profile = url.searchParams.get('profile');
        const installed = await installedMap();
        const plans = (profile ? [recommend(hw, { ...options, profile })] : recommendAll(hw, options)).map((plan) => {
          const rows = ['stt', 'translate', 'tts'].map((stage) => plan[stage]).filter(Boolean);
          const remaining = rows.filter((item) => !installed[item.model.id]);
          return {
            ...plan,
            installedIds: rows.filter((item) => installed[item.model.id]).map((item) => item.model.id),
            remainingDownloadMb: remaining.reduce((sum, item) => sum + item.model.downloadMb, 0),
          };
        });
        json(res, 200, { ok: true, hardware: hw, plans });
        return;
      }

      if (path === '/v1/install' && req.method === 'POST') {
        const body = await readJson(req);
        const ids = Array.isArray(body.models) ? body.models.filter(Boolean) : [];
        if (!ids.length) {
          json(res, 400, { ok: false, error: 'no-models' });
          return;
        }
        const job = createJob(`inst-${Date.now()}`, ids.length);
        const controller = new AbortController();
        job.cancel = () => controller.abort();
        jobs.set(job.id, job);
        pruneJobs();
        installModels({
          ids,
          dir,
          signal: controller.signal,
          onProgress: (event) => {
            job.current = event.current || job.current;
            job.bytes = event.bytes || job.bytes;
            job.totalBytes = event.totalBytes || job.totalBytes;
            job.done = event.done ?? job.done;
          },
        })
          .then(() => {
            job.state = 'done';
            job.finishedAt = Date.now();
            readinessCache = { value: null, at: 0 };
          })
          .catch((error) => {
            job.state = 'failed';
            job.error = error.message;
            job.finishedAt = Date.now();
          });
        json(res, 202, { ok: true, job: { id: job.id, total: job.total } });
        return;
      }

      if (path.startsWith('/v1/jobs/')) {
        const id = path.slice('/v1/jobs/'.length);
        const job = jobs.get(id);
        if (!job) {
          json(res, 404, { ok: false, error: 'job-not-found' });
          return;
        }
        if (req.method === 'DELETE') {
          if (job.cancel) job.cancel();
          if (job.waitForCancel) {
            // The video worker stops at a safe point; keep the job running
            // until then so the panel does not start a second job too early.
            if (job.state === 'running') {
              job.cancelling = true;
              json(res, 200, { ok: true, cancelling: true });
              return;
            }
            json(res, 200, { ok: true, cancelling: false });
            return;
          }
          job.state = 'cancelled';
          job.finishedAt = Date.now();
          json(res, 200, { ok: true });
          return;
        }
        json(res, 200, {
          ok: true,
          job: {
            id: job.id,
            state: job.state,
            cancelling: Boolean(job.cancelling),
            done: job.done,
            total: job.total,
            current: job.current,
            bytes: job.bytes,
            totalBytes: job.totalBytes,
            error: job.error,
            result: job.result || null,
          },
        });
        return;
      }

      if (path.startsWith('/v1/models/') && req.method === 'DELETE') {
        const id = path.slice('/v1/models/'.length);
        const installed = await installedMap();
        if (!installed[id]) {
          json(res, 404, { ok: false, error: 'not-installed' });
          return;
        }
        const entry = installed[id];
        await fs.rm(entry.file, { force: true }).catch(() => {});
        await fs.rm(`${entry.file}.json`, { force: true }).catch(() => {});
        delete installed[id];
        await writeInstalled(dir, installed);
        readinessCache = { value: null, at: 0 };
        json(res, 200, { ok: true });
        return;
      }

      /*
       * Measure the installed models through the warm engines. The automatic
       * profile uses the result, so quality is picked only when it keeps up.
       */
      if (path === '/v1/bench' && req.method === 'POST') {
        readinessCache = { value: null, at: 0 };
        if (busy) { json(res, 429, { ok: false, error: 'busy' }); return; }
        const state = await readiness();
        if (!state.probe.ready) {
          json(res, 503, { ok: false, error: 'not-ready', missing: state.probe.missing });
          return;
        }
        busy = true;
        try {
          await warmPool.stop();
          const hw = await hardware();
          const bench = await runBenchmark({
            dir,
            engines: state.engines,
            models: state.models,
            threads: Math.max(2, hw.cpu.cores || 4),
          });
          hardwareCache.at = 0;
          json(res, 200, { ok: true, bench });
        } catch (error) {
          json(res, 500, { ok: false, error: error.message });
        } finally {
          busy = false;
        }
        return;
      }

      /* -------- single stage endpoints, used by the hybrid mode -------- */

      if (path === '/v1/stt' && req.method === 'POST') {
        if (busy) { json(res, 429, { ok: false, error: 'busy' }); return; }
        const source = url.searchParams.get('source') || 'auto';
        const target = url.searchParams.get('target') || 'fa';
        const state = await readiness({ source, target });
        if (!state.models.stt) {
          json(res, 503, { ok: false, error: 'not-ready', missing: ['stt-model'] });
          return;
        }
        // Body is base64 PCM16 at 16 kHz.
        const raw = (await readBody(req, 12 * 1024 * 1024)).toString('utf8').trim();
        const bytes = Buffer.from(raw, 'base64');
        if (bytes.length < 3200) {
          json(res, 400, { ok: false, error: 'audio-too-short' });
          return;
        }
        const pcm = new Int16Array(bytes.length / 2);
        for (let i = 0; i < pcm.length; i += 1) pcm[i] = bytes.readInt16LE(i * 2);
        busy = true;
        try {
          const warm = await warmFor(state, ['stt']);
          const pipeline = pipelineFor(state, { source, target, warm });
          const text = await pipeline.transcribe(pcm);
          json(res, 200, {
            ok: true,
            text,
            path: pipeline.paths.stt,
            warmError: pipeline.warmError,
            warmReason: pipeline.warmReason,
          });
        } catch (error) {
          json(res, 500, { ok: false, error: error.message, code: error.code || 'stt-failed' });
        } finally {
          busy = false;
        }
        return;
      }

      if (path === '/v1/translate' && req.method === 'POST') {
        if (busy) { json(res, 429, { ok: false, error: 'busy' }); return; }
        const body = await readJson(req);
        const text = String(body.text || '').trim();
        if (!text) {
          json(res, 400, { ok: false, error: 'no-text' });
          return;
        }
        const state = await readiness({ source: body.source || 'auto', target: body.target || 'fa' });
        if (!state.models.translate) {
          json(res, 503, { ok: false, error: 'not-ready', missing: ['translate-model'] });
          return;
        }
        busy = true;
        try {
          const source = body.source || 'auto';
          const target = body.target || 'fa';
          const warm = await warmFor(state, ['translate']);
          const pipeline = pipelineFor(state, { source, target, warm });
          const translated = await pipeline.translate(text);
          json(res, 200, {
            ok: true,
            text: translated,
            path: pipeline.paths.translate,
            warmError: pipeline.warmError,
            warmReason: pipeline.warmReason,
          });
        } catch (error) {
          json(res, 500, { ok: false, error: error.message, code: error.code || 'translate-failed' });
        } finally {
          busy = false;
        }
        return;
      }

      if (path === '/v1/tts' && req.method === 'POST') {
        if (busy) { json(res, 429, { ok: false, error: 'busy' }); return; }
        const body = await readJson(req);
        const text = String(body.text || '').trim();
        if (!text) {
          json(res, 400, { ok: false, error: 'no-text' });
          return;
        }
        const state = await readiness({ source: body.source || 'auto', target: body.target || 'fa' });
        if (!state.models.tts) {
          json(res, 503, { ok: false, error: 'not-ready', missing: ['tts-model'] });
          return;
        }
        busy = true;
        try {
          const target = body.target || 'fa';
          const pipeline = pipelineFor(state, { source: body.source || 'auto', target });
          const audio = await pipeline.speak(
            target === 'fa' ? normalizePersian(text) : text,
            { targetMs: Number(body.targetMs) || 0 },
          );
          const out = Buffer.alloc(audio.pcm.length * 2);
          for (let i = 0; i < audio.pcm.length; i += 1) out.writeInt16LE(audio.pcm[i], i * 2);
          json(res, 200, {
            ok: true,
            sampleRate: audio.sampleRate,
            pcmBase64: out.toString('base64'),
          });
        } catch (error) {
          json(res, 500, { ok: false, error: error.message, code: error.code || 'tts-failed' });
        } finally {
          busy = false;
        }
        return;
      }

      if (path === '/v1/pipeline/audio' && req.method === 'POST') {
        if (busy) { json(res, 429, { ok: false, error: 'busy' }); return; }
        const source = url.searchParams.get('source') || 'auto';
        const target = url.searchParams.get('target') || 'fa';
        const state = await readiness({ source, target });
        if (!state.probe.ready) {
          json(res, 503, { ok: false, error: 'not-ready', missing: state.probe.missing });
          return;
        }
        const body = await readBody(req, 12 * 1024 * 1024);
        if (body.length < 3200) {
          json(res, 400, { ok: false, error: 'audio-too-short' });
          return;
        }
        const pcm = new Int16Array(body.length / 2);
        for (let i = 0; i < pcm.length; i += 1) pcm[i] = body.readInt16LE(i * 2);

        busy = true;
        const started = Date.now();
        try {
          const hw = await hardware();
          const warm = await warmFor(state);
          const pipeline = pipelineFor(state, {
            source,
            target,
            warm,
            threads: Math.max(2, hw.cpu.cores || 4),
          });
          const result = await pipeline.processSegment(pcm);
          const out = Buffer.alloc(result.pcm.length * 2);
          for (let i = 0; i < result.pcm.length; i += 1) out.writeInt16LE(result.pcm[i], i * 2);
          json(res, 200, {
            ok: true,
            sourceText: result.sourceText,
            targetText: result.targetText,
            sampleRate: result.sampleRate,
            pcmBase64: out.toString('base64'),
            ms: Date.now() - started,
            sourceMs: result.sourceMs,
            targetMs: result.targetMs,
            timings: result.timings,
            paths: result.paths,
            warmError: result.warmError,
            warmReason: pipeline.warmReason,
          });
        } catch (error) {
          json(res, 500, { ok: false, error: error.message, code: error.code || 'pipeline-failed' });
        } finally {
          busy = false;
        }
        return;
      }

      json(res, 404, { ok: false, error: 'not-found' });
    } catch (error) {
      json(res, 500, { ok: false, error: error.message });
    }
  });

  // Free the warm engines when the server stops, so no model stays in memory.
  server.once('close', () => {
    warmPool.stop().catch(() => {});
  });

  return {
    server,
    port,
    host,
    token,
    modelsDir: dir,
    outputDir,
    warmPool,
    pairingCode: () => pairing.code,
    // test hook: move the pairing window so a code can expire
    expirePairing() {
      pairing = { code: pairing.code, createdAt: 0 };
    },
  };
}

export async function startRuntimeServer(options = {}) {
  const runtime = await createRuntimeServer(options);
  await new Promise((resolve, reject) => {
    runtime.server.once('error', reject);
    runtime.server.listen(runtime.port, runtime.host || '127.0.0.1', resolve);
  });
  // Port 0 asks the OS for a free port (used by the tests).
  runtime.port = runtime.server.address().port;
  return runtime;
}
