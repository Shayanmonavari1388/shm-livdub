/**
 * Video dubbing for the local engine.
 *
 * A video file goes in, a dubbed video file comes out:
 *   ffmpeg (audio out) -> segments -> pipeline (STT, translate, TTS) ->
 *   mixed dub track -> ffmpeg (mux video + dub audio) -> .mp4 and .srt
 *
 * The pipeline can be the local one (offline models) or the online one
 * (OpenAI-compatible service); this file only needs processSegment().
 */
import { promises as fs, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { tmpdir, totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { decodeWav, resample } from './audio.js';
import { cancelError, isCancelled, throwIfCancelled } from './cancel.js';

const FFMPEG_TIMEOUT_MS = 30 * 60 * 1000;
// The warm engines can grow a little over a long video. Reload them only when
// their real memory use passes this share of RAM, not after a fixed number of
// segments: a reload costs seconds of model loading for every stage.
const WARM_MEMORY_SHARE = 0.7;
// When the engine memory cannot be read (other systems), reload after this many
// segments so memory still stays bounded.
const WARM_RECYCLE_SEGMENTS = 32;
// The dub mix is built in pieces of this many samples, so a long track never
// needs a second full-size copy in memory.
const MIX_CHUNK_SAMPLES = 262144;
// Online work is HTTP-bound; several segments in flight finish much sooner.
const ONLINE_CONCURRENCY = 4;
const STAGE_TEXT = { stt: 'شناخت گفتار', translate: 'ترجمه', tts: 'ساخت صدا' };
// How far a segment is when the next stage starts, for the progress bar.
const PHASE_PROGRESS = { stt: 0.15, translate: 0.55, tts: 0.75 };

function faDigits(value) {
  return String(value).replace(/\d/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[digit]);
}

function ffmpegEnv(file) {
  const libDir = dirname(file);
  const env = { ...process.env };
  if (process.platform === 'linux') {
    env.LD_LIBRARY_PATH = [libDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  } else if (process.platform === 'darwin') {
    env.DYLD_LIBRARY_PATH = [libDir, process.env.DYLD_LIBRARY_PATH].filter(Boolean).join(':');
  }
  return env;
}

function runFfmpeg(file, args, { timeoutMs = FFMPEG_TIMEOUT_MS, signal = null } = {}) {
  throwIfCancelled(signal);
  return new Promise((resolve, reject) => {
    let child = null;
    const onAbort = () => {
      if (!child) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // already gone
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // already gone
        }
      }, 1500);
      if (typeof timer.unref === 'function') timer.unref();
    };
    child = execFile(
      file,
      args,
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: ffmpegEnv(file) },
      (error, stdout, stderr) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (signal && signal.aborted) {
          reject(cancelError());
          return;
        }
        if (error) {
          const wrapped = new Error(`ffmpeg-failed: ${error.message}${stderr ? `: ${String(stderr).slice(-300)}` : ''}`);
          wrapped.code = 'ffmpeg-failed';
          reject(wrapped);
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    }
  });
}

/** Cut the audio track of a video into a mono 16 kHz WAV file. */
export async function extractAudio(ffmpegPath, input, outWav, { signal = null } = {}) {
  await runFfmpeg(
    ffmpegPath,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      input,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      outWav,
    ],
    { signal },
  );
  return outWav;
}

/** Convert any audio file to mono WAV at a chosen rate (for TTS answers). */
export async function convertToWav(ffmpegPath, input, outWav, sampleRate = 22050, { signal = null } = {}) {
  await runFfmpeg(
    ffmpegPath,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      input,
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      '-c:a',
      'pcm_s16le',
      outWav,
    ],
    { signal },
  );
  return outWav;
}

/**
 * Replace the audio of a video with the dub track. The video stream is copied
 * when the container allows it; otherwise it is re-encoded so the file still
 * plays everywhere.
 */
