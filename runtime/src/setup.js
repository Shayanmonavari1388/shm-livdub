/**
 * One-command setup for the local engine.
 *
 * `livdub-runtime setup` finds the real prebuilt programs for this operating
 * system (TinyASR or whisper.cpp, llama.cpp, piper), puts them in <models>/bin, then
 * downloads the models that fit this machine. Nothing is faked: a part that
 * cannot be downloaded stays missing and is reported.
 */
import { promises as fs } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { pipeline as streamPipeline } from 'node:stream/promises';
import { downloadFile } from './downloader.js';
import { detectEngines, findProgram, ENGINE_BINARIES } from './engines.js';
import { detectHardware } from './hardware.js';
import { recommend, installedModels, AUTO_PROFILE } from './recommend.js';
import { getModel, listModels, commercialStatus } from './registry.js';
import { probePipeline, readInstalled, writeInstalled } from './pipeline.js';
import { loadMeasured, measuredFromBench, runBenchmark } from './bench.js';

/**
 * Ready binaries, pinned to one tested release per engine.
 *
 * The old code asked the GitHub API for the newest release. That API is
 * rate-limited for anonymous callers (60 requests/hour per address), so on
 * a shared address the engine download failed with github-403 and offline
 * mode stayed not-ready. A pinned direct download needs no API at all.
 * whisper.cpp publishes ready binaries for Windows only; on Linux and macOS
 * the light TinyASR engine is installed instead (see ensureEngines).
 */
export const ENGINE_URLS = {
  stt: {
    win32:
      'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip',
  },
  translate: {
    win32:
      'https://github.com/ggml-org/llama.cpp/releases/download/b13394/llama-b13394-bin-win-cpu-x64.zip',
    linux:
      'https://github.com/ggml-org/llama.cpp/releases/download/b13394/llama-b13394-bin-ubuntu-x64.tar.gz',
    darwin:
      'https://github.com/ggml-org/llama.cpp/releases/download/b13394/llama-b13394-bin-macos-arm64.tar.gz',
  },
};

/** Kept for the catalogue check: which release each pinned URL came from. */
export const ENGINE_SOURCES = {
  stt: { repo: 'ggml-org/whisper.cpp', win32: /^whisper-bin-x64\.zip$/ },
  translate: {
    repo: 'ggml-org/llama.cpp',
    win32: /^llama-b\d+-bin-win-cpu-x64\.zip$/,
    linux: /^llama-b\d+-bin-ubuntu-x64\.tar\.gz$/,
    darwin: /^llama-b\d+-bin-macos-arm64\.tar\.gz$/,
  },
};

/** Piper publishes one archive per operating system, with a fixed tag. */
export const PIPER_URLS = {
  win32: 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip',
  linux: 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz',
  darwin: 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_macos_x64.tar.gz',
};

/** ffmpeg is needed to dub video files (sound out, dubbed sound in). */
export const FFMPEG_URLS = {
  win32: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
  linux: 'https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz',
  darwin: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-x64.gz',
};

/**
 * Make sure ffmpeg exists, downloading only ffmpeg when it does not.
 * Video dubbing calls this by itself, so the user never has to run the
 * full model setup just to dub one video. Desktop packages already
 * bundle ffmpeg in runtime/native-bin, so this is only a fallback.
 */
