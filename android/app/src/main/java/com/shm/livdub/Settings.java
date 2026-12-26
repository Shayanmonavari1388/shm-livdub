package com.shm.livdub;

import java.net.URI;
import org.json.JSONObject;

/** App settings. Pure Java, so the same class is used by the phone and the host tests. */
public final class Settings {
  public static final String ENGINE_GEMINI = "gemini";
  public static final String ENGINE_LOCAL = "local";
  public static final String MODEL_TRANSLATE = "translate";
  public static final String MODEL_CONVERSATIONAL = "conversational";
  public static final String AUDIO_DEVICE = "device";
  public static final String AUDIO_MIC = "mic";
  public static final String[] LANGUAGES = {"fa", "en", "ar"};
  public static final String DEFAULT_RUNTIME_URL = "http://192.168.1.10:8747";

  public String engine = ENGINE_GEMINI;
  public String geminiKey = "";
  public String geminiModelType = MODEL_TRANSLATE;
  /** Empty means the default model of the type. */
  public String geminiModel = "";
  public String targetLang = "fa";
  public String sourceLang = "auto";
  public String audioSource = AUDIO_DEVICE;
  public String runtimeUrl = DEFAULT_RUNTIME_URL;
  public String runtimeToken = "";

  public static Settings fromJson(String text) {
    Settings out = new Settings();
    if (text == null || text.trim().isEmpty()) return normalize(out);
    try {
      JSONObject json = new JSONObject(text);
      out.engine = json.optString("engine", out.engine);
      out.geminiKey = json.optString("geminiKey", "");
      out.geminiModelType = json.optString("geminiModelType", out.geminiModelType);
      out.geminiModel = json.optString("geminiModel", "");
      out.targetLang = json.optString("targetLang", out.targetLang);
      out.sourceLang = json.optString("sourceLang", out.sourceLang);
      out.audioSource = json.optString("audioSource", out.audioSource);
      out.runtimeUrl = json.optString("runtimeUrl", out.runtimeUrl);
      out.runtimeToken = json.optString("runtimeToken", "");
    } catch (Exception ignored) {
      // A broken settings string falls back to the safe defaults below.
    }
    return normalize(out);
  }

  public String toJson() {
    try {
      JSONObject json = new JSONObject();
      json.put("engine", engine);
      json.put("geminiKey", geminiKey);
      json.put("geminiModelType", geminiModelType);
      json.put("geminiModel", geminiModel);
      json.put("targetLang", targetLang);
      json.put("sourceLang", sourceLang);
      json.put("audioSource", audioSource);
      json.put("runtimeUrl", runtimeUrl);
      json.put("runtimeToken", runtimeToken);
      return json.toString();
    } catch (Exception error) {
      return "{}";
    }
  }

  public static Settings normalize(Settings value) {
    Settings out = value == null ? new Settings() : value;
    out.engine = ENGINE_LOCAL.equals(out.engine) ? ENGINE_LOCAL : ENGINE_GEMINI;
    out.geminiModelType = MODEL_CONVERSATIONAL.equals(out.geminiModelType) ? MODEL_CONVERSATIONAL : MODEL_TRANSLATE;
    out.audioSource = AUDIO_MIC.equals(out.audioSource) ? AUDIO_MIC : AUDIO_DEVICE;
    out.targetLang = oneOf(out.targetLang, LANGUAGES, "fa");
    out.sourceLang = "auto".equals(out.sourceLang) ? "auto" : oneOf(out.sourceLang, LANGUAGES, "auto");
    out.geminiKey = clean(out.geminiKey);
    out.geminiModel = clean(out.geminiModel);
    out.runtimeToken = clean(out.runtimeToken);
    out.runtimeUrl = normalizeRuntimeUrl(out.runtimeUrl);
    return out;
  }

  private static String oneOf(String value, String[] allowed, String fallback) {
    for (String item : allowed) {
      if (item.equals(value)) return value;
    }
    return fallback;
  }

  private static String clean(String value) {
    String text = value == null ? "" : value.trim();
    return text.length() > 512 ? text.substring(0, 512) : text;
  }

  /** A laptop address such as http://192.168.1.10:8747, or "" when unusable. */
  public static String normalizeRuntimeUrl(String value) {
    String text = value == null ? "" : value.trim();
    if (text.isEmpty()) return "";
    if (!text.contains("://")) text = "http://" + text;
    while (text.endsWith("/")) text = text.substring(0, text.length() - 1);
    try {
      URI uri = new URI(text);
      String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
      if ((!scheme.equals("http") && !scheme.equals("https")) || uri.getHost() == null || uri.getHost().isEmpty()) {
        return "";
      }
      return text;
    } catch (Exception error) {
      return "";
    }
  }

  public static String defaultModel(String modelType) {
    return MODEL_CONVERSATIONAL.equals(modelType)
        ? "gemini-2.5-flash-native-audio-preview-09-2025"
        : "gemini-3.5-live-translate-preview";
  }

  public String selectedModel() {
    return geminiModel == null || geminiModel.isEmpty() ? defaultModel(geminiModelType) : geminiModel;
  }

  /** English name used in the Gemini prompt. */
  public static String languageName(String code) {
    if ("fa".equals(code)) return "Persian (Farsi)";
    if ("en".equals(code)) return "English";
    if ("ar".equals(code)) return "Arabic";
    return code == null || code.isEmpty() ? "Persian (Farsi)" : code;
  }

  /** Persian label for the UI. */
  public static String languageLabelFa(String code) {
    if ("en".equals(code)) return "انگلیسی";
    if ("ar".equals(code)) return "عربی";
    return "فارسی";
  }
}
