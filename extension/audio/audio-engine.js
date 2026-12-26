/**
 * Audio engine (offscreen document only).
 *
 * tab audio -> AudioWorklet (16 kHz PCM16) -> provider
 * provider audio -> resampler -> AudioWorklet ring buffer -> speakers
 * tab audio is also monitored so the viewer still hears the original video.
 */
import { AUDIO } from '../core/constants.js';
import { SilenceGate, StreamingResampler } from '../utils/audio-utils.js';

/**
 * Level of the tab audio kept under the dub in "dub only" mode.
 * Music and sound effects stay audible behind the translated voice.
 */
export const BACKGROUND_FLOOR = 0.3;

/**
 * Maximum dub audio kept waiting in the playback buffer. A larger backlog
 * makes the translation play late, so the oldest part is dropped instead.
 */
export const MAX_DELAY_MS = 700;

export class AudioEngine {
  constructor({ onPcm, onLevel, onPlaybackStats, onError }) {
    this.onPcm = onPcm || (() => {});
    this.onLevel = onLevel || (() => {});
    this.onPlaybackStats = onPlaybackStats || (() => {});
    this.onError = onError || (() => {});

    this.stream = null;
    this.captureCtx = null;
    this.playbackCtx = null;
    this.captureNode = null;
    this.captureWorklet = null;
    this.playbackNode = null;
    this.originalGain = null;
    this.dubGain = null;
    this.settings = null;
    this.gate = new SilenceGate();
    this.resampler = null;
    this.playbackRate = AUDIO.DEFAULT_OUTPUT_RATE;
    this.running = false;
    this.sentChunks = 0;
    this.skippedChunks = 0;
  }