export async function ensureFfmpeg({
  dir,
  platform = process.platform,
  log = () => {},
  download = downloadFile,
} = {}) {
  const binDir = join(dir, 'bin');
  const before = await detectEngines({ binDirs: [binDir] });
  if (before.ffmpeg.available) return before.ffmpeg.path;
  const url = FFMPEG_URLS[platformKey(platform)];
  if (!url) throw new Error('ffmpeg-has-no-build-for-this-os');
  await fs.mkdir(binDir, { recursive: true });
  const archive = join(binDir, platformKey(platform) === 'linux' ? 'ffmpeg.tar.xz' : platformKey(platform) === 'darwin' ? 'ffmpeg.gz' : 'ffmpeg.zip');
  log('در حال نصب خودکار ffmpeg…');
  await download({ url, dest: archive, onProgress: (event) => log(`  ffmpeg ${progressText(event)}`) });
  const target = join(binDir, platformKey(platform) === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (archive.endsWith('.gz')) {
    await gunzipFile(archive, target);
  } else {
    const extractDir = join(binDir, 'ffmpeg-extract');
    await fs.rm(extractDir, { recursive: true, force: true });
    await extractArchive(archive, extractDir, platform);
    const found = await findProgram(extractDir, ENGINE_BINARIES.ffmpeg, 4);
    if (!found) throw new Error('ffmpeg-missing');
    await fs.copyFile(found, target);
    await fs.rm(extractDir, { recursive: true, force: true });
  }
  if (platformKey(platform) !== 'win32') await fs.chmod(target, 0o755);
  await fs.rm(archive, { force: true });
  return target;
}

/** LiveDub release that carries the prebuilt TinyASR command-line engine. */
export const TINYASR_RELEASE_TAG = 'v1.1.15';

/** Download URL of the TinyASR engine for one operating system and CPU. */
export function tinyAsrEngineUrl(platform = process.platform, arch = process.arch) {
  const os = platformKey(platform);
  const cpu = arch === 'arm64' ? 'arm64' : 'x64';
  const suffix = os === 'win32' ? '.exe' : '';
  return (
    'https://github.com/Shayanmonavari1388/shm-livdub/releases/download/' +
    `${TINYASR_RELEASE_TAG}/tinyasr-cli-${os}-${cpu}${suffix}`
  );
}

export function platformKey(platform = process.platform) {
  return platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'win32' : 'linux';
}

/**
 * Real size of a remote file in bytes. The catalogue size is rounded, so it
 * must not be used as the expected byte count: a rounded size made every
 * download look incomplete.
 */
export async function remoteSize(url, fetchImpl = globalThis.fetch) {
  try {
    const head = await fetchImpl(url, { method: 'HEAD', redirect: 'follow' });
    if (head && head.ok) {
      const length = Number(head.headers.get('content-length') || 0);
      if (length) return length;
    }
  } catch {
    // fall through to a range request
  }
  try {
    const response = await fetchImpl(url, { headers: { Range: 'bytes=0-0' } });
    const range = (response.headers.get('content-range') || '').trim();
    const match = /bytes\s+\d+-\d+\/(\d+)/.exec(range);
    if (match) return Number(match[1]);
    const length = Number(response.headers.get('content-length') || 0);
    return length || null;
  } catch {
    return null;
  }
}

/**
 * Newest release that has an asset for this platform.
 * @param {Array<{tag_name:string, assets:Array<{name:string, browser_download_url:string}>}>} releases
 */
export function pickReleaseAsset(releases, source, platform = process.platform) {
  const pattern = source[platformKey(platform)];
  if (!pattern) return null;
  for (const release of Array.isArray(releases) ? releases : []) {
    const asset = (release.assets || []).find((item) => pattern.test(item.name));
    if (asset) {
      return { tag: release.tag_name, name: asset.name, url: asset.browser_download_url };
    }
  }
  return null;
}

/** Programs the pipeline needs in <models>/bin, by stage. */
export const NEEDED_PROGRAMS = {
  stt: ['whisper-cli', 'whisper-cli.exe', 'main', 'main.exe', 'tinyasr-cli', 'tinyasr-cli.exe'],
  translate: ['llama-cli', 'llama-cli.exe'],
  tts: ['piper', 'piper.exe'],
};

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 300000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${file} failed: ${error.message}${stderr ? `: ${String(stderr).slice(-300)}` : ''}`));
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function extractArchive(archive, dir, platform = process.platform) {
  await fs.mkdir(dir, { recursive: true });
  if (platform === 'win32') {
    await run('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${dir}' -Force`,
    ]);
    return;
  }
  if (/\.tar\.gz$/.test(archive)) {
    await run('tar', ['-xzf', archive, '-C', dir]);
    return;
  }
  if (/\.tar\.xz$/.test(archive)) {
    await run('tar', ['-xJf', archive, '-C', dir]);
    return;
  }
  await run('unzip', ['-o', archive, '-d', dir]);
}

/** Move the single top folder of an archive up one level. */
async function liftSingleFolder(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  if (entries.length !== 1 || !entries[0].isDirectory()) return;
  const inner = join(dir, entries[0].name);
  const children = await fs.readdir(inner);
  // Check every name first: piper has a file named `piper` inside its folder,
  // and a half-finished move would separate the program from its libraries.
  for (const child of children) {
    const clash = await fs
      .lstat(join(dir, child))
      .then(() => true)
      .catch(() => false);
    if (clash) return;
  }
  for (const child of children) {
    await fs.rename(join(inner, child), join(dir, child));
  }
  await fs.rm(inner, { recursive: true, force: true });
}

