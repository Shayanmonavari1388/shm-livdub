package com.shm.livdub;

import android.annotation.TargetApi;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.projection.MediaProjection;
import android.os.Build;

/**
 * Audio capture at 48 kHz, resampled to 16 kHz PCM16.
 *
 * "mic" records the microphone. "device" captures the sound other apps play
 * through AudioPlaybackCapture (Android 10+), so a video in another app can be
 * dubbed.
 */
public final class CaptureSource {
  public interface Sink {
    void onPcm16(short[] pcm);
  }

  private static final int CAPTURE_RATE = 48000;
  private static final int CHUNK_SAMPLES_48K = 2400; // 50 ms

  private AudioRecord record;
  private MediaProjection projection;
  private volatile boolean running = false;
  private Thread thread;

  public void startMic(Sink sink) throws Exception {
    start(null, sink);
  }

  @TargetApi(Build.VERSION_CODES.Q)
  public void startPlayback(MediaProjection activeProjection, Sink sink) throws Exception {
    this.projection = activeProjection;
    start(activeProjection, sink);
  }

  private void start(MediaProjection activeProjection, Sink sink) throws Exception {
    AudioFormat format = new AudioFormat.Builder()
        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setSampleRate(CAPTURE_RATE)
        .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
        .build();
    int minimum = AudioRecord.getMinBufferSize(CAPTURE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
    int bufferBytes = Math.max(minimum * 2, CAPTURE_RATE / 5 * 2);
    AudioRecord.Builder builder = new AudioRecord.Builder()
        .setAudioFormat(format)
        .setBufferSizeInBytes(bufferBytes);
    if (activeProjection == null) {
      builder.setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION);
    } else {
      AudioPlaybackCaptureConfiguration capture = new AudioPlaybackCaptureConfiguration.Builder(activeProjection)
          .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
          .addMatchingUsage(AudioAttributes.USAGE_GAME)
          .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
          .build();
      builder.setAudioPlaybackCaptureConfig(capture);
    }
    record = builder.build();
    if (record.getState() != AudioRecord.STATE_INITIALIZED) {
      record.release();
      record = null;
      throw new IllegalStateException("audio-record-not-initialized");
    }
    record.startRecording();
    running = true;
    thread = new Thread(() -> {
      short[] buffer = new short[CHUNK_SAMPLES_48K];
      while (running) {
        int read = record.read(buffer, 0, buffer.length);
        if (read > 0) {
          short[] pcm16 = AudioCodec.resampleTo16k(buffer, read, CAPTURE_RATE);
          if (pcm16.length > 0) sink.onPcm16(pcm16);
        } else if (read < 0) {
          break;
        }
      }
    }, "livdub-capture");
    thread.setDaemon(true);
    thread.start();
  }

  public void stop() {
    running = false;
    try {
      if (record != null) {
        record.stop();
        record.release();
      }
    } catch (Exception ignored) {
      // already stopped
    }
    record = null;
    try {
      if (projection != null) projection.stop();
    } catch (Exception ignored) {
      // already stopped
    }
    projection = null;
  }
}
