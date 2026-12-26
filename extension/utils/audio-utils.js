/**
 * Pure audio helpers. These run in the offscreen document and in tests.
 */

export function floatToInt16(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i += 1) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export function int16ToFloat32(int16) {
  const out = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i += 1) out[i] = int16[i] / 0x8000;
  return out;
}

export function rms(float32) {
  if (!float32 || !float32.length) return 0;
  let sum = 0;
  for (let i = 0; i < float32.length; i += 1) sum += float32[i] * float32[i];
  return Math.sqrt(sum / float32.length);
}

export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < view.length; i += step) {
    binary += String.fromCharCode.apply(null, view.subarray(i, i + step));
  }
  return btoa(binary);
}

export function base64ToBytes(text) {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function int16ToBase64(int16) {
  return bytesToBase64(new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength));
}

export function base64ToInt16(text) {
  const bytes = base64ToBytes(text);
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
}

export function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Streaming linear-interpolation resampler.
 * `push` accepts Float32 samples at `fromRate` and returns Float32 at `toRate`.
 */
export class StreamingResampler {
  constructor(fromRate, toRate) {
    this.reset(fromRate, toRate);
  }

  reset(fromRate, toRate) {
    this.fromRate = fromRate;
    this.toRate = toRate;
    // step = input samples per output sample
    this.step = fromRate === toRate ? 1 : fromRate / toRate;
    this.position = 0;
    this.prev = 0;
    this.started = false;
  }

  push(samples) {
    if (!samples || !samples.length) return new Float32Array(0);
    if (this.fromRate === this.toRate) return Float32Array.from(samples);
    const out = [];
    for (let i = 0; i < samples.length; i += 1) {
      const x = samples[i];
      if (!this.started) {
        this.prev = x;
        this.started = true;
        continue;
      }
      while (this.position < 1) {
        out.push(this.prev + (x - this.prev) * this.position);
        this.position += this.step;
      }
      this.position -= 1;
      this.prev = x;
    }
    return Float32Array.from(out);
  }
}

/** RMS-based speech gate with a small hysteresis to avoid clipping words. */
export class SilenceGate {
  constructor({ threshold = 0.0035, holdMs = 700 } = {}) {
    this.threshold = threshold;
    this.holdMs = holdMs;
    this.lastLoudAt = 0;
  }

  /** @returns {boolean} true when the chunk should be sent to the model. */
  shouldSend(level, now) {
    if (level >= this.threshold) {
      this.lastLoudAt = now;
      return true;
    }
    return now - this.lastLoudAt <= this.holdMs;
  }
}