/** Piper needs its espeak-ng-data folder next to the program. */
export async function piperDataPresent(programPath, binDir) {
  const candidates = [];
  if (programPath) {
    candidates.push(join(dirname(programPath), 'espeak-ng-data'));
    candidates.push(join(dirname(dirname(programPath)), 'espeak-ng-data'));
  }
  candidates.push(join(binDir, 'tts', 'espeak-ng-data'));
  candidates.push(join(binDir, 'tts', 'piper', 'espeak-ng-data'));
  for (const candidate of candidates) {
    const ok = await fs.stat(candidate).then((stat) => stat.isDirectory()).catch(() => false);
    if (ok) return true;
  }
  return false;
}

/** The warm server and the one-shot completion program ship with llama-cli. */
export async function llamaProgramsPresent(programPath, binDir) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const dirs = [programPath ? dirname(programPath) : null, join(binDir, 'translate')].filter(Boolean);
  for (const dir of dirs) {
    const server = await fs.stat(join(dir, `llama-server${suffix}`)).then(() => true).catch(() => false);
    const completion = await fs
      .stat(join(dir, `llama-completion${suffix}`))
      .then(() => true)
      .catch(() => false);
    if (server && completion) return true;
  }
  return false;
}

export async function ensureEngines({
  dir,
  platform = process.platform,
  arch = process.arch,
  sttEngine = 'whisper.cpp',
  log = () => {},
  download = downloadFile,
} = {}) {
  const binDir = join(dir, 'bin');
  const before = await detectEngines({ binDirs: [binDir] });
  const report = { downloaded: [], present: [], failed: [] };

  // whisper.cpp has no ready Linux/macOS binary, so there the light
  // TinyASR engine is the speech engine even for a quality plan.
  const effectiveSttEngine =
    sttEngine === 'tinyasr' || !ENGINE_URLS.stt[platformKey(platform)]
      ? 'tinyasr'
      : sttEngine;
  // A piper program without its espeak data, or a llama folder without the
  // server/completion programs, looks installed but fails at dub time.
  // Such a half install is downloaded again instead of trusted.
  const piperComplete = before.tts.available && (await piperDataPresent(before.tts.path, binDir));
  const llamaComplete =
    before.translate.available && (await llamaProgramsPresent(before.translate.path, binDir));
  const wants = [
    [
      'stt',
      effectiveSttEngine === 'tinyasr'
        ? before.stt.tinyasrAvailable
        : before.stt.whisperAvailable,
    ],
    ['translate', llamaComplete],
    ['tts', piperComplete],
    ['ffmpeg', before.ffmpeg.available],
  ];

  for (const [stage, available] of wants) {
    if (available) {
      report.present.push(stage);
      continue;
    }
    try {
      let url;
      let name;
      if (stage === 'stt' && effectiveSttEngine === 'tinyasr') {
        // The light speech engine ships with the LiveDub release itself, so
        // a weak machine does not download whisper.cpp at all.
        url = tinyAsrEngineUrl(platform, arch);
        const targetDir = join(binDir, 'tinyasr');
        const program = join(
          targetDir,
          platformKey(platform) === 'win32' ? 'tinyasr-cli.exe' : 'tinyasr-cli',
        );
        log(`download stt: ${url.split('/').pop()}`);
        await download({
          url,
          dest: program,
          onProgress: (event) => log(`  stt ${progressText(event)}`),
        });
        if (platformKey(platform) !== 'win32') await fs.chmod(program, 0o755);
        report.downloaded.push(stage);
        continue;
      }
      if (stage === 'tts') {
        url = PIPER_URLS[platformKey(platform)];
        if (!url) throw new Error('piper-has-no-build-for-this-os');
        name = url.split('/').pop();
      } else if (stage === 'ffmpeg') {
        await ensureFfmpeg({ dir, platform, log, download });
        report.downloaded.push(stage);
        continue;
      } else {
        url = ENGINE_URLS[stage] && ENGINE_URLS[stage][platformKey(platform)];
        if (!url) throw new Error(`no-${stage}-build-for-this-os`);
        name = url.split('/').pop();
      }
      const archive = join(binDir, name);
      log(`download ${stage}: ${name}`);
      await download({ url, dest: archive, onProgress: (event) => log(`  ${stage} ${progressText(event)}`) });
      // Each program keeps its own folder: the shared libraries and the
      // espeak data must stay next to the executable.
      const target = join(binDir, stage);
      await fs.rm(target, { recursive: true, force: true });
      await extractArchive(archive, target, platform);
      await liftSingleFolder(target);
      await fs.rm(archive, { force: true });
      report.downloaded.push(stage);
    } catch (error) {
      report.failed.push({ stage, error: error.message });
      log(`engine ${stage} failed: ${error.message}`);
    }
  }

  // whisper.cpp ships `main` on some builds and `whisper-cli` on others.
  if (platformKey(platform) === 'win32') {
    const hasCli = await fs.stat(join(binDir, 'whisper-cli.exe')).then(() => true).catch(() => false);
    const hasMain = await fs.stat(join(binDir, 'main.exe')).then(() => true).catch(() => false);
    if (!hasCli && hasMain) {
      await fs.copyFile(join(binDir, 'main.exe'), join(binDir, 'whisper-cli.exe')).catch(() => {});
    }
  }

  const after = await detectEngines({ binDirs: [binDir] });
  report.engines = after;
  report.ready = after.stt.available && after.translate.available && after.tts.available;
  return report;
}

