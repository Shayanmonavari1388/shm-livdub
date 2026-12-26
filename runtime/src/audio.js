/**
 * PCM and WAV helpers shared by the pipeline and the warm engines.
 *
 * Everything here is plain arithmetic on 16-bit mono audio, so it is pure and
 * can be tested without a model.
 */

/** Wrap PCM16 samples in a mono WAV container. */
export function encodeWav(int16, sampleRate = 16000) {
  const data = Buffer.alloc(int16.length * 2);
  for (let i = 0; i < int16.length; i += 1) data.writeInt16LE(int16[i], i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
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
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Read a WAV file, downmixed to mono PCM16. */
export function decodeWav(buffer) {
  // A Buffer is not copied; a mono 16-bit track is read in place, so a long
  // video does not keep two full copies of its audio in memory.
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('not-a-wav');
  }
  let offset = 12;
  let sampleRate = 16000;
  let channels = 1;
  let bits = 16;
  let dataStart = -1;
  let dataLength = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataLength = Math.min(size, buf.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0) throw new Error('wav-without-data');
  if (bits !== 16) throw new Error(`unsupported-bits-${bits}`);
  const frames = Math.floor(dataLength / (2 * channels));
  if (channels === 1) {
    const byteStart = buf.byteOffset + dataStart;
    if (byteStart % 2 === 0) {
      const pcm = new Int16Array(buf.buffer, byteStart, frames);
      return { pcm, sampleRate, channels };
    }
  }
  const pcm = new Int16Array(frames);
  for (let i = 0; i < frames; i += 1) {
    // Downmix to mono: the dub is mono.
    let sum = 0;
    for (let c = 0; c < channels; c += 1) sum += buf.readInt16LE(dataStart + (i * channels + c) * 2);
    pcm[i] = Math.round(sum / channels);
  }
  return { pcm, sampleRate, channels };
}

/** Linear resampling. Good enough for 22.05 kHz speech to 16 kHz speech. */
export function resample(int16, fromRate, toRate) {
  if (!fromRate || !toRate || fromRate === toRate) return int16;
  const ratio = toRate / fromRate;
  const length = Math.max(1, Math.round(int16.length * ratio));
  const out = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    const position = i / ratio;
    const left = Math.floor(position);
    const right = Math.min(int16.length - 1, left + 1);
    const mix = position - left;
    out[i] = Math.round(int16[left] * (1 - mix) + int16[right] * mix);
  }
  return out;
}

/** Length of a PCM16 clip in milliseconds. */
export function durationMs(pcm, sampleRate) {
  if (!pcm || !sampleRate) return 0;
  return Math.round((pcm.length / sampleRate) * 1000);
}
