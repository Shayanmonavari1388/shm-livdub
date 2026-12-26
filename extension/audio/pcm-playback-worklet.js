/**
 * Playback worklet: a ring buffer that turns streamed PCM chunks into a
 * continuous signal. It waits for a small pre-roll so the first words are not
 * chopped, and it can drop everything on demand (interruption or reconnect),
 * which prevents old dubbed audio from being played again.
 *
 * Two rules keep the dub close to the picture:
 *  - after a gap the buffer restarts with a short pre-roll, not the full one;
 *  - a backlog is played slightly faster, so the delay shrinks without
 *    cutting words out of the middle of a sentence.
 */
class PlaybackProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    const seconds = opts.seconds || 30;
    this.capacity = Math.floor(sampleRate * seconds);
    this.buf = new Float32Array(this.capacity);
    this.write = 0;
    this.read = 0;
    this.filled = 0;
    this.frac = 0;
    this.baseRate = clampRate(Number.isFinite(opts.rate) ? opts.rate : 1);
    this.rate = this.baseRate;
    // 4% and 8% are small enough to stay natural on speech.
    this.softRate = Math.min(1.4, this.baseRate * 1.04);
    this.catchUpRate = Math.min(1.4, this.baseRate * 1.08);
    this.playing = false;
    this.preRoll = preRollSamples(opts.jitterBufferMs);
    // The wait after a gap is short: the full pre-roll would push the dub
    // back by a fifth of a second every time the model pauses.
    this.rearmFloor = Math.max(2, Math.floor(this.preRoll * 0.35));
    this.startAt = Math.max(this.preRoll, 2);
    // Hard limit on the backlog. Without it a fast model or a reconnect burst
    // makes the dub fall further and further behind the picture.
    this.maxDelayMs = opts.maxDelayMs || 700;
    this.maxFilled = Math.floor(sampleRate * (this.maxDelayMs / 1000));
    this.underruns = 0;
    this.dropped = 0;
    this.trimmed = 0;
    this.reportAt = 0;
    this.port.onmessage = (event) => {
      const data = event.data || {};
      if (data.type === 'push') this.push(data.samples);
      else if (data.type === 'clear') this.clear();
      else if (data.type === 'config') {
        if (Number.isFinite(data.jitterBufferMs)) {
          this.preRoll = preRollSamples(data.jitterBufferMs);
          this.rearmFloor = Math.max(2, Math.floor(this.preRoll * 0.35));
          if (!this.playing) this.startAt = Math.max(this.preRoll, 2);
        }
        if (Number.isFinite(data.rate)) {
          this.baseRate = clampRate(data.rate);
          this.softRate = Math.min(1.4, this.baseRate * 1.04);
          this.catchUpRate = Math.min(1.4, this.baseRate * 1.08);
          if (!this.playing) this.rate = this.baseRate;
        }
        if (Number.isFinite(data.maxDelayMs) && data.maxDelayMs > 0) {
          this.maxDelayMs = data.maxDelayMs;
          this.maxFilled = Math.floor(sampleRate * (this.maxDelayMs / 1000));
        }
      }
    };
  }

  push(samples) {
    if (!samples || !samples.length) return;
    if (samples.length > this.capacity) samples = samples.subarray(samples.length - this.capacity);
    for (let i = 0; i < samples.length; i += 1) {
      if (this.filled >= this.capacity) {
        this.read = (this.read + 1) % this.capacity;
        this.filled -= 1;
        this.dropped += 1;
      }
      this.buf[this.write] = samples[i];
      this.write = (this.write + 1) % this.capacity;
      this.filled += 1;
    }
    // Too much audio waiting to be played: skip the oldest part, so the dub
    // stays close to the picture instead of drifting later and later.
    while (this.filled > this.maxFilled) {
      this.read = (this.read + 1) % this.capacity;
      this.filled -= 1;
      this.trimmed += 1;
    }
  }

  clear() {
    this.read = 0;
    this.write = 0;
    this.filled = 0;
    this.frac = 0;
    this.playing = false;
    this.rate = this.baseRate;
    this.startAt = Math.max(this.preRoll, 2);
  }

  process(inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;

    if (this.playing) {
      const bufferedMs = (this.filled / sampleRate) * 1000;
      const targetMs = (this.preRoll / sampleRate) * 1000;
      if (bufferedMs > Math.max(240, targetMs * 2)) this.rate = this.catchUpRate;
      else if (bufferedMs > targetMs * 1.4) this.rate = this.softRate;
      else this.rate = this.baseRate;
    }

    for (let i = 0; i < out.length; i += 1) {
      if (!this.playing) {
        if (this.filled >= this.startAt) {
          this.playing = true;
        } else {
          out[i] = 0;
          continue;
        }
      }
      if (this.filled < 2) {
        out[i] = 0;
        this.underruns += 1;
        this.playing = false;
        // Come back quickly: a gap must not add the full pre-roll again.
        this.startAt = this.rearmFloor;
        this.rate = this.baseRate;
        continue;
      }
      const a = this.buf[this.read];
      const b = this.buf[(this.read + 1) % this.capacity];
      out[i] = a + (b - a) * this.frac;
      this.frac += this.rate;
      while (this.frac >= 1) {
        this.frac -= 1;
        this.read = (this.read + 1) % this.capacity;
        this.filled -= 1;
      }
    }

    this.reportAt += out.length;
    if (this.reportAt >= sampleRate / 2) {
      this.reportAt = 0;
      this.port.postMessage({
        type: 'stats',
        bufferedMs: (this.filled / sampleRate) * 1000,
        underruns: this.underruns,
        dropped: this.dropped,
        trimmedMs: (this.trimmed / sampleRate) * 1000,
      });
    }
    return true;
  }
}

function preRollSamples(ms) {
  const value = Number.isFinite(ms) ? ms : 100;
  return Math.max(0, Math.floor(sampleRate * (value / 1000)));
}

function clampRate(value) {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1.4, Math.max(0.7, value));
}

registerProcessor('pcm-playback', PlaybackProcessor);