function progressText(event) {
  if (!event) return '';
  const mb = (event.bytes || 0) / 1024 / 1024;
  const total = event.total ? `/${(event.total / 1024 / 1024).toFixed(0)}` : '';
  return `${mb.toFixed(0)}${total} MB`;
}

/**
 * Piper 1.2 rejects a voice whose phoneme map has multi-codepoint keys
 * (diphthongs such as "aɪ"). Such a voice fails at speak time, so it is
 * refused at install time with a clear reason.
 */
export function voiceIsCompatible(config) {
  const map = (config && config.phoneme_id_map) || null;
  if (!map) return true;
  return Object.keys(map).every((key) => [...key].length === 1);
}

async function gunzipFile(source, dest) {
  await fs.mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  await streamPipeline(createReadStream(source), createGunzip(), createWriteStream(part));
  await fs.rename(part, dest);
}


async function nonEmptyFile(path) {
  return fs.stat(path).then((stat) => stat.isFile() && stat.size > 0).catch(() => false);
}

/** Runtime files that prove one catalogue model is already on disk. */
export function modelRuntimePaths(dir, model) {
  const files = [
    { file: model.file, runtimeFile: model.runtimeFile },
    ...(Array.isArray(model.extraFiles) ? model.extraFiles : []),
  ];
  const paths = files.map((item) => join(dir, model.id, item.runtimeFile || item.file));
  if (model.configUrl) paths.push(`${paths[0]}.json`);
  return paths;
}

export async function modelFilesPresent(dir, model) {
  if (!model || !model.file) return false;
  for (const path of modelRuntimePaths(dir, model)) {
    if (!(await nonEmptyFile(path))) return false;
  }
  return true;
}

/**
 * Repair installed.json from the files already on disk. Older installs and
 * interrupted setups could leave complete model files without a registry
 * entry; those models must be recognised, never downloaded again.
 */
export async function repairInstalled(dir) {
  const installed = await readInstalled(dir);
  let changed = false;
  for (const model of listModels({ installable: true })) {
    if (!(await modelFilesPresent(dir, model))) continue;
    const target = modelRuntimePaths(dir, model)[0];
    if (!installed[model.id] || installed[model.id].file !== target) {
      installed[model.id] = {
        ...(installed[model.id] || {}),
        id: model.id,
        stage: model.stage,
        name: model.name,
        version: model.version,
        file: target,
        installedAt: (installed[model.id] && installed[model.id].installedAt) || new Date().toISOString(),
        commercial: commercialStatus(model),
      };
      changed = true;
    }
  }
  if (changed) await writeInstalled(dir, installed);
  return installed;
}

/** Install only the prerequisite programs; never download a model. */
export async function installPrerequisites({
  dir,
  profile = AUTO_PROFILE,
  sourceLang = 'auto',
  targetLang = 'fa',
  hardware = null,
  log = () => {},
  download = downloadFile,
} = {}) {
  await fs.mkdir(dir, { recursive: true });
  const installed = await repairInstalled(dir);
  const detected = hardware || (await detectHardware({ modelsDir: dir }));
  detected.measured = await loadMeasured(dir);
  const plan = setupPlan(detected, { profile, targetLang, sourceLang });
  const sttModel = installedModels(installed, detected, { targetLang, sourceLang, profile: plan.profile }).stt;
  const sttEngine = (sttModel && sttModel.engine) || (plan.stt && plan.stt.model.engine) || 'whisper.cpp';
  const engines = await ensureEngines({ dir, sttEngine, log, download });
  return { ok: engines.ready, prerequisitesOnly: true, engines, installed: Object.keys(installed) };
}