export async function muxVideo(ffmpegPath, { input, audioWav, output, signal = null }) {
  const base = ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-i', audioWav, '-map', '0:v:0', '-map', '1:a:0'];
  const tail = ['-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', output];
  try {
    await runFfmpeg(ffmpegPath, [...base, '-c:v', 'copy', ...tail], { signal });
  } catch (error) {
    if ((signal && signal.aborted) || isCancelled(error)) throw cancelError();
    await runFfmpeg(ffmpegPath, [...base, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', ...tail], { signal });
  }
  return output;
}

/**
 * Split PCM16 audio into speech segments.
 *
 * Pauses of `pauseMs` or more end a segment. A segment never grows past
 * `maxMs`, so a long talk is cut on a frame border instead of timing out the
 * model. When no frame is loud enough, the whole audio becomes one segment:
 * quiet speech must still reach the recogniser.
 */
export function splitSegments(pcm, sampleRate = 16000, options = {}) {
  const minMs = options.minMs ?? 300;
  const maxMs = options.maxMs ?? 12000;
  const pauseMs = options.pauseMs ?? 450;
  const threshold = options.threshold ?? 0.01;
  const padMs = options.padMs ?? 120;
  const frameMs = 30;
  const frameLen = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const frames = Math.floor(pcm.length / frameLen);
  const minFrames = Math.max(1, Math.round(minMs / frameMs));
  const maxFrames = Math.max(minFrames, Math.round(maxMs / frameMs));
  const pauseFrames = Math.max(1, Math.round(pauseMs / frameMs));

  if (frames < 1) {
    return pcm.length ? [{ startMs: 0, endMs: Math.round((pcm.length / sampleRate) * 1000), pcm }] : [];
  }

  const active = new Uint8Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    const offset = frame * frameLen;
    for (let i = 0; i < frameLen; i += 1) {
      const value = pcm[offset + i] / 32768;
      sum += value * value;
    }
    if (Math.sqrt(sum / frameLen) >= threshold) active[frame] = 1;
  }

  const runs = [];
  let start = -1;
  let lastActive = -1;
  let silent = 0;
  for (let frame = 0; frame < frames; frame += 1) {
    if (active[frame]) {
      if (start < 0) start = frame;
      lastActive = frame;
      silent = 0;
      if (frame - start + 1 >= maxFrames) {
        runs.push([start, frame]);
        start = -1;
        lastActive = -1;
      }
    } else if (start >= 0) {
      silent += 1;
      if (silent >= pauseFrames) {
        runs.push([start, lastActive]);
        start = -1;
        lastActive = -1;
        silent = 0;
      }
    }
  }
  if (start >= 0 && lastActive >= start) runs.push([start, lastActive]);

  const segments = [];
  for (const [from, to] of runs) {
    const firstFrame = from;
    let lastFrame = to;
    if (lastFrame - firstFrame + 1 < minFrames) {
      lastFrame = Math.min(frames - 1, firstFrame + minFrames - 1);
    }
    const startSample = firstFrame * frameLen;
    const endSample = Math.min(pcm.length, (lastFrame + 1) * frameLen + Math.round((padMs / 1000) * sampleRate));
    segments.push({
      startMs: Math.round((startSample / sampleRate) * 1000),
      endMs: Math.round((endSample / sampleRate) * 1000),
      pcm: pcm.subarray(startSample, Math.max(startSample + 1, endSample)),
    });
  }

  if (!segments.length) {
    if (pcm.length <= (maxMs / 1000) * sampleRate) {
      return [{ startMs: 0, endMs: Math.round((pcm.length / sampleRate) * 1000), pcm }];
    }
    const chunk = Math.round((maxMs / 1000) * sampleRate);
    for (let offset = 0; offset < pcm.length; offset += chunk) {
      const part = pcm.subarray(offset, Math.min(pcm.length, offset + chunk));
      segments.push({
        startMs: Math.round((offset / sampleRate) * 1000),
        endMs: Math.round(((offset + part.length) / sampleRate) * 1000),
        pcm: part,
      });
    }
  }
  return segments;
}

function prepareClips(clips, sampleRate) {
  return clips.map((clip) => {
    const pcm =
      clip.sampleRate && clip.sampleRate !== sampleRate
        ? resample(clip.pcm, clip.sampleRate, sampleRate)
        : clip.pcm;
    return { pcm, start: Math.max(0, Math.round(((clip.startMs || 0) / 1000) * sampleRate)) };
  });
}

function mixLength(source, prepared) {
  let length = source.length;
  for (const clip of prepared) length = Math.max(length, clip.start + clip.pcm.length);
  return length;
}

/** Fill the samples [from, from + out.length) of the mix as floats. */
function fillMixChunk(out, from, length, source, prepared, { originalVolume, dubVolume, fade }) {
  const s0 = Math.max(from, 0);
  const s1 = Math.min(from + out.length, source.length);
  for (let i = s0; i < s1; i += 1) out[i - from] += (source[i] / 32768) * originalVolume;

  for (const clip of prepared) {
    const start = clip.start;
    const to = Math.min(length, start + clip.pcm.length);
    if (to <= start) continue;
    const begin = Math.max(from, Math.max(0, start - fade));
    const end = Math.min(from + out.length - 1, to - 1 + fade);
    for (let i = begin; i <= end; i += 1) {
      let keep = 0;
      if (fade > 0 && i < start) keep = (start - i) / fade;
      else if (fade > 0 && i >= to) keep = (i - to + 1) / fade;
      out[i - from] *= Math.min(1, keep);
    }
  }

  for (const clip of prepared) {
    const i0 = Math.max(from, clip.start);
    const i1 = Math.min(from + out.length, clip.start + clip.pcm.length);
    for (let i = i0; i < i1; i += 1) out[i - from] += (clip.pcm[i - clip.start] / 32768) * dubVolume;
  }
}

/** Peak of the whole mix, so the final gain keeps it below full scale. */
function mixPeak(source, prepared, length, options) {
  let peak = 0;
  const chunk = new Float32Array(Math.min(Math.max(1, length), MIX_CHUNK_SAMPLES));
  for (let from = 0; from < length; from += MIX_CHUNK_SAMPLES) {
    const n = Math.min(MIX_CHUNK_SAMPLES, length - from);
    const view = chunk.subarray(0, n);
    view.fill(0);
    fillMixChunk(view, from, length, source, prepared, options);
    for (let i = 0; i < n; i += 1) {
      const level = Math.abs(view[i]);
      if (level > peak) peak = level;
    }
  }
  return peak;
}

function wavHeader(dataBytes, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

/**
 * Write the dub mix straight to a WAV file, one piece at a time.
 * Same result as mixDubTrack + encodeWav, without a full-size float copy and
 * a full-size output copy, which matters for videos of many minutes.
 */
export async function writeMixedWavFile(
  filePath,
  { original = null, originalRate = 16000, clips = [], sampleRate = 16000, originalVolume = 0.12, dubVolume = 1, fadeMs = 100 } = {},
) {
  const source = original
    ? originalRate === sampleRate
      ? original
      : resample(original, originalRate, sampleRate)
    : new Int16Array(0);
  const prepared = prepareClips(clips, sampleRate);
  const length = mixLength(source, prepared);
  const options = {
    originalVolume,
    dubVolume,
    fade: Math.max(0, Math.round((fadeMs / 1000) * sampleRate)),
  };
  const peak = mixPeak(source, prepared, length, options);
  const gain = peak > 0.98 ? 0.98 / peak : 1;

  const stream = createWriteStream(filePath);
  const failed = new Promise((resolve, reject) => stream.once('error', reject));
  stream.write(wavHeader(length * 2, sampleRate));
  const floats = new Float32Array(Math.min(Math.max(1, length), MIX_CHUNK_SAMPLES));
  for (let from = 0; from < length; from += MIX_CHUNK_SAMPLES) {
    const n = Math.min(MIX_CHUNK_SAMPLES, length - from);
    const view = floats.subarray(0, n);
    view.fill(0);
    fillMixChunk(view, from, length, source, prepared, options);
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i += 1) {
      const value = Math.max(-1, Math.min(1, view[i] * gain));
      pcm[i] = Math.round(value * 32767);
    }
    const data = Buffer.from(pcm.buffer, pcm.byteOffset, n * 2);
    if (!stream.write(data)) await Promise.race([once(stream, 'drain'), failed]);
  }
  await Promise.race([
    new Promise((resolve, reject) => stream.end((error) => (error ? reject(error) : resolve()))),
    failed,
  ]);
  return { sampleRate, samples: length };
}

/**
 * Lay every dubbed clip at the start time of its source segment, over the
 * quiet original track. The original is muted under each clip with short
 * fades, so the source voice does not show through; the gaps keep the music.
 * A final peak scale keeps the mix below clipping.
 * clips: [{ startMs, pcm, sampleRate }]
 */
export function mixDubTrack({
  original = null,
  originalRate = 16000,
  clips = [],
  sampleRate = 16000,
  originalVolume = 0.12,
  dubVolume = 1,
  fadeMs = 100,
} = {}) {
  const source = original
    ? originalRate === sampleRate
      ? original
      : resample(original, originalRate, sampleRate)
    : new Int16Array(0);
  const prepared = prepareClips(clips, sampleRate);
  const length = mixLength(source, prepared);
  const options = {
    originalVolume,
    dubVolume,
    fade: Math.max(0, Math.round((fadeMs / 1000) * sampleRate)),
  };
  const peak = mixPeak(source, prepared, length, options);
  const gain = peak > 0.98 ? 0.98 / peak : 1;
  const pcm = new Int16Array(length);
  const floats = new Float32Array(Math.min(Math.max(1, length), MIX_CHUNK_SAMPLES));
  for (let from = 0; from < length; from += MIX_CHUNK_SAMPLES) {
    const n = Math.min(MIX_CHUNK_SAMPLES, length - from);
    const view = floats.subarray(0, n);
    view.fill(0);
    fillMixChunk(view, from, length, source, prepared, options);
    for (let i = 0; i < n; i += 1) {
      const value = Math.max(-1, Math.min(1, view[i] * gain));
      pcm[from + i] = Math.round(value * 32767);
    }
  }
  return { pcm, sampleRate };
}

/**
 * Give a speech clip one loudness: active speech sits near `targetRms` and the
 * peak stays under `maxPeak`, so every line of the dub sounds level.
 */
export function normalizeSpeech(pcm, { targetRms = 0.13, maxPeak = 0.9 } = {}) {
  if (!pcm || !pcm.length) return pcm || new Int16Array(0);
  let sum = 0;
  let active = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const value = pcm[i] / 32768;
    if (Math.abs(value) >= 0.008) {
      sum += value * value;
      active += 1;
    }
  }
  if (!active) return pcm;
  const rms = Math.sqrt(sum / active);
  const gain = Math.max(0.4, Math.min(4, targetRms / rms));
  const out = new Int16Array(pcm.length);
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const value = (pcm[i] / 32768) * gain;
    if (Math.abs(value) > peak) peak = Math.abs(value);
    out[i] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
  }
  if (peak > maxPeak) {
    const scale = maxPeak / peak;
    for (let i = 0; i < out.length; i += 1) out[i] = Math.round(out[i] * scale);
  }
  return out;
}

