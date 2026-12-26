/**
 * Live API probe: real end-to-end check of a Gemini Live model.
 *
 * It makes speech with the TTS model, then streams that speech into the Live
 * model and counts the audio bytes that come back. Use it to prove that a key
 * and a model really produce translated audio.
 *
 *   GEMINI_API_KEY=... node tools/live-probe.mjs [model] [targetLang]
 *
 * The key is read from the environment only. It is never written to disk.
 */
import { readFileSync } from 'node:fs';

const KEY = process.env.GEMINI_API_KEY;
if (!KEY) {
  console.error('GEMINI_API_KEY is not set');
  process.exit(2);
}

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const WS =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const model = process.argv[2] || 'gemini-3.5-live-translate-preview';
const targetLang = process.argv[3] || 'fa-IR';
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

function resampleInt16(int16, from, to) {
  if (from === to) return int16;
  const ratio = from / to;
  const out = new Int16Array(Math.floor(int16.length / ratio));
  for (let i = 0; i < out.length; i += 1) out[i] = int16[Math.floor(i * ratio)];
  return out;
}

async function makeSpeech(text) {
  const res = await fetch(`${BASE}/models/gemini-2.5-flash-preview-tts:generateContent?key=${KEY}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
      },
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`tts ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
  const part = json.candidates[0].content.parts.find((p) => p.inlineData);
  const buf = Buffer.from(part.inlineData.data, 'base64');
  const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType || '')?.[1] || 24000);
  return { pcm: new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2), rate };
}

const speech = await makeSpeech(
  'Hello, this is a test of live translation. The weather is nice today.',
);
log('tts ok:', speech.pcm.length, 'samples at', speech.rate, 'Hz');

// TAB=1 runs the speech through the real capture worklet as if a 48 kHz tab
// were playing it. That tests the resampler that feeds the model.
const tabMode = process.argv.includes('--tab');
let pcm16;
if (tabMode) {
  const tabRate = 48000;
  const wide = resampleInt16(speech.pcm, speech.rate, tabRate);
  pcm16 = captureThroughWorklet(wide, tabRate);
  log('tab capture:', (wide.length / tabRate).toFixed(2), 's at 48 kHz →', (pcm16.length / 16000).toFixed(2), 's at 16 kHz');
} else {
  pcm16 = resampleInt16(speech.pcm, speech.rate, 16000);
  log('input:', (pcm16.length / 16000).toFixed(2), 's of 16 kHz audio');
}

const ws = new WebSocket(`${WS}?key=${encodeURIComponent(KEY)}`);
ws.binaryType = 'arraybuffer';
let audioBytes = 0;
let audioChunks = 0;
let setupDone = false;
const subtitles = [];

/** Run the real AudioWorklet processor from the extension in Node. */
function captureThroughWorklet(int16, contextRate) {
  const source = readFileSync(new URL('../extension/audio/pcm-capture-worklet.js', import.meta.url), 'utf8');
  const chunks = [];
  class AudioWorkletProcessorStub {
    constructor() {
      this.port = {
        postMessage: (message) => {
          if (message.type === 'chunk') chunks.push(message.pcm);
        },
        onmessage: null,
      };
    }
  }
  const factory = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    `${source}\nreturn CaptureProcessor;`,
  );
  const Processor = factory(AudioWorkletProcessorStub, () => {}, contextRate);
  const processor = new Processor({ processorOptions: { targetRate: 16000, chunkMs: 100 } });
  const block = 128;
  const mono = new Float32Array(block);
  for (let start = 0; start < int16.length; start += block) {
    const end = Math.min(start + block, int16.length);
    for (let i = start; i < end; i += 1) mono[i - start] = int16[i] / 0x8000;
    for (let i = end - start; i < block; i += 1) mono[i] = 0;
    processor.process([[mono]]);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Int16Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const finished = new Promise((resolve) => {
  const timer = setTimeout(() => resolve('timeout'), 45000);
  const end = (why) => {
    clearTimeout(timer);
    resolve(why);
  };

  ws.onopen = () => {
    log('socket open');
    ws.send(
      JSON.stringify({
        setup: {
          model: `models/${model}`,
          generationConfig: {
            responseModalities: ['AUDIO'],
            translationConfig: { targetLanguageCode: targetLang, echoTargetLanguage: false },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
      }),
    );
  };

  ws.onmessage = (event) => {
    const text =
      typeof event.data === 'string'
        ? event.data
        : new TextDecoder().decode(new Uint8Array(event.data));
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.setupComplete) {
      setupDone = true;
      log('setupComplete');
      stream();
      return;
    }
    if (msg.error) {
      log('SERVER ERROR', JSON.stringify(msg.error).slice(0, 500));
      end('error');
      return;
    }
    if (!msg.serverContent) return;
    const content = msg.serverContent;
    for (const part of content.modelTurn?.parts || []) {
      const inline = part.inlineData || part.inline_data;
      if (inline?.data) {
        audioBytes += Buffer.from(inline.data, 'base64').length;
        audioChunks += 1;
      }
    }
    if (content.inputTranscription?.text) subtitles.push(['in', content.inputTranscription.text]);
    if (content.outputTranscription?.text) subtitles.push(['out', content.outputTranscription.text]);
    if (content.turnComplete) {
      log('turnComplete');
      setTimeout(() => end('done'), 1500);
    }
  };

  ws.onclose = (event) => {
    log('close', event.code, event.reason);
    end('closed');
  };
  ws.onerror = () => log('socket error');
});

async function stream() {
  const chunk = 1600; // 100 ms at 16 kHz
  for (let i = 0; i < pcm16.length; i += chunk) {
    const slice = pcm16.subarray(i, i + chunk);
    ws.send(
      JSON.stringify({
        realtimeInput: {
          audio: {
            data: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString('base64'),
            mimeType: 'audio/pcm;rate=16000',
          },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 100));
  }
  log('sent all audio');
  ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
}

const result = await finished;
log('RESULT:', result, '| setupDone:', setupDone, '| audioChunks:', audioChunks, '| audioBytes:', audioBytes);
log('subtitles:', JSON.stringify(subtitles).slice(0, 800));
try {
  ws.close();
} catch {
  // already closed
}
// The model keeps the socket open after the last sentence, so a timeout with
// translated audio is a pass.
const ok = setupDone && audioBytes > 0;
process.exit(ok ? 0 : 1);
