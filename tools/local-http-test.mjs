/**
 * Real HTTP test of the local runtime, the same calls the extension makes.
 *
 *   node tools/local-http-test.mjs <file.wav> [--port 8799] [--log /tmp/serve.log]
 *
 * It reads the pairing code from the runtime log, pairs, then runs speech,
 * translation and voice over HTTP and writes the dubbed WAV.
 */
import { readFileSync, writeFileSync } from 'node:fs';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
}

const file = process.argv[2];
if (!file) {
  console.error('usage: node tools/local-http-test.mjs <file.wav> [--port 8799] [--log /tmp/serve.log]');
  process.exit(2);
}
const base = `http://127.0.0.1:${arg('port', '8799')}`;
const log = readFileSync(arg('log', '/tmp/serve.log'), 'utf8');
const code = (log.match(/Pairing code: (\d{6})/) || [])[1];
if (!code) throw new Error('no pairing code in the runtime log');

const pair = await fetch(`${base}/v1/pair`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code }),
});
const paired = await pair.json();
console.log('pair', pair.status, paired.ok, Boolean(paired.token));
const token = paired.token;

const wav = readFileSync(file);
let offset = 12;
let rate = 22050;
let dataStart = 44;
let dataLength = wav.length - 44;
while (offset + 8 <= wav.length) {
  const id = wav.toString('ascii', offset, offset + 4);
  const size = wav.readUInt32LE(offset + 4);
  if (id === 'fmt ') rate = wav.readUInt32LE(offset + 12);
  if (id === 'data') {
    dataStart = offset + 8;
    dataLength = size;
    break;
  }
  offset += 8 + size + (size % 2);
}
const frames = Math.floor(dataLength / 2);
const ratio = rate / 16000;
const out = new Int16Array(Math.floor(frames / ratio));
for (let i = 0; i < out.length; i += 1) {
  const pos = i * ratio;
  const a = Math.floor(pos);
  const b = Math.min(frames - 1, a + 1);
  const t = pos - a;
  const va = wav.readInt16LE(dataStart + a * 2);
  const vb = wav.readInt16LE(dataStart + b * 2);
  out[i] = Math.round(va + (vb - va) * t);
}
const pcm = Buffer.alloc(out.length * 2);
for (let i = 0; i < out.length; i += 1) pcm.writeInt16LE(out[i], i * 2);
console.log('pcm16k bytes', pcm.length);

const headers = { 'x-livdub-token': token };
const t0 = Date.now();
const stt = await fetch(`${base}/v1/stt?source=en`, { method: 'POST', headers, body: pcm.toString('base64') });
const sttBody = await stt.json();
console.log('stt', stt.status, sttBody.text, `${Date.now() - t0}ms`);

const t1 = Date.now();
const tr = await fetch(`${base}/v1/translate`, {
  method: 'POST',
  headers: { ...headers, 'content-type': 'application/json' },
  body: JSON.stringify({ text: sttBody.text, source: 'en', target: 'fa' }),
});
const trBody = await tr.json();
console.log('translate', tr.status, trBody.text, `${Date.now() - t1}ms`);

const t2 = Date.now();
const tts = await fetch(`${base}/v1/tts`, {
  method: 'POST',
  headers: { ...headers, 'content-type': 'application/json' },
  body: JSON.stringify({ text: trBody.text, target: 'fa' }),
});
const ttsBody = await tts.json();
const raw = ttsBody.pcmBase64 ? Buffer.from(ttsBody.pcmBase64, 'base64') : Buffer.alloc(0);
console.log('tts', tts.status, 'rate', ttsBody.sampleRate, 'bytes', raw.length, `${Date.now() - t2}ms`);

if (raw.length) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + raw.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(ttsBody.sampleRate, 24);
  header.writeUInt32LE(ttsBody.sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(raw.length, 40);
  writeFileSync('/tmp/out-fa.wav', Buffer.concat([header, raw]));
  console.log('wrote /tmp/out-fa.wav');
}
