package com.shm.livdub;

import java.io.IOException;
import org.json.JSONObject;

/**
 * Gemini Live speech-to-speech dubbing session.
 *
 * Streams 16 kHz PCM16 audio over the Gemini Live WebSocket and plays back the
 * translated audio the model returns. Pure Java; no Android classes here.
 */
public final class GeminiLiveClient {
  public interface Callback {
    void onStatus(String state, String message);
    void onAudio(short[] pcm, int sampleRate);
    void onSubtitle(String stream, String text, boolean done);
    void onError(String message);
    void onInterrupted();
  }

  private static final int PENDING_MAX_SAMPLES = 32000; // two seconds at 16 kHz

  private final Settings settings;
  private final String modelId;
  private final Callback callback;
  private final String wsUrl;
  private WebSocketClient socket;
  private boolean live = false;
  private boolean stopped = false;
  private byte[] pending = new byte[0];
  private final StringBuilder sourceText = new StringBuilder();
  private final StringBuilder targetText = new StringBuilder();

  public GeminiLiveClient(Settings settings, String modelId, Callback callback) {
    this(settings, modelId, null, callback);
  }

  /** wsUrl is only for tests; null means the real Gemini Live endpoint. */
  public GeminiLiveClient(Settings settings, String modelId, String wsUrl, Callback callback) {
    this.settings = Settings.normalize(settings);
    this.modelId = modelId == null || modelId.isEmpty() ? settings.selectedModel() : modelId;
    this.callback = callback;
    this.wsUrl = wsUrl == null ? GeminiProtocol.wsUrl(this.settings.geminiKey) : wsUrl;
  }

  public boolean isLive() {
    return live;
  }

  public void connect() throws IOException {
    socket = new WebSocketClient(wsUrl, new WebSocketClient.Listener() {
      @Override
      public void onOpen() {
        callback.onStatus("connecting", "setup");
        JSONObject setup = GeminiProtocol.buildSetupMessage(settings, modelId);
        if (!socket.sendText(setup.toString())) {
          callback.onError("setup-send-failed");
        }
      }

      @Override
      public void onText(String text) {
        handleMessage(text);
      }

      @Override
      public void onBinary(byte[] data) {
        handleMessage(new String(data, java.nio.charset.StandardCharsets.UTF_8));
      }

      @Override
      public void onClose(int code, String reason) {
        live = false;
        if (!stopped) {
          String detail = reason == null || reason.isEmpty() ? "" : " " + reason;
          callback.onStatus("closed", "socket-closed:" + code + detail);
          callback.onError("socket-closed:" + code + detail);
        }
      }

      @Override
      public void onError(Exception error) {
        if (!stopped) callback.onError("socket:" + error.getMessage());
      }
    }, 15000);
    socket.connect();
    socket.startReader();
  }

  /** Send one 16 kHz PCM16 chunk. Audio before setup completes is kept for up to 2 s. */
  public synchronized void sendAudio(short[] pcm) {
    if (stopped || pcm == null || pcm.length == 0) return;
    if (!live) {
      byte[] chunk = AudioCodec.pcm16ToBytes(pcm);
      byte[] joined = new byte[pending.length + chunk.length];
      System.arraycopy(pending, 0, joined, 0, pending.length);
      System.arraycopy(chunk, 0, joined, pending.length, chunk.length);
      int maxBytes = PENDING_MAX_SAMPLES * 2;
      if (joined.length > maxBytes) {
        byte[] trimmed = new byte[maxBytes];
        System.arraycopy(joined, joined.length - maxBytes, trimmed, 0, maxBytes);
        joined = trimmed;
      }
      pending = joined;
      return;
    }
    if (socket != null) socket.sendText(GeminiProtocol.audioMessage(pcm));
  }

  public synchronized void stop() {
    if (stopped) return;
    stopped = true;
    live = false;
    callback.onStatus("stopped", "client-stop");
    if (socket != null) socket.close(1000, "client-stop");
  }

  private synchronized void handleMessage(String text) {
    GeminiProtocol.Parsed message = GeminiProtocol.parse(text);
    if (!message.error.isEmpty()) {
      callback.onError(message.error);
      return;
    }
    if (message.setupComplete && !live) {
      live = true;
      callback.onStatus("live", modelId);
      flushPending();
    }
    if (message.interrupted) {
      callback.onInterrupted();
      // The old turn is cut off; close its subtitle lines so the next words
      // do not get appended to the interrupted sentence.
      if (sourceText.length() > 0) {
        callback.onSubtitle("source", sourceText.toString(), true);
        sourceText.setLength(0);
      }
      if (targetText.length() > 0) {
        callback.onSubtitle("target", targetText.toString(), true);
        targetText.setLength(0);
      }
    }
    if (message.audioBase64 != null && !message.audioBase64.isEmpty()) {
      callback.onAudio(AudioCodec.base64ToPcm16(message.audioBase64), message.audioRate);
    }
    if (message.inputText != null && !message.inputText.isEmpty()) {
      sourceText.append(message.inputText);
      callback.onSubtitle("source", sourceText.toString(), false);
    }
    if (message.outputText != null && !message.outputText.isEmpty()) {
      targetText.append(message.outputText);
      callback.onSubtitle("target", targetText.toString(), false);
    }
    if (message.turnComplete) {
      if (sourceText.length() > 0) {
        callback.onSubtitle("source", sourceText.toString(), true);
        sourceText.setLength(0);
      }
      if (targetText.length() > 0) {
        callback.onSubtitle("target", targetText.toString(), true);
        targetText.setLength(0);
      }
    }
    if (message.goAway) {
      callback.onStatus("ending", "goAway");
    }
  }

  private void flushPending() {
    if (pending.length < 2 || socket == null) return;
    short[] pcm = AudioCodec.bytesToPcm16(pending);
    pending = new byte[0];
    socket.sendText(GeminiProtocol.audioMessage(pcm));
  }
}
