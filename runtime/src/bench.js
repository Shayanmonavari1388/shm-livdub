/**
 * Real speed benchmark of the installed models.
 *
 * The plan is chosen from sizes and memory, which cannot know how fast this
 * CPU is. So after install the runtime speaks one Persian line, transcribes it
 * and translates one English line, and stores the measured real-time factor
 * (wall time divided by audio time) in bench.json. The automatic profile then
 * uses that number, so it picks the best quality that really keeps up.
 *
 * Each stage is measured on its own, so a small machine does not need both
 * models in memory at the same time.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { durationMs, resample } from './audio.js';
import { WarmPool } from './warm.js';
import { LocalPipeline } from './pipeline.js';

export const BENCH_TEXT_SOURCE =
  'Hello everyone, welcome back to the channel. Today we test the new microphone and the live translation.';

export const BENCH_TEXT_FA =
  'سلام به همه، به کانال ما خوش آمدید. امروز میکروفون جدید و ترجمه زنده را آزمایش می‌کنیم.';

/** Normal speech is about 2.6 words per second. */
export const WORDS_PER_SECOND = 2.6;

/** How long the text would take to say out loud. */
export function estimateSpeechMs(text) {
  const words = String(text || '').split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  return Math.round((words / WORDS_PER_SECOND) * 1000);
}

/** Wall time divided by audio time. 1 means exactly real time. */
export function realtimeFactor(wallMs, audioMs) {
  if (!audioMs || !Number.isFinite(wallMs)) return null;
  return Number((wallMs / audioMs).toFixed(2));
}

export async function readBench(dir) {
  try {
    const data = JSON.parse(await fs.readFile(join(dir, 'bench.json'), 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/** bench.json as a map from model id to the measured numbers. */
export function measuredFromBench(bench) {
  const map = {};
  if (!bench) return map;
  for (const stage of ['stt', 'translate']) {
    const entry = bench[stage];
    if (!entry || !entry.model || entry.rtf === null || entry.rtf === undefined) continue;
    map[entry.model] = {
      stage,
      rtf: Number(entry.rtf),
      wallMs: entry.wallMs,
      audioMs: entry.audioMs,
      at: bench.at,
    };
  }
  return map;
}

export async function loadMeasured(dir) {
  return measuredFromBench(await readBench(dir));
}

async function withWarmEngine(modelsDir, models, stage, threads, log, work) {
  const pool = new WarmPool({ modelsDir, threads, log });
  let warm = null;
  try {
    if (models[stage]) warm = await pool.warm({ [stage]: models[stage] }, { stages: [stage] });
  } catch (error) {
    log(`bench: warm ${stage} unavailable (${error.message})`);
  }
  try {
    return await work(warm);
  } finally {
    await pool.stop().catch(() => {});
  }
}

/**
 * Measure the installed models through the same engines the server uses.
 * A missing part is left out of the result, not guessed.
 */
export async function runBenchmark({
  dir,
  engines = {},
  models = {},
  threads = 4,
  warm = true,
  log = () => {},
} = {}) {
  const result = { at: new Date().toISOString(), threads, warm: Boolean(warm), stt: null, translate: null };
  const makePipeline = (warmEngines, sourceLang) =>
    new LocalPipeline({
      engines,
      models,
      modelsDir: dir,
      threads,
      sourceLang,
      targetLang: 'fa',
      warm: warmEngines,
    });

  if (models.stt && engines.stt && engines.stt.available) {
    // A spoken line is a better sample than silence, and the voice model is
    // already installed in a full setup.
    let pcm = new Int16Array(16000 * 3);
    if (models.tts && engines.tts && engines.tts.available) {
      try {
        const speech = await makePipeline(null, 'fa').speak(BENCH_TEXT_FA);
        pcm = resample(speech.pcm, speech.sampleRate, 16000);
      } catch (error) {
        log(`bench: no speech sample (${error.message})`);
      }
    }
    const audioMs = durationMs(pcm, 16000);
    result.stt = await withWarmEngine(dir, models, 'stt', threads, log, async (warmEngines) => {
      const started = Date.now();
      let text = null;
      try {
        text = await makePipeline(warmEngines, 'fa').transcribe(pcm);
      } catch (error) {
        log(`bench: speech failed (${error.message})`);
      }
      const wallMs = Date.now() - started;
      const entry = { model: models.stt.id, wallMs, audioMs, rtf: realtimeFactor(wallMs, audioMs), text };
      log(`bench stt ${models.stt.id}: ${wallMs} ms for ${audioMs} ms audio (rtf ${entry.rtf})`);
      return entry;
    });
  }

  if (models.translate && engines.translate && engines.translate.available) {
    const audioMs = estimateSpeechMs(BENCH_TEXT_SOURCE);
    result.translate = await withWarmEngine(dir, models, 'translate', threads, log, async (warmEngines) => {
      const started = Date.now();
      let text = null;
      try {
        text = await makePipeline(warmEngines, 'en').translate(BENCH_TEXT_SOURCE);
      } catch (error) {
        log(`bench: translation failed (${error.message})`);
      }
      const wallMs = Date.now() - started;
      const entry = { model: models.translate.id, wallMs, audioMs, rtf: realtimeFactor(wallMs, audioMs), text };
      log(`bench translate ${models.translate.id}: ${wallMs} ms for ${audioMs} ms audio (rtf ${entry.rtf})`);
      return entry;
    });
  }

  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(join(dir, 'bench.json'), JSON.stringify(result, null, 2), 'utf8');
  return result;
}
