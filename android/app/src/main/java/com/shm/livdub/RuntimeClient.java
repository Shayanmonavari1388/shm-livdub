package com.shm.livdub;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/**
 * Client for the Sh.M LiveDub Local Runtime on the user's computer.
 *
 * Every request carries the pairing token. The same class talks to the real
 * runtime over Wi-Fi and to a test server on the desktop JVM.
 */
public final class RuntimeClient {
  public static class ApiException extends IOException {
    public final int status;
    public final String code;

    public ApiException(String message, int status) {
      super(message);
      this.status = status;
      this.code = message;
    }
  }

  private final String baseUrl;
  private String token;

  public RuntimeClient(String baseUrl, String token) {
    String clean = baseUrl == null ? "" : baseUrl.trim();
    while (clean.endsWith("/")) clean = clean.substring(0, clean.length() - 1);
    this.baseUrl = clean;
    this.token = token == null ? "" : token.trim();
  }

  public String getToken() {
    return token;
  }

  public void setToken(String value) {
    this.token = value == null ? "" : value.trim();
  }

  public JSONObject health() throws IOException {
    return requestJson("/v1/health", "GET", null, null, 6000);
  }

  /** Trade the 6 digit code shown on the computer for a long token. */
  public JSONObject pair(String code) throws IOException {
    String body;
    try {
      body = new JSONObject().put("code", String.valueOf(code == null ? "" : code).trim()).toString();
    } catch (Exception error) {
      throw new IOException("json-error");
    }
    JSONObject answer = requestJson("/v1/pair", "POST", body.getBytes(StandardCharsets.UTF_8), "application/json", 10000);
    String fresh = answer.optString("token", "");
    if (!fresh.isEmpty()) token = fresh;
    return answer;
  }

  public JSONObject status() throws IOException {
    return requestJson("/v1/status", "GET", null, null, 12000);
  }

  /** One live segment: speech, translation and voice in one request. */
  public JSONObject processAudio(byte[] pcm16le, String source, String target, int timeoutMs) throws IOException {
    String path = "/v1/pipeline/audio?source=" + enc(source) + "&target=" + enc(target);
    return requestJson(path, "POST", pcm16le, "application/octet-stream", timeoutMs <= 0 ? 180000 : timeoutMs);
  }

  /** Upload a video for offline dubbing with the models installed on the computer. */
  public JSONObject uploadVideo(InputStream stream, long length, String name, String mode, String source, String target) throws IOException {
    String path = "/v1/video/dub?name=" + enc(name) + "&mode=" + enc(mode) + "&source=" + enc(source) + "&target=" + enc(target);
    HttpURLConnection connection = open(path, "POST", 180000);
    connection.setRequestProperty("Content-Type", "application/octet-stream");
    connection.setDoOutput(true);
    if (length > 0) connection.setFixedLengthStreamingMode(length);
    else connection.setChunkedStreamingMode(65536);
    try (OutputStream out = connection.getOutputStream()) {
      copy(stream, out);
    }
    return readAnswer(connection);
  }

  public JSONObject job(String id) throws IOException {
    return requestJson("/v1/jobs/" + enc(id), "GET", null, null, 12000);
  }

  public JSONObject cancelJob(String id) throws IOException {
    return requestJson("/v1/jobs/" + enc(id), "DELETE", null, null, 12000);
  }

  /** Download one dubbed video or subtitle file from the computer. */
  public void downloadOutput(String name, OutputStream out) throws IOException {
    HttpURLConnection connection = open("/v1/video/output?name=" + enc(name), "GET", 120000);
    int status = connection.getResponseCode();
    if (status < 200 || status >= 300) {
      String body = readText(connection.getErrorStream());
      connection.disconnect();
      throw new ApiException(errorFrom(body, status), status);
    }
    try (InputStream in = connection.getInputStream()) {
      copy(in, out);
    } finally {
      connection.disconnect();
    }
  }

  /* ----------------------------- helpers ----------------------------- */

  public static String enc(String value) {
    try {
      return URLEncoder.encode(value == null ? "" : value, "UTF-8").replace("+", "%20");
    } catch (Exception error) {
      return "";
    }
  }

  private HttpURLConnection open(String path, String method, int readTimeoutMs) throws IOException {
    if (baseUrl.isEmpty()) throw new ApiException("runtime-url-missing", 0);
    HttpURLConnection connection = (HttpURLConnection) new URL(baseUrl + path).openConnection();
    connection.setConnectTimeout(8000);
    connection.setReadTimeout(readTimeoutMs);
    connection.setRequestMethod(method);
    connection.setRequestProperty("Accept", "application/json");
    if (!token.isEmpty()) connection.setRequestProperty("x-livdub-token", token);
    return connection;
  }

  private JSONObject requestJson(String path, String method, byte[] body, String contentType, int readTimeoutMs) throws IOException {
    HttpURLConnection connection = open(path, method, readTimeoutMs);
    if (body != null) {
      connection.setRequestProperty("Content-Type", contentType == null ? "application/json" : contentType);
      connection.setDoOutput(true);
      // No streaming mode here: HttpURLConnection drops the JSON error body of
      // a 401 response (bad pairing code / bad token) when streaming is on.
      try (OutputStream out = connection.getOutputStream()) {
        out.write(body);
      }
    }
    return readAnswer(connection);
  }

  private JSONObject readAnswer(HttpURLConnection connection) throws IOException {
    int status;
    try {
      status = connection.getResponseCode();
    } catch (IOException error) {
      connection.disconnect();
      throw new ApiException("runtime-offline:" + error.getMessage(), 0);
    }
    InputStream stream = status >= 200 && status < 300 ? connection.getInputStream() : connection.getErrorStream();
    String body = readText(stream);
    connection.disconnect();
    if (status < 200 || status >= 300) throw new ApiException(errorFrom(body, status), status);
    if (body.isEmpty()) return new JSONObject();
    JSONObject answer;
    try {
      answer = new JSONObject(body);
    } catch (Exception error) {
      throw new ApiException("bad-json", status);
    }
    if (answer.has("ok") && !answer.optBoolean("ok", true)) {
      throw new ApiException(answer.optString("error", "runtime-error"), status);
    }
    return answer;
  }

  private static String errorFrom(String body, int status) {
    try {
      JSONObject parsed = new JSONObject(body == null ? "" : body);
      String error = parsed.optString("error", "");
      if (!error.isEmpty()) return error;
    } catch (Exception ignored) {
      // plain text or empty body
    }
    return "HTTP " + status;
  }

  private static String readText(InputStream stream) throws IOException {
    if (stream == null) return "";
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    copy(stream, out);
    return out.toString("UTF-8");
  }

  private static void copy(InputStream in, OutputStream out) throws IOException {
    byte[] buffer = new byte[65536];
    int read;
    while ((read = in.read(buffer)) >= 0) {
      if (read > 0) out.write(buffer, 0, read);
    }
    out.flush();
  }
}
