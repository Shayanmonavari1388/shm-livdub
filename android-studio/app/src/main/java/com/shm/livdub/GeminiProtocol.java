package com.shm.livdub;

import java.util.Iterator;
import org.json.JSONArray;
import org.json.JSONObject;

/** Gemini Live protocol messages, kept separate so they can be tested without a key. */
public final class GeminiProtocol {
  public static final String GEMINI_WS_URL =
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
  public static final String GEMINI_REST_BASE = "https://generativelanguage.googleapis.com";
  public static final String GEMINI_API_VERSION = "v1beta";

  private GeminiProtocol() {}

  public static String wsUrl(String apiKey) {
    return GEMINI_WS_URL + "?key=" + java.net.URLEncoder.encode(apiKey == null ? "" : apiKey);
  }

  public static String interpreterInstruction(String sourceLang, String targetLang) {
    String source = "auto".equals(sourceLang) ? "the speaker language detected automatically" : Settings.languageName(sourceLang);
    return "You are a simultaneous interpreter. Input language: " + source + ". "
        + "Output language: " + Settings.languageName(targetLang) + ". "
        + "Rules: translate everything you hear immediately into the output language. "
        + "Speak only the translation. Do not answer questions, do not greet, do not comment. "
        + "If the audio is music, noise or silence, output nothing. "
        + "Keep names, numbers and units unchanged. Keep the speaker tone.";
  }

  /** The first message after the socket opens. */
  public static JSONObject buildSetup(Settings settings, String modelId) {
    JSONObject setup = new JSONObject();
    try {
      setup.put("model", "models/" + modelId);
      JSONObject generation = new JSONObject();
      generation.put("responseModalities", new JSONArray().put("AUDIO"));
      if (Settings.MODEL_TRANSLATE.equals(settings.geminiModelType)) {
        JSONObject translation = new JSONObject();
        translation.put("targetLanguageCode", settings.targetLang);
        translation.put("echoTargetLanguage", false);
        generation.put("translationConfig", translation);
      } else {
        JSONObject instruction = new JSONObject();
        instruction.put("text", interpreterInstruction(settings.sourceLang, settings.targetLang));
        JSONObject part = new JSONObject();
        part.put("parts", new JSONArray().put(instruction));
        setup.put("systemInstruction", part);
        generation.put("temperature", 0.3);
      }
      setup.put("generationConfig", generation);
      setup.put("inputAudioTranscription", new JSONObject());
      setup.put("outputAudioTranscription", new JSONObject());

      JSONObject vad = new JSONObject();
      vad.put("disabled", false);
      vad.put("silenceDurationMs", 500);
      vad.put("prefixPaddingMs", 100);
      JSONObject realtime = new JSONObject();
      realtime.put("automaticActivityDetection", vad);
      setup.put("realtimeInputConfig", realtime);
      setup.put("sessionResumption", new JSONObject());
    } catch (Exception error) {
      // All values are plain strings and booleans, so this cannot happen.
    }
    return setup;
  }

  /**
   * The client message wrapper. The Live API rejects a bare setup object
   * ("Unknown name model"); it must be {"setup": {...}}.
   */
  public static JSONObject buildSetupMessage(Settings settings, String modelId) {
    JSONObject message = new JSONObject();
    try {
      message.put("setup", buildSetup(settings, modelId));
    } catch (Exception ignored) {
      // buildSetup already returns a plain object
    }
    return message;
  }

  public static String audioMessage(short[] pcm16) {
    try {
      JSONObject audio = new JSONObject();
      audio.put("data", AudioCodec.pcm16ToBase64(pcm16));
      audio.put("mimeType", "audio/pcm;rate=" + AudioCodec.INPUT_RATE);
      JSONObject realtime = new JSONObject();
      realtime.put("audio", audio);
      return new JSONObject().put("realtimeInput", realtime).toString();
    } catch (Exception error) {
      return "{}";
    }
  }

