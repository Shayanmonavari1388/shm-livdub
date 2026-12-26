/**
 * Capture worklet: downmix to mono, resample to 16 kHz, send 100 ms PCM16 chunks.
 * Self-contained on purpose: no imports inside a worklet.
 */
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.targetRate = opts.targetRate || 16000;
    this.configure(this.targetRate, opts.chunkMs || 100);
    this.carry = 0;
    this.prev = 0;
    this.started = false;
    this.port.onmessage = (event) => {
      const data = event.data || {};
      if (data.type === 'config') {
        this.configure(data.targetRate || this.targetRate, data.chunkMs || this.chunkMs);
      } else if (data.type === 'flush') {
        this.outIndex = 0;
        this.started = false;
      }
    };
  }

  configure(targetRate, chunkMs) {
    this.targetRate = targetRate;
    this.chunkMs = chunkMs;
    this.step = targetRate / sampleRate;
    this.chunkSamples = Math.max(160, Math.round((targetRate * chunkMs) / 1000));
    this.out = new Float32Array(this.chunkSamples);
    this.outIndex = 0;
    this.sumSquares = 0;
    this.count = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0] || input[0].length === 0) return true;
    const frames = input[0].length;
    const channels = input.length;

    for (let i = 0; i < frames; i += 1) {
      let sample = input[0][i];
      if (channels > 1) {
        let sum = 0;
        for (let c = 0; c < channels; c += 1) sum += input[c][i];
        sample = sum / channels;
      }

      if (!this.started) {
        this.prev = sample;
        this.started = true;
        continue;
      }

      // Downsample: one output sample per 1/step input samples. The phase
      // grows by `step` for every input sample and gives one output each time
      // it passes 1. A 48 kHz tab therefore gives 16 kHz audio, not 3x too
      // much audio at the wrong speed.
      this.carry += this.step;
      while (this.carry >= 1) {
        this.carry -= 1;
        const value = this.prev + (sample - this.prev) * this.carry;
        this.out[this.outIndex] = value;
        this.outIndex += 1;
        this.sumSquares += value * value;
        this.count += 1;
        if (this.outIndex >= this.chunkSamples) this.emit();
      }
      this.prev = sample;
    }
    return true;
  }

  emit() {
    const pcm = new Int16Array(this.out.length);
    for (let i = 0; i < this.out.length; i += 1) {
      const s = Math.max(-1, Math.min(1, this.out[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const level = this.count ? Math.sqrt(this.sumSquares / this.count) : 0;
    this.port.postMessage({ type: 'chunk', pcm, level }, [pcm.buffer]);
    this.outIndex = 0;
    this.sumSquares = 0;
    this.count = 0;
  }
}

registerProcessor('pcm-capture', CaptureProcessor);