  async start(streamId, settings) {
    if (this.running) await this.stop();
    this.settings = settings;
    this.#configureGate(settings);

    const constraints = {
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    };

    this.stream = await navigator.mediaDevices.getUserMedia(constraints);

    this.captureCtx = new AudioContext({ latencyHint: 'interactive' });
    await this.captureCtx.audioWorklet.addModule(chrome.runtime.getURL('audio/pcm-capture-worklet.js'));
    const source = this.captureCtx.createMediaStreamSource(this.stream);

    this.captureWorklet = new AudioWorkletNode(this.captureCtx, 'pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      processorOptions: {
        targetRate: AUDIO.MODEL_SAMPLE_RATE,
        chunkMs: settings.advanced.chunkMs,
      },
    });
    this.captureWorklet.port.onmessage = (event) => this.#handleCapture(event.data);

    this.originalGain = this.captureCtx.createGain();
    this.originalGain.gain.value = this.#originalGainValue(settings);
    source.connect(this.captureWorklet);
    source.connect(this.originalGain);
    this.originalGain.connect(this.captureCtx.destination);

    this.playbackCtx = new AudioContext({ latencyHint: 'interactive' });
    await this.playbackCtx.audioWorklet.addModule(chrome.runtime.getURL('audio/pcm-playback-worklet.js'));
    this.playbackNode = new AudioWorkletNode(this.playbackCtx, 'pcm-playback', {
      outputChannelCount: [1],
      processorOptions: {
        seconds: AUDIO.RING_BUFFER_SECONDS,
        jitterBufferMs: settings.audio.jitterBufferMs,
        // The user's dub speed must apply from the first word, not only after
        // the next settings change.
        rate: settings.audio.playbackRate,
        maxDelayMs: MAX_DELAY_MS,
      },
    });
    this.playbackNode.port.onmessage = (event) => {
      if (event.data && event.data.type === 'stats') {
        this.onPlaybackStats({
          bufferedMs: Math.round(event.data.bufferedMs),
          underruns: event.data.underruns,
          dropped: event.data.dropped,
          trimmedMs: Math.round(event.data.trimmedMs || 0),
        });
      }
    };
    this.dubGain = this.playbackCtx.createGain();
    this.dubGain.gain.value = this.#dubGainValue(settings);
    this.playbackNode.connect(this.dubGain);
    this.dubGain.connect(this.playbackCtx.destination);

    if (this.captureCtx.state === 'suspended') await this.captureCtx.resume();
    if (this.playbackCtx.state === 'suspended') await this.playbackCtx.resume();
    this.running = true;
    return {
      captureRate: this.captureCtx.sampleRate,
      playbackRate: this.playbackCtx.sampleRate,
    };
  }

  #configureGate(settings) {
    this.gate = new SilenceGate({
      threshold: settings.audio.skipSilence ? settings.audio.silenceThreshold : 0,
      holdMs: 700,
    });
  }

  #handleCapture(data) {
    if (!data || data.type !== 'chunk' || !this.running) return;
    const level = data.level || 0;
    this.onLevel(level);
    const now = Date.now();
    if (this.settings.audio.skipSilence && !this.gate.shouldSend(level, now)) {
      this.skippedChunks += 1;
      return;
    }
    this.sentChunks += 1;
    this.onPcm(data.pcm);
  }

  #originalGainValue(settings) {
    if (settings.audio.mode === 'original') return 1;
    if (settings.audio.mode === 'dub') {
      // Dub only: the original is muted unless the user keeps the background.
      if (settings.audio.keepBackground === false) return 0;
      return Math.max(settings.audio.originalVolume, BACKGROUND_FLOOR);
    }
    return settings.audio.originalVolume;
  }

  #dubGainValue(settings) {
    if (settings.audio.mode === 'original') return 0;
    return settings.audio.dubVolume;
  }

  playPcm(int16, sampleRate = AUDIO.DEFAULT_OUTPUT_RATE) {
    if (!this.running || !this.playbackNode || !this.playbackCtx) return;
    if (this.settings.audio.mode === 'original') return;

    if (!this.resampler || this.playbackRate !== sampleRate) {
      this.playbackRate = sampleRate;
      this.resampler = new StreamingResampler(sampleRate, this.playbackCtx.sampleRate);
    }
    const floats = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i += 1) floats[i] = int16[i] / 0x8000;
    const resampled = this.resampler.push(floats);
    if (!resampled.length) return;
    this.playbackNode.port.postMessage({ type: 'push', samples: resampled }, [resampled.buffer]);
  }

  clearPlayback() {
    this.resampler = null;
    this.playbackNode?.port.postMessage({ type: 'clear' });
  }

  applySettings(settings) {
    this.settings = settings;
    this.#configureGate(settings);
    // Each gain belongs to its own context, so each one needs its own clock.
    if (this.originalGain && this.captureCtx) {
      this.originalGain.gain.setTargetAtTime(
        this.#originalGainValue(settings),
        this.captureCtx.currentTime,
        0.05,
      );
    }
    if (this.dubGain && this.playbackCtx) {
      this.dubGain.gain.setTargetAtTime(
        this.#dubGainValue(settings),
        this.playbackCtx.currentTime,
        0.05,
      );
    }
    this.playbackNode?.port.postMessage({
      type: 'config',
      jitterBufferMs: settings.audio.jitterBufferMs,
      rate: settings.audio.playbackRate,
      maxDelayMs: MAX_DELAY_MS,
    });
    this.captureWorklet?.port.postMessage({
      type: 'config',
      chunkMs: settings.advanced.chunkMs,
    });
  }

  setPaused(paused) {
    if (!this.captureCtx || !this.playbackCtx) return;
    const action = paused ? 'suspend' : 'resume';
    this.captureCtx[action]();
    this.playbackCtx[action]();
  }

  async stop() {
    this.running = false;
    try {
      if (this.captureWorklet) this.captureWorklet.port.onmessage = null;
      if (this.stream) {
        for (const track of this.stream.getTracks()) track.stop();
      }
      if (this.captureCtx) await this.captureCtx.close();
      if (this.playbackCtx) await this.playbackCtx.close();
    } catch {
      // closing an already closed context is fine
    }
    this.stream = null;
    this.captureCtx = null;
    this.playbackCtx = null;
    this.captureWorklet = null;
    this.playbackNode = null;
    this.originalGain = null;
    this.dubGain = null;
    this.resampler = null;
  }
}
