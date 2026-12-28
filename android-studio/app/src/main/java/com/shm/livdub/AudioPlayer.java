package com.shm.livdub;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;

/** Streaming PCM16 playback for the translated voice. */
public final class AudioPlayer {
  private AudioTrack track;
  private int rate = 0;

  public synchronized void write(short[] pcm, int sampleRate) {
    if (pcm == null || pcm.length == 0) return;
    int safeRate = sampleRate > 8000 && sampleRate < 96000 ? sampleRate : 24000;
    if (track == null || rate != safeRate) {
      release();
      int minimum = AudioTrack.getMinBufferSize(safeRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
      int bufferBytes = Math.max(minimum * 2, safeRate / 2 * 2);
      track = new AudioTrack.Builder()
          .setAudioAttributes(new AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_MEDIA)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build())
          .setAudioFormat(new AudioFormat.Builder()
              .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
              .setSampleRate(safeRate)
              .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
              .build())
          .setBufferSizeInBytes(bufferBytes)
          .setTransferMode(AudioTrack.MODE_STREAM)
          .build();
      rate = safeRate;
      track.play();
    }
    track.write(pcm, 0, pcm.length);
  }

  /** Drop audio that was queued before the model was interrupted. */
  public synchronized void flush() {
    if (track == null) return;
    try {
      track.pause();
      track.flush();
      track.play();
    } catch (Exception ignored) {
      // the track may be in an odd state on some devices
    }
  }

  public synchronized void release() {
    if (track != null) {
      try {
        track.stop();
        track.release();
      } catch (Exception ignored) {
        // releasing anyway
      }
      track = null;
    }
    rate = 0;
  }
}
