package com.shm.livdub;

import java.util.Base64;

/** PCM16 little-endian helpers. Pure Java for host tests. */
public final class AudioCodec {
  public static final int INPUT_RATE = 16000;

  private AudioCodec() {}

  public static byte[] pcm16ToBytes(short[] pcm) {
    return pcm16ToBytes(pcm, pcm.length);
  }

  public static byte[] pcm16ToBytes(short[] pcm, int length) {
    int count = Math.max(0, Math.min(length, pcm.length));
    byte[] out = new byte[count * 2];
    for (int i = 0; i < count; i += 1) {
      int value = pcm[i];
      out[i * 2] = (byte) (value & 0xff);
      out[i * 2 + 1] = (byte) ((value >> 8) & 0xff);
    }
    return out;
  }

  public static short[] bytesToPcm16(byte[] bytes) {
    int count = bytes.length / 2;
    short[] out = new short[count];
    for (int i = 0; i < count; i += 1) {
      int lo = bytes[i * 2] & 0xff;
      int hi = bytes[i * 2 + 1];
      out[i] = (short) ((hi << 8) | lo);
    }
    return out;
  }

  public static String pcm16ToBase64(short[] pcm) {
    return pcm16ToBase64(pcm, pcm.length);
  }

  public static String pcm16ToBase64(short[] pcm, int length) {
    return Base64.getEncoder().encodeToString(pcm16ToBytes(pcm, length));
  }

  public static short[] base64ToPcm16(String base64) {
    if (base64 == null || base64.isEmpty()) return new short[0];
    return bytesToPcm16(Base64.getDecoder().decode(base64));
  }

  public static byte[] base64ToBytes(String base64) {
    if (base64 == null || base64.isEmpty()) return new byte[0];
    return Base64.getDecoder().decode(base64);
  }

  /** Linear resample of PCM16 mono from any rate to 16 kHz. */
  public static short[] resampleTo16k(short[] input, int length, int inputRate) {
    int count = Math.max(0, Math.min(length, input.length));
    if (count == 0) return new short[0];
    if (inputRate == INPUT_RATE) {
      short[] same = new short[count];
      System.arraycopy(input, 0, same, 0, count);
      return same;
    }
    int outCount = (int) Math.round(count * (double) INPUT_RATE / inputRate);
    if (outCount <= 0) return new short[0];
    short[] out = new short[outCount];
    double step = (double) inputRate / INPUT_RATE;
    for (int i = 0; i < outCount; i += 1) {
      double pos = i * step;
      int index = (int) pos;
      if (index >= count - 1) {
        out[i] = input[count - 1];
        continue;
      }
      double frac = pos - index;
      double value = input[index] * (1.0 - frac) + input[index + 1] * frac;
      long rounded = Math.round(value);
      if (rounded > Short.MAX_VALUE) rounded = Short.MAX_VALUE;
      if (rounded < Short.MIN_VALUE) rounded = Short.MIN_VALUE;
      out[i] = (short) rounded;
    }
    return out;
  }

  /** Root mean square level, 0..1, used to skip silence. */
  public static double rms(short[] pcm, int length) {
    int count = Math.max(0, Math.min(length, pcm.length));
    if (count == 0) return 0;
    double sum = 0;
    for (int i = 0; i < count; i += 1) {
      double value = pcm[i] / 32768.0;
      sum += value * value;
    }
    return Math.sqrt(sum / count);
  }

  public static short[] concat(short[] first, int firstLength, short[] second, int secondLength) {
    int a = Math.max(0, Math.min(firstLength, first.length));
    int b = Math.max(0, Math.min(secondLength, second.length));
    short[] out = new short[a + b];
    System.arraycopy(first, 0, out, 0, a);
    System.arraycopy(second, 0, out, a, b);
    return out;
  }
}