/**
 * Download every file one catalogue model needs and unpack gzipped runtime
 * files (Telegram TinyASR ships .tzf.gz plus a gzipped Silero VAD).
 * Returns the main runtime file path.
 */
export async function downloadModelFiles({
  dir,
  model,
  log = () => {},
  download = downloadFile,
  signal = undefined,
  onProgress = null,
  remoteSizeImpl = remoteSize,
}) {
  const modelDir = join(dir, model.id);
  const files = [
    { file: model.file, runtimeFile: model.runtimeFile, archive: model.archive, url: model.url, sha256: model.sha256 },
    ...(Array.isArray(model.extraFiles) ? model.extraFiles : []),
  ];
  let mainRuntimePath = null;
  for (const item of files) {
    const archivePath = join(modelDir, item.file);
    const runtimePath = join(modelDir, item.runtimeFile || item.file);
    if (!mainRuntimePath) mainRuntimePath = runtimePath;
    if (await nonEmptyFile(runtimePath)) {
      log(`model ${model.id}: already installed, skipped`);
      continue;
    }
    const expectedBytes = await remoteSizeImpl(item.url);
    await download({
      url: item.url,
      dest: archivePath,
      sha256: item.sha256 || null,
      expectedBytes,
      signal,
      onProgress: onProgress || ((event) => log(`  ${model.id} ${progressText(event)}`)),
    });
    if (item.archive === 'gzip' && runtimePath !== archivePath) {
      await gunzipFile(archivePath, runtimePath);
      await fs.rm(archivePath, { force: true });
    }
  }
  if (model.configUrl && !(await nonEmptyFile(`${mainRuntimePath}.json`))) {
    await download({ url: model.configUrl, dest: `${mainRuntimePath}.json`, signal });
    if (model.stage === 'tts' && (await nonEmptyFile(`${mainRuntimePath}.json`))) {
      const config = JSON.parse(await fs.readFile(`${mainRuntimePath}.json`, 'utf8'));
      if (!voiceIsCompatible(config)) {
        await fs.rm(mainRuntimePath, { force: true });
        await fs.rm(`${mainRuntimePath}.json`, { force: true });
        throw new Error('voice-not-compatible-with-piper-1.2');
      }
    }
  }
  return mainRuntimePath;
}

/** Install the models of one plan into <models>, skipping what is there. */
export async function installPlanModels({ dir, ids, log = () => {}, download = downloadFile }) {
  const installed = await repairInstalled(dir);
  const results = { installed: [], skipped: [], failed: [] };

  for (const id of ids) {
    const model = getModel(id);
    if (!model) {
      results.failed.push({ id, error: 'unknown-model' });
      continue;
    }
    if (installed[id]) {
      results.skipped.push(id);
      continue;
    }
    try {
      log(`model ${id} (${model.downloadMb} MB)`);
      const target = await downloadModelFiles({ dir, model, log, download });
      installed[id] = {
        id,
        stage: model.stage,
        name: model.name,
        version: model.version,
        file: target,
        installedAt: new Date().toISOString(),
        commercial: commercialStatus(model),
      };
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(join(dir, 'installed.json'), JSON.stringify(installed, null, 2), 'utf8');
      results.installed.push(id);
    } catch (error) {
      results.failed.push({ id, error: error.message });
      log(`model ${id} failed: ${error.message}`);
    }
  }
  return { results, installed };
}

/**
 * The plan setup will install. It is pure, so it can be tested without a
 * download and the CLI can print it before any file moves.
 */
export function setupPlan(hardware, options = {}) {
  return recommend(hardware, {
    profile: options.profile || AUTO_PROFILE,
    targetLang: options.targetLang || 'fa',
    sourceLang: options.sourceLang || 'auto',
  });
}

/**
 * Run the whole setup: programs, then the models that fit this machine.
 * The profile defaults to `auto`, so no choice is needed from the user.
 */