/** Keep a dub clip inside its time window; the last 30 ms fade out when cut. */
export function fitClip(pcm, sampleRate, maxMs) {
  if (!pcm || !maxMs || maxMs <= 0) return pcm;
  const limit = Math.max(1, Math.floor((maxMs / 1000) * sampleRate));
  if (pcm.length <= limit) return pcm;
  const out = pcm.slice(0, limit);
  const fade = Math.min(limit, Math.round(0.03 * sampleRate));
  for (let i = 0; i < fade; i += 1) {
    const index = limit - 1 - i;
    out[index] = Math.round(out[index] * (1 - i / fade));
  }
  return out;
}

function pad(value, size = 2) {
  return String(value).padStart(size, '0');
}

function srtTime(ms) {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${pad(millis, 3)}`;
}

/** Subtitle text with the source line and the dub line, one block per segment. */
export function toSrt(lines) {
  if (!lines || !lines.length) return '';
  const blocks = lines.map((line, index) => {
    const startMs = Math.max(0, line.startMs || 0);
    const endMs = Math.max(startMs + 500, line.endMs || startMs + 1500);
    const body = [line.source, line.target].filter(Boolean).join('\n');
    return `${index + 1}\n${srtTime(startMs)} --> ${srtTime(endMs)}\n${body}`;
  });
  return `${blocks.join('\n\n')}\n`;
}

/** A file-name part that is safe on Windows, macOS and Linux. */
export function safeBaseName(name) {
  const withoutExt = String(name || 'video').replace(/\.[^./\\]+$/, '');
  const cleaned = withoutExt
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'video';
}

/** Pick a name that does not overwrite an earlier output. */
export async function uniquePath(dir, base) {
  for (let index = 1; index < 1000; index += 1) {
    const name = index === 1 ? `${base}.mp4` : `${base}-${index}.mp4`;
    const full = join(dir, name);
    const exists = await fs
      .stat(full)
      .then(() => true)
      .catch(() => false);
    if (!exists) return full;
  }
  return join(dir, `${base}-${Date.now()}.mp4`);
}

/**
 * Dub one video file and save it.
 *
 * @param {object} options
 * @param {string} options.inputPath      the video file (mp4, mkv, webm, mov...)
 * @param {string} [options.name]         original name, used for the output name
 * @param {string} options.outputDir      where outputs are saved
 * @param {string} [options.outputPath]   exact output file (CLI --out)
 * @param {string} options.ffmpegPath     ffmpeg executable
 * @param {{processSegment: Function}} options.pipeline local or online pipeline
 * @param {string} [options.mode]         "offline" or "online"
 */
export async function dubVideo({
  inputPath,
  name = basename(inputPath),
  outputDir,
  outputPath = null,
  ffmpegPath,
  pipeline,
  mode = 'offline',
  originalVolume = 0.12,
  concurrency = null,
  warmMemoryLimitMb = null,
  log = () => {},
  onProgress = () => {},
  signal = null,
} = {}) {
  if (!ffmpegPath) {
    const error = new Error('ffmpeg-missing');
    error.code = 'ffmpeg-missing';
    throw error;
  }
  if (!pipeline || typeof pipeline.processSegment !== 'function') throw new Error('pipeline-missing');

  const work = await fs.mkdtemp(join(tmpdir(), 'livdub-video-'));
  try {
    const sourceWav = join(work, 'source.wav');
    onProgress({ stage: 'extract', current: 'استخراج صدا از ویدیو' });
    await extractAudio(ffmpegPath, inputPath, sourceWav, { signal });
    throwIfCancelled(signal);
    const source = decodeWav(await fs.readFile(sourceWav));
    if (!source.pcm.length) {
      const error = new Error('no-audio');
      error.code = 'no-audio';
      throw error;
    }

    const segments = splitSegments(source.pcm, source.sampleRate);
    if (!segments.length) {
      const error = new Error('no-audio');
      error.code = 'no-audio';
      throw error;
    }
    log(`${faDigits(segments.length)} قطعه صدا پیدا شد.`);
    onProgress({ stage: 'segments', total: segments.length, done: 0, current: `قطعه ۱ از ${faDigits(segments.length)}` });

    const totalMs = Math.round((source.pcm.length / source.sampleRate) * 1000);
    const total = segments.length;
    const results = new Array(total);
    const failed = [];
    const workers = Math.max(1, Math.min(Number(concurrency) || (mode === 'online' ? ONLINE_CONCURRENCY : 1), total));
    const memoryLimitMb =
      warmMemoryLimitMb ?? Math.max(1536, Math.round((totalmem() / (1024 * 1024)) * WARM_MEMORY_SHARE));
    let sinceRecycle = 0;

    const maybeRecycleWarm = async () => {
      if (typeof pipeline.recycleWarm !== 'function') return;
      sinceRecycle += 1;
      const memory = typeof pipeline.warmMemoryMb === 'function' ? pipeline.warmMemoryMb() : null;
      let reason = null;
      if (memory && Number.isFinite(memory.totalMb)) {
        if (memory.totalMb < memoryLimitMb) return;
        reason = `${faDigits(memory.totalMb)} مگابایت`;
      } else {
        if (sinceRecycle < WARM_RECYCLE_SEGMENTS) return;
        reason = `${faDigits(sinceRecycle)} قطعه`;
      }
      sinceRecycle = 0;
      log(`بارگذاری دوباره‌ی موتور محلی برای آزاد کردن حافظه (${reason})…`);
      await pipeline.recycleWarm().catch(() => {});
    };

    // Progress only moves forward, even when two segments run at the same time.
    let lastDone = -1;
    const report = (event) => {
      if (event.done === undefined) {
        onProgress(event);
        return;
      }
      const done = Math.max(lastDone, event.done);
      lastDone = done;
      onProgress({ ...event, done });
    };

    let completed = 0;
    let nextIndex = 0;
    const runSegment = async (index) => {
      const segment = segments[index];
      const next = segments[index + 1];
      // The dub must end before the next line starts and inside the video.
      const availableMs = next
        ? Math.max(300, next.startMs - segment.startMs - 80)
        : Math.max(300, totalMs - segment.startMs);
      const label = `قطعه ${faDigits(index + 1)} از ${faDigits(total)}`;
      report({ stage: 'segment', total, done: completed, current: label });
      try {
        const result = await pipeline.processSegment(segment.pcm, {
          targetMs: availableMs,
          onStage: (phase) => {
            if (STAGE_TEXT[phase]) {
              report({
                stage: 'segment',
                total,
                done: completed + (PHASE_PROGRESS[phase] || 0),
                current: `${label} — ${STAGE_TEXT[phase]}`,
              });
            }
          },
          signal,
        });
        if (signal && signal.aborted) throw cancelError();
        const sampleRate = result.sampleRate || 16000;
        const levelled = normalizeSpeech(result.pcm);
        const pcm = fitClip(levelled, sampleRate, availableMs);
        const clipMs = Math.round((pcm.length / sampleRate) * 1000);
        let endMs = Math.max(segment.endMs, segment.startMs + clipMs);
        if (next) endMs = Math.min(endMs, next.startMs - 50);
        const line = {
          startMs: segment.startMs,
          endMs,
          source: result.sourceText || '',
          target: result.targetText || '',
        };
        results[index] = { clip: { startMs: segment.startMs, pcm, sampleRate }, line };
        log(`[${index + 1}/${total}] ${line.source} → ${line.target}`);
      } catch (error) {
        if ((signal && signal.aborted) || error.code === 'cancelled' || isCancelled(error)) {
          throw cancelError();
        }
        if (error.code === 'no-speech') {
          log(`[${index + 1}/${total}] گفتاری شنیده نشد.`);
        } else {
          failed.push({ index: index + 1, error: error.message });
          log(`[${index + 1}/${total}] نشد: ${error.message}`);
        }
      }
      completed += 1;
      report({ stage: 'segment', total, done: completed, current: label });
    };

    const worker = async () => {
      for (;;) {
        throwIfCancelled(signal);
        const index = nextIndex;
        nextIndex += 1;
        if (index >= total) return;
        await runSegment(index);
        // One segment at a time: reload the warm engines only when they use
        // too much memory. With several workers the warm engines are not in
        // use (online mode), so there is nothing to reload.
        if (workers === 1 && index + 1 < total) await maybeRecycleWarm();
      }
    };
    await Promise.all(Array.from({ length: workers }, () => worker()));
    throwIfCancelled(signal);

    const clips = [];
    const lines = [];
    for (const item of results) {
      if (!item || !item.clip) continue;
      clips.push(item.clip);
      lines.push(item.line);
    }
    failed.sort((a, b) => a.index - b.index);
    if (!clips.length) {
      const error = new Error(failed.length ? `no-dub-segments: ${failed[0].error}` : 'no-speech');
      error.code = 'no-dub';
      error.failed = failed;
      throw error;
    }

    onProgress({ stage: 'mix', total, done: total, current: 'ساختن صدای دوبله' });
    const dubWav = join(work, 'dub.wav');
    await writeMixedWavFile(dubWav, {
      original: source.pcm,
      originalRate: source.sampleRate,
      clips,
      originalVolume,
    });

    let target = outputPath;
    if (!target) {
      await fs.mkdir(outputDir, { recursive: true });
      target = await uniquePath(outputDir, `${safeBaseName(name)}-dubbed`);
    } else {
      await fs.mkdir(dirname(target), { recursive: true });
    }

    throwIfCancelled(signal);
    onProgress({ stage: 'mux', total: segments.length, done: segments.length, current: 'ساختن ویدیوی دوبله‌شده' });
    await muxVideo(ffmpegPath, { input: inputPath, audioWav: dubWav, output: target, signal });

    const srtPath = target.replace(/\.[^./\\]+$/, '.srt');
    await fs.writeFile(srtPath, toSrt(lines), 'utf8');
    const info = await fs.stat(target);

    onProgress({ stage: 'done', total: segments.length, done: segments.length, current: 'تمام شد' });
    return {
      ok: true,
      mode,
      outputPath: target,
      srtPath,
      outputName: basename(target),
      srtName: basename(srtPath),
      bytes: info.size,
      segments: segments.length,
      lines,
      failed,
    };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
