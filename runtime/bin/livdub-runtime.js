#!/usr/bin/env node
/**
 * Sh.M LiveDub Local Runtime CLI.
 *
 *   livdub-runtime serve [--port 8747] [--quiet]
 *   livdub-runtime setup [--profile auto|quality|balanced|performance]
 *   livdub-runtime detect [--json]
 *   livdub-runtime recommend [--profile balanced|quality|performance] [--target fa]
 *   livdub-runtime models [--installed]
 *   livdub-runtime status
 *   livdub-runtime bench <file.wav> [--source auto] [--target fa]
 *   livdub-runtime dub <video> [--mode offline|online] [--target fa] [--source auto] [--out file.mp4]
 *   livdub-runtime install-host --extension-id <id>
 *   livdub-runtime uninstall-host
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { startRuntimeServer, lanAddresses, DEFAULT_PORT, RUNTIME_VERSION, homeDir, modelsDir } from '../src/server.js';
import { detectHardware } from '../src/hardware.js';
import { detectEngines } from '../src/engines.js';
import { catalogue, sizeClass, qualityClass, commercialStatus, getModel } from '../src/registry.js';
import { recommendAll, recommend, installedModels } from '../src/recommend.js';
import { installNativeHost, uninstallNativeHost } from '../src/install.js';
import { LocalPipeline, decodeWav, probePipeline, readInstalled } from '../src/pipeline.js';
import { runSetup } from '../src/setup.js';
import { WarmPool } from '../src/warm.js';
import { loadMeasured } from '../src/bench.js';
import { openWindow } from '../src/window.js';
import { dubVideo } from '../src/video.js';
import { readOnlineConfig, missingOnlineParts, OnlinePipeline } from '../src/online.js';

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : true;
}

function printPlans(plans) {
  for (const plan of plans) {
    const title = plan.requestedProfile === 'auto' ? `AUTO -> ${plan.profile}` : plan.profile.toUpperCase();
    console.log(`\n${title}  (ready: ${plan.ready ? 'yes' : 'no'})`);
    for (const stage of ['stt', 'translate', 'tts']) {
      const item = plan[stage];
      if (!item) {
        console.log(`  ${stage.padEnd(10)} none fits this machine`);
        continue;
      }
      console.log(
        `  ${stage.padEnd(10)} ${item.model.name} | ${item.model.downloadMb} MB | ` +
          `RAM ${item.model.ramMb} MB | ${item.place} | ${item.latency} | fa ${item.model.faQuality}/5 | ` +
          `commercial ${commercialStatus(item.model)}`,
      );
    }
    console.log(`  total download ${plan.downloadMb} MB, RAM ${plan.ramMb} MB, VRAM ${plan.vramMb} MB`);
    if (plan.autoReason) console.log(`  auto reason: ${plan.autoReason}`);
    if (plan.warnings.length) console.log(`  warnings: ${plan.warnings.join(', ')}`);
  }
}

async function healthy(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/health`);
    return response.ok;
  } catch {
    return false;
  }
}

async function main() {
  const command = process.argv[2] || 'serve';

  if (command === 'serve') {
    const port = Number(arg('port', process.env.LIVDUB_PORT || DEFAULT_PORT));
    // --lan (or LIVDUB_LAN=1) lets a phone on the same Wi-Fi reach the engine.
    // Every data request still needs the token, and LAN clients need the code.
    const lan = Boolean(arg('lan', false)) || process.env.LIVDUB_LAN === '1';
    const host = lan ? '0.0.0.0' : '127.0.0.1';
    let runtime = null;
    let closing = false;
    // A closed window must not leave a warm model holding memory.
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      if (runtime) {
        await runtime.warmPool.stop().catch(() => {});
        runtime.server.close();
      }
      process.exit(0);
    };
    try {
      runtime = await startRuntimeServer({ port, dir: modelsDir(), onShutdown: shutdown, host });
    } catch (error) {
      // A second click on the shortcut must open the panel, not fail.
      if (error && error.code === 'EADDRINUSE' && (await healthy(port))) {
        console.log(`Sh.M LiveDub Local Runtime is already running on http://127.0.0.1:${port}`);
        if (arg('open', false)) openWindow(`http://127.0.0.1:${port}/ui`);
        return;
      }
      throw error;
    }
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    const panelUrl = `http://127.0.0.1:${runtime.port}/ui`;
    console.log(`Sh.M LiveDub Local Runtime ${RUNTIME_VERSION} on http://127.0.0.1:${runtime.port}`);
    if (lan) {
      for (const address of lanAddresses(runtime.port)) {
        console.log(`On your Wi-Fi (Android app): ${address}`);
      }
    }
    console.log(`Control panel: ${panelUrl}`);
    console.log(`Models folder: ${runtime.modelsDir}`);
    if (!arg('quiet')) {
      console.log(`Pairing code: ${runtime.pairingCode()}  (enter it once in the extension or the Android app)`);
    }
    // --open shows the panel in an app-style window (no tabs, no address bar).
    if (arg('open', false)) openWindow(panelUrl);
    return;
  }

  if (command === 'setup') {
    const result = await runSetup({
      dir: modelsDir(),
      profile: arg('profile', 'auto'),
      targetLang: arg('target', 'fa'),
      sourceLang: arg('source', 'auto'),
      withEngines: !arg('no-engines', false),
      log: (line) => console.log(line),
    });
    console.log(`\nprofile: ${result.plan.profile} (requested: ${result.requestedProfile})${result.plan.autoReason ? ` — ${result.plan.autoReason}` : ''}`);
    if (result.benchmark && (result.benchmark.stt || result.benchmark.translate)) {
      for (const stage of ['stt', 'translate']) {
        const row = result.benchmark[stage];
        if (row) console.log(`  bench ${stage.padEnd(9)} ${row.model} | ${row.wallMs} ms for ${row.audioMs} ms audio | real-time factor ${row.rtf}`);
      }
      if (result.plan.afterBenchmark && result.plan.afterBenchmark.profile !== result.plan.profile) {
        console.log(`  benchmark says ${result.plan.afterBenchmark.profile} fits this machine`);
      }
    }
    for (const model of result.plan.models) {
      const entry = getModel(model.id);
      console.log(
        `  ${model.stage.padEnd(9)} ${model.name} | ${entry ? entry.downloadMb : '?'} MB | size ${entry ? sizeClass(entry) : '?'} | quality ${entry ? qualityClass(entry) : '?'}`,
      );
    }
    console.log(
      JSON.stringify(
        { ready: result.ready, dir: result.dir, engines: result.engines, plan: result.plan, models: result.models, probe: result.probe },
        null,
        2,
      ),
    );
    if (!result.ready) process.exitCode = 1;
    return;
  }

  if (command === 'detect') {
    const hardware = await detectHardware({ modelsDir: modelsDir() });
    if (arg('json')) {
      console.log(JSON.stringify(hardware, null, 2));
      return;
    }
    const gpus = hardware.gpus.map((gpu) => `${gpu.name} (${gpu.vramMb || '?'} MB VRAM)`);
    console.log(`CPU: ${hardware.cpu.model} / ${hardware.cpu.cores} cores / ${hardware.cpu.threads} threads`);
    console.log(`Instruction flags: ${hardware.cpu.flags.length ? hardware.cpu.flags.filter((f) => /^avx/.test(f)).join(', ') || 'none' : 'not reported by this OS'}`);
    console.log(`GPU: ${gpus.length ? gpus.join(' | ') : 'none detected'}`);
    console.log(`RAM: ${hardware.memory.totalMb} MB total, ${hardware.memory.freeMb} MB free`);
    console.log(`OS: ${hardware.os.name} ${hardware.os.release} (${hardware.os.arch})`);
    console.log(`Backend: ${hardware.suggestions.backend}`);
    console.log(`Disks: ${hardware.disks.map((disk) => `${disk.mount} ${Math.round(disk.freeBytes / 1024 ** 3)} GB free`).join(' | ') || 'unknown'}`);
    return;
  }

  if (command === 'recommend') {
    const hardware = await detectHardware({ modelsDir: modelsDir() });
    const options = { targetLang: arg('target', 'fa'), sourceLang: arg('source', 'auto') };
    const profile = arg('profile', null);
    printPlans(profile ? [recommend(hardware, { ...options, profile })] : recommendAll(hardware, options));
    return;
  }

  if (command === 'models') {
    const installed = await readInstalled(modelsDir());
    const onlyInstalled = Boolean(arg('installed', false));
    const groups = catalogue();
    console.log('Models are grouped by stage, from the smallest download to the largest.');
    for (const stage of ['stt', 'translate', 'tts', 'vad']) {
      const rows = (groups[stage] || []).filter((model) => !onlyInstalled || installed[model.id]);
      if (!rows.length) continue;
      console.log(`\n${stage.toUpperCase()}`);
      for (const model of rows) {
        const flag = installed[model.id] ? 'installed' : model.installable ? 'available' : 'not installable';
        console.log(
          `  ${model.id.padEnd(30)} ${String(model.downloadMb).padStart(5)} MB  size:${model.sizeClass.padEnd(6)} quality:${model.qualityClass.padEnd(5)} fa:${model.faQuality}/5  ${flag}  commercial:${commercialStatus(model)}`,
        );
      }
    }
    return;
  }

  if (command === 'status') {
    const engines = await detectEngines({ binDirs: [modelsDir() + '/bin'] });
    const installed = await readInstalled(modelsDir());
    const hw = await detectHardware({ modelsDir: modelsDir() });
    const models = installedModels(installed, hw, { targetLang: arg('target', 'fa'), sourceLang: arg('source', 'auto') });
    const probe = await probePipeline({ engines, models, modelsDir: modelsDir() });
    const measured = await loadMeasured(modelsDir());
    console.log(JSON.stringify({ modelsDir: modelsDir(), engines, installed, selected: Object.fromEntries(Object.entries(models).map(([stage, model]) => [stage, model.id])), probe, measured }, null, 2));
    return;
  }

  if (command === 'install-host') {
    const id = arg('extension-id', null);
    const result = await installNativeHost({ extensionId: id });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'uninstall-host') {
    console.log(JSON.stringify(await uninstallNativeHost(), null, 2));
    return;
  }

  if (command === 'dub') {
    const file = process.argv[3];
    if (!file || file.startsWith('--')) {
      console.error('usage: livdub-runtime dub <video> [--mode offline|online] [--target fa] [--source auto] [--out file.mp4]');
      process.exit(2);
    }
    const mode = arg('mode', 'offline') === 'online' ? 'online' : 'offline';
    const source = arg('source', 'auto');
    const target = arg('target', 'fa');
    const outFile = arg('out', null);
    const engines = await detectEngines({ binDirs: [join(modelsDir(), 'bin')] });
    if (!engines.ffmpeg.available) {
      console.error('ffmpeg is missing. Run: livdub-runtime setup');
      process.exit(1);
    }
    const outputDir = join(homeDir(), 'output');
    let dubPipeline = null;
    let pool = null;
    if (mode === 'online') {
      const config = await readOnlineConfig(homeDir());
      const missing = missingOnlineParts(config);
      if (missing.length) {
        console.error(`online config is incomplete: ${missing.join(', ')} (set it in the control panel)`);
        process.exit(1);
      }
      dubPipeline = new OnlinePipeline(config, {
        sourceLang: source,
        targetLang: target,
        ffmpegPath: engines.ffmpeg.path,
      });
    } else {
      const installed = await readInstalled(modelsDir());
      const hw = await detectHardware({ modelsDir: modelsDir() });
      const models = installedModels(installed, hw, { sourceLang: source, targetLang: target });
      const probe = await probePipeline({ engines, models, modelsDir: modelsDir() });
      if (!probe.ready) {
        console.error(`local models are not ready: ${probe.missing.join(', ')}. Run: livdub-runtime setup`);
        process.exit(1);
      }
      const threads = Math.max(2, Math.min(8, hw.cpu.cores || 4));
      pool = new WarmPool({ modelsDir: modelsDir(), threads });
      let warm = null;
      try {
        warm = await pool.warm({ stt: models.stt, translate: models.translate });
      } catch {
        warm = null;
      }
      dubPipeline = new LocalPipeline({
        engines,
        models,
        modelsDir: modelsDir(),
        sourceLang: source,
        targetLang: target,
        warm,
        threads,
      });
    }
    try {
      const result = await dubVideo({
        inputPath: file,
        outputDir: outputDir,
        outputPath: outFile && outFile !== true ? String(outFile) : null,
        ffmpegPath: engines.ffmpeg.path,
        pipeline: dubPipeline,
        mode,
        log: (line) => console.log(line),
        onProgress: (event) => {
          if (event.current && event.stage !== 'segment') console.log(`… ${event.current}`);
        },
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            output: result.outputPath,
            subtitles: result.srtPath,
            bytes: result.bytes,
            segments: result.segments,
            failed: result.failed,
            lines: result.lines.map((line) => ({ startMs: line.startMs, endMs: line.endMs, source: line.source, target: line.target })),
          },
          null,
          2,
        ),
      );
    } finally {
      if (pool) await pool.stop().catch(() => {});
    }
    return;
  }

  if (command === 'bench') {
    const file = process.argv[3];
    if (!file) {
      console.error('usage: livdub-runtime bench <file.wav>');
      process.exit(2);
    }
    const wav = decodeWav(await fs.readFile(file));
    const engines = await detectEngines({ binDirs: [modelsDir() + '/bin'] });
    const installed = await readInstalled(modelsDir());
    const hw = await detectHardware({ modelsDir: modelsDir() });
    const models = installedModels(installed, hw, { sourceLang: arg('source', 'auto'), targetLang: arg('target', 'fa') });
    const pool = new WarmPool({ modelsDir: modelsDir(), threads: Math.max(2, Math.min(8, hw.cpu.cores || 4)) });
    const warm = arg('cold', false) ? null : await pool.warm({ stt: models.stt, translate: models.translate });
    const pipeline = new LocalPipeline({
      engines,
      models,
      modelsDir: modelsDir(),
      sourceLang: arg('source', 'auto'),
      targetLang: arg('target', 'fa'),
      warm,
    });
    const started = Date.now();
    const result = await pipeline.processSegment(wav.pcm);
    const ms = Date.now() - started;
    await pool.stop();
    const audioSeconds = wav.pcm.length / wav.sampleRate;
    console.log(
      JSON.stringify(
        {
          ok: true,
          measuredAt: new Date().toISOString(),
          sourceText: result.sourceText,
          targetText: result.targetText,
          inputSeconds: Number(audioSeconds.toFixed(2)),
          totalMs: ms,
          realTimeFactor: Number((ms / 1000 / audioSeconds).toFixed(2)),
          outSampleRate: result.sampleRate,
          sourceMs: result.sourceMs,
          targetMs: result.targetMs,
          paths: result.paths,
          warmError: result.warmError,
          timings: result.timings,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.error(`unknown command: ${command}`);
  console.error('commands: serve, setup, detect, recommend, models, status, bench, dub, install-host, uninstall-host');
  process.exit(2);
}

main().catch((error) => {
  console.error(`error: ${error.message}`);
  process.exit(1);
});