  /** One parsed server message. */
  public static final class Parsed {
    public boolean setupComplete;
    public boolean goAway;
    public boolean turnComplete;
    public boolean interrupted;
    public String error = "";
    public String audioBase64 = "";
    public int audioRate = 24000;
    public String inputText = "";
    public String outputText = "";
  }

  public static Parsed parse(String raw) {
    Parsed out = new Parsed();
    if (raw == null || raw.isEmpty()) return out;
    JSONObject json;
    try {
      json = new JSONObject(raw);
    } catch (Exception error) {
      return out;
    }
    if (json.has("setupComplete")) out.setupComplete = true;
    if (json.has("goAway")) out.goAway = true;
    JSONObject error = json.optJSONObject("error");
    if (error != null) out.error = error.optString("message", "gemini-error");

    JSONObject content = json.optJSONObject("serverContent");
    if (content == null) return out;
    out.interrupted = content.optBoolean("interrupted", false);
    out.turnComplete = content.optBoolean("turnComplete", false);
    JSONObject input = content.optJSONObject("inputTranscription");
    if (input != null && input.has("text")) out.inputText = input.optString("text", "");
    JSONObject output = content.optJSONObject("outputTranscription");
    if (output != null && output.has("text")) out.outputText = output.optString("text", "");

    JSONObject modelTurn = content.optJSONObject("modelTurn");
    JSONArray parts = modelTurn == null ? null : modelTurn.optJSONArray("parts");
    if (parts != null) {
      StringBuilder audio = new StringBuilder();
      String rate = "";
      for (int i = 0; i < parts.length(); i += 1) {
        JSONObject part = parts.optJSONObject(i);
        if (part == null) continue;
        JSONObject inline = part.optJSONObject("inlineData");
        if (inline == null) inline = part.optJSONObject("inline_data");
        if (inline == null) continue;
        String data = inline.optString("data", "");
        if (data.isEmpty()) continue;
        String mime = inline.optString("mimeType", inline.optString("mime_type", "audio/pcm;rate=24000"));
        if (rate.isEmpty()) {
          int marker = mime.indexOf("rate=");
          if (marker >= 0) {
            rate = mime.substring(marker + 5).replaceAll("[^0-9].*$", "");
          }
        }
        if (audio.length() == 0) {
          audio.append(data);
        } else {
          // Two audio parts in one message: join their PCM bytes.
          byte[] joined = concatBytes(AudioCodec.base64ToBytes(audio.toString()), AudioCodec.base64ToBytes(data));
          audio.setLength(0);
          audio.append(java.util.Base64.getEncoder().encodeToString(joined));
        }
      }
      if (audio.length() > 0) out.audioBase64 = audio.toString();
      if (!rate.isEmpty()) {
        try {
          out.audioRate = Integer.parseInt(rate);
        } catch (Exception ignored) {
          out.audioRate = 24000;
        }
      }
    }
    return out;
  }

  private static byte[] concatBytes(byte[] a, byte[] b) {
    byte[] out = new byte[a.length + b.length];
    System.arraycopy(a, 0, out, 0, a.length);
    System.arraycopy(b, 0, out, a.length, b.length);
    return out;
  }

  /** Pick a usable live model from the REST model list, or null. */
  public static String pickLiveModel(JSONArray models, String modelType) {
    if (models == null) return null;
    String[] preferred = Settings.MODEL_CONVERSATIONAL.equals(modelType)
        ? new String[]{"native-audio", "live"}
        : new String[]{"live-translate", "native-audio", "live"};
    for (String pattern : preferred) {
      for (int i = 0; i < models.length(); i += 1) {
        JSONObject model = models.optJSONObject(i);
        if (model == null) continue;
        String name = model.optString("name", "").replaceFirst("^models/", "");
        if (!name.contains(pattern)) continue;
        JSONArray methods = model.optJSONArray("supportedGenerationMethods");
        boolean live = false;
        if (methods != null) {
          for (int m = 0; m < methods.length(); m += 1) {
            if ("bidiGenerateContent".equals(methods.optString(m))) live = true;
          }
        }
        if (live) return name;
      }
    }
    return null;
  }
}
