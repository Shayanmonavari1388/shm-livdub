package com.shm.livdub;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/** Gemini REST call that checks a key with the real model list. */
public final class GeminiRest {
  public static class ApiException extends IOException {
    public final int status;

    public ApiException(String message, int status) {
      super(message);
      this.status = status;
    }
  }

  private GeminiRest() {}

  public static JSONObject testKey(String apiKey) throws IOException {
    String key = apiKey == null ? "" : apiKey.trim();
    if (key.isEmpty()) throw new ApiException("missing-key", 0);
    JSONArray models = new JSONArray();
    String pageToken = "";
    for (int page = 0; page < 5; page += 1) {
      String url = GeminiProtocol.GEMINI_REST_BASE + "/" + GeminiProtocol.GEMINI_API_VERSION + "/models?pageSize=1000&key="
          + URLEncoder.encode(key, "UTF-8")
          + (pageToken.isEmpty() ? "" : "&pageToken=" + URLEncoder.encode(pageToken, "UTF-8"));
      JSONObject answer = getJson(url);
      JSONArray list = answer.optJSONArray("models");
      if (list != null) {
        for (int i = 0; i < list.length(); i += 1) models.put(list.opt(i));
      }
      pageToken = answer.optString("nextPageToken", "");
      if (pageToken.isEmpty()) break;
    }
    try {
      JSONObject result = new JSONObject();
      result.put("ok", true);
      result.put("count", models.length());
      String translateModel = GeminiProtocol.pickLiveModel(models, Settings.MODEL_TRANSLATE);
      String conversationalModel = GeminiProtocol.pickLiveModel(models, Settings.MODEL_CONVERSATIONAL);
      result.put("translateModel", translateModel == null ? JSONObject.NULL : translateModel);
      result.put("conversationalModel", conversationalModel == null ? JSONObject.NULL : conversationalModel);
      return result;
    } catch (Exception error) {
      throw new IOException("json-error");
    }
  }

  private static JSONObject getJson(String url) throws IOException {
    HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
    connection.setConnectTimeout(9000);
    connection.setReadTimeout(20000);
    connection.setRequestMethod("GET");
    connection.setRequestProperty("Accept", "application/json");
    int status = connection.getResponseCode();
    InputStream stream = status >= 200 && status < 300 ? connection.getInputStream() : connection.getErrorStream();
    String body = readText(stream);
    connection.disconnect();
    if (status < 200 || status >= 300) {
      String message = "HTTP " + status;
      try {
        JSONObject parsed = new JSONObject(body);
        JSONObject error = parsed.optJSONObject("error");
        if (error != null) message = error.optString("message", message);
      } catch (Exception ignored) {
        if (!body.isEmpty()) message = body.length() > 200 ? body.substring(0, 200) : body;
      }
      throw new ApiException(message, status);
    }
    try {
      return new JSONObject(body);
    } catch (Exception error) {
      throw new IOException("bad-json");
    }
  }

  private static String readText(InputStream stream) throws IOException {
    if (stream == null) return "";
    StringBuilder out = new StringBuilder();
    try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
      String line;
      while ((line = reader.readLine()) != null) out.append(line);
    }
    return out.toString();
  }
}