export async function runSetup({
  dir,
  profile = AUTO_PROFILE,
  targetLang = 'fa',
  sourceLang = 'auto',
  withEngines = true,
  withBench = true,
  prerequisitesOnly = false,
  hardware = null,
  log = () => {},
  download = downloadFile,
} = {}) {
  const output = { ok: false, dir, requestedProfile: profile };
  await fs.mkdir(dir, { recursive: true });

  if (prerequisitesOnly) {
    const result = await installPrerequisites({ dir, profile, targetLang, sourceLang, hardware, log, download });
    return { ...result, dir, requestedProfile: profile, plan: { profile, models: [] }, models: { installed: [], skipped: result.installed, failed: [] } };
  }
  const alreadyInstalled = await repairInstalled(dir);
  const detected = hardware || (await detectHardware({ modelsDir: dir }));
  // A benchmark from an earlier setup is real data about this machine.
  detected.measured = await loadMeasured(dir);
  const plan = setupPlan(detected, { profile, targetLang, sourceLang });
  // A complete installed set is reused as-is. Pressing setup again must
  // never pick (and download) a different model just because hardware,
  // free RAM or a benchmark changed since the first install. Installing a
  // different model stays an explicit catalogue action.
  const existing = installedModels(alreadyInstalled, detected, { targetLang, sourceLang, profile: plan.profile });
  const reusedInstalled = Boolean(existing.stt && existing.translate && existing.tts);
  if (reusedInstalled) {
    for (const stage of ['stt', 'translate', 'tts']) {
      plan[stage] = { model: existing[stage], latency: plan[stage] ? plan[stage].latency : 'fast', place: plan[stage] ? plan[stage].place : 'cpu' };
    }
    plan.downloadMb = 0;
    plan.ready = true;
  }
  // Remember the chosen size profile, so an installed light TinyASR model is
  // really used instead of a larger Whisper model left from an earlier setup.
  await fs.writeFile(
    join(dir, 'profile.json'),
    JSON.stringify(
      { profile: plan.profile, requestedProfile: profile, sourceLang, targetLang },
      null,
      2,
    ),
    'utf8',
  );
  if (withEngines) {
    output.engines = await ensureEngines({
      dir,
      sttEngine: plan.stt && plan.stt.model.engine ? plan.stt.model.engine : 'whisper.cpp',
      log,
      download,
    });
  }
  output.plan = {
    profile: plan.profile,
    requestedProfile: plan.requestedProfile || profile,
    autoReason: plan.autoReason || null,
    ready: plan.ready,
    downloadMb: reusedInstalled ? 0 : plan.downloadMb,
    reusedInstalled,
    warnings: plan.warnings,
    models: ['stt', 'translate', 'tts']
      .map((stage) => plan[stage] && { stage, id: plan[stage].model.id, name: plan[stage].model.name })
      .filter(Boolean),
  };

  const ids = output.plan.models.map((item) => item.id);
  if (ids.length) {
    const settled = await installPlanModels({ dir, ids, log, download });
    output.models = settled.results;
  } else {
    output.models = { installed: [], skipped: [], failed: [] };
  }

  const engines = await detectEngines({ binDirs: [join(dir, 'bin')] });
  const installed = await readInstalled(dir);
  const models = installedModels(installed, detected, { targetLang, sourceLang, profile: plan.profile });
  const probe = await probePipeline({ engines, models, modelsDir: dir });
  output.probe = probe;
  output.ready = engines.stt.available && engines.translate.available && engines.tts.available && probe.ready;
  output.ok = output.ready;

  /* Measure the installed models, so the next automatic plan uses real speed. */
  if (withBench && probe.ready && !reusedInstalled) {
    try {
      log('benchmark: measuring the installed models');
      output.benchmark = await runBenchmark({
        dir,
        engines,
        models,
        threads: Math.max(2, (detected.cpu && detected.cpu.cores) || 4),
        log,
      });
      const measured = measuredFromBench(output.benchmark);
      const afterPlan = setupPlan({ ...detected, measured }, { profile, targetLang, sourceLang });
      output.plan.afterBenchmark = { profile: afterPlan.profile, autoReason: afterPlan.autoReason };
      if (afterPlan.profile !== plan.profile) {
        log(
          `benchmark: ${plan.profile} is slower than real time here; ${afterPlan.profile} fits this machine`,
        );
      }
    } catch (error) {
      output.benchmark = { error: error.message };
      log(`benchmark failed: ${error.message}`);
    }
  }
  return output;
}

export function archiveName(url) {
  return String(url).split('/').pop() || 'download';
}

export { extname };
