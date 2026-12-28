package com.shm.livdub;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Minimal RFC 6455 WebSocket client (ws:// and wss://).
 *
 * Only what the Gemini Live API needs: text frames, ping/pong, close and
 * fragmented messages. Pure Java, so a desktop JVM can test it.
 */
public final class WebSocketClient {
  public interface Listener {
    void onOpen();
    void onText(String text);
    void onBinary(byte[] data);
    void onClose(int code, String reason);
    void onError(Exception error);
  }

  private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  private static final int MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

  private final URI uri;
  private final Listener listener;
  private final int connectTimeoutMs;
  private final Object writeLock = new Object();
  private final SecureRandom random = new SecureRandom();
  private Socket socket;
  private InputStream input;
  private OutputStream output;
  private volatile boolean open = false;
  private volatile boolean closeSent = false;

  public WebSocketClient(String url, Listener listener, int connectTimeoutMs) {
    this.uri = URI.create(url);
    this.listener = listener;
    this.connectTimeoutMs = connectTimeoutMs <= 0 ? 10000 : connectTimeoutMs;
  }

  public boolean isOpen() {
    return open;
  }

  /** Open the socket and finish the HTTP upgrade handshake. */
  public void connect() throws IOException {
    String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
    boolean tls = scheme.equals("wss") || scheme.equals("https");
    if (!tls && !scheme.equals("ws") && !scheme.equals("http")) {
      throw new IOException("unsupported-scheme:" + scheme);
    }
    String host = uri.getHost();
    if (host == null || host.isEmpty()) throw new IOException("missing-host");
    int port = uri.getPort() > 0 ? uri.getPort() : (tls ? 443 : 80);
    String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
    if (uri.getRawQuery() != null) path += "?" + uri.getRawQuery();

    Socket raw = new Socket();
    raw.connect(new InetSocketAddress(host, port), connectTimeoutMs);
    raw.setSoTimeout(connectTimeoutMs);
    Socket active = raw;
    if (tls) {
      SSLSocket ssl = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(raw, host, port, true);
      ssl.startHandshake();
      active = ssl;
    }

    String key = Base64.getEncoder().encodeToString(randomBytes(16));
    String hostHeader = uri.getPort() > 0 ? host + ":" + port : host;
    String request =
        "GET " + path + " HTTP/1.1\r\n"
            + "Host: " + hostHeader + "\r\n"
            + "Upgrade: websocket\r\n"
            + "Connection: Upgrade\r\n"
            + "Sec-WebSocket-Key: " + key + "\r\n"
            + "Sec-WebSocket-Version: 13\r\n"
            + "\r\n";
    OutputStream out = active.getOutputStream();
    out.write(request.getBytes(StandardCharsets.UTF_8));
    out.flush();

    InputStream in = new BufferedInputStream(active.getInputStream());
    String headers = readHeaders(in);
    String statusLine = headers.split("\r\n")[0];
    if (!statusLine.contains(" 101")) {
      active.close();
      throw new IOException("handshake-failed:" + statusLine.trim());
    }
    String expected = Base64.getEncoder().encodeToString(sha1((key + GUID).getBytes(StandardCharsets.UTF_8)));
    String accept = headerValue(headers, "sec-websocket-accept");
    if (accept == null || !accept.trim().equals(expected)) {
      active.close();
      throw new IOException("handshake-bad-accept");
    }
    active.setSoTimeout(0);
    this.socket = active;
    this.input = in;
    this.output = out;
    this.open = true;
    listener.onOpen();
  }

  /** Start a background reader thread after connect(). */
  public Thread startReader() {
    Thread thread = new Thread(() -> {
      try {
        readLoop();
      } catch (Exception error) {
        if (open) listener.onError(error);
        close(1006, "socket-error");
      }
    }, "livdub-ws-reader");
    thread.setDaemon(true);
    thread.start();
    return thread;
  }

  public boolean sendText(String text) {
    if (!open) return false;
    return sendFrame((byte) 0x1, text.getBytes(StandardCharsets.UTF_8));
  }

  public void close(int code, String reason) {
    boolean wasOpen = open;
    if (open && !closeSent) {
      closeSent = true;
      try {
        byte[] reasonBytes = reason == null ? new byte[0] : reason.getBytes(StandardCharsets.UTF_8);
        byte[] payload = new byte[2 + reasonBytes.length];
        payload[0] = (byte) ((code >> 8) & 0xff);
        payload[1] = (byte) (code & 0xff);
        System.arraycopy(reasonBytes, 0, payload, 2, reasonBytes.length);
        sendFrame((byte) 0x8, payload);
      } catch (Exception ignored) {
        // the peer may already be gone
      }
    }
    open = false;
    try {
      if (socket != null) socket.close();
    } catch (Exception ignored) {
      // closing anyway
    }
    if (wasOpen) listener.onClose(code, reason == null ? "" : reason);
  }

  /** Blocking read loop. Calls onText/onBinary/onClose. */
  public void readLoop() throws IOException {
    ByteArrayOutputStream fragments = new ByteArrayOutputStream();
    int fragmentOpcode = -1;
    while (open) {
      int first = input.read();
      if (first < 0) break;
      int second = input.read();
      if (second < 0) break;
      boolean fin = (first & 0x80) != 0;
      int opcode = first & 0x0f;
      boolean masked = (second & 0x80) != 0;
      long length = second & 0x7f;
      if (length == 126) {
        length = ((long) readByte() << 8) | readByte();
      } else if (length == 127) {
        length = 0;
        for (int i = 0; i < 8; i += 1) length = (length << 8) | readByte();
      }
      if (length < 0 || length > MAX_MESSAGE_BYTES) throw new IOException("frame-too-large");
      byte[] mask = null;
      if (masked) {
        mask = readFully(4);
      }
      byte[] payload = readFully((int) length);
      if (masked) {
        for (int i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
      }

      if (opcode == 0x9) { // ping
        sendFrame((byte) 0xa, payload);
        continue;
      }
      if (opcode == 0xa) continue; // pong
      if (opcode == 0x8) { // close
        int code = 1000;
        String reason = "";
        if (payload.length >= 2) {
          code = ((payload[0] & 0xff) << 8) | (payload[1] & 0xff);
          if (payload.length > 2) reason = new String(payload, 2, payload.length - 2, StandardCharsets.UTF_8);
        }
        if (open) close(code, reason);
        return;
      }
      if (opcode == 0x1 || opcode == 0x2) {
        fragments.reset();
        fragmentOpcode = opcode;
      } else if (opcode == 0x0) {
        if (fragmentOpcode < 0) throw new IOException("unexpected-continuation");
      } else {
        continue;
      }
      if (fragments.size() + payload.length > MAX_MESSAGE_BYTES) throw new IOException("message-too-large");
      fragments.write(payload);
      if (!fin) continue;
      byte[] message = fragments.toByteArray();
      fragments.reset();
      if (fragmentOpcode == 0x1) {
        listener.onText(new String(message, StandardCharsets.UTF_8));
      } else {
        listener.onBinary(message);
      }
      fragmentOpcode = -1;
    }
  }

  /* ----------------------------- helpers ----------------------------- */

  private int readByte() throws IOException {
    int value = input.read();
    if (value < 0) throw new IOException("unexpected-eof");
    return value;
  }

  private byte[] readFully(int length) throws IOException {
    byte[] out = new byte[length];
    int offset = 0;
    while (offset < length) {
      int read = input.read(out, offset, length - offset);
      if (read < 0) throw new IOException("unexpected-eof");
      offset += read;
    }
    return out;
  }

  private boolean sendFrame(byte opcode, byte[] payload) {
    synchronized (writeLock) {
      if (socket == null || socket.isClosed() || output == null) return false;
      if (opcode != 0x8 && !open) return false;
      try {
        ByteArrayOutputStream frame = new ByteArrayOutputStream(payload.length + 14);
        frame.write(0x80 | (opcode & 0x0f));
        int length = payload.length;
        if (length <= 125) {
          frame.write(0x80 | length);
        } else if (length <= 65535) {
          frame.write(0x80 | 126);
          frame.write((length >> 8) & 0xff);
          frame.write(length & 0xff);
        } else {
          frame.write(0x80 | 127);
          long longLength = length;
          for (int i = 7; i >= 0; i -= 1) frame.write((int) ((longLength >> (8 * i)) & 0xff));
        }
        byte[] mask = randomBytes(4);
        frame.write(mask, 0, 4);
        byte[] masked = new byte[length];
        for (int i = 0; i < length; i += 1) masked[i] = (byte) (payload[i] ^ mask[i % 4]);
        frame.write(masked, 0, masked.length);
        output.write(frame.toByteArray());
        output.flush();
        return true;
      } catch (IOException error) {
        return false;
      }
    }
  }

  private byte[] randomBytes(int count) {
    byte[] bytes = new byte[count];
    random.nextBytes(bytes);
    return bytes;
  }

  private static byte[] sha1(byte[] data) throws IOException {
    try {
      return MessageDigest.getInstance("SHA-1").digest(data);
    } catch (Exception error) {
      throw new IOException("sha1-unavailable");
    }
  }

  private static String readHeaders(InputStream in) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    int state = 0;
    while (true) {
      int value = in.read();
      if (value < 0) throw new IOException("handshake-eof");
      out.write(value);
      if (out.size() > 32768) throw new IOException("handshake-too-large");
      if (state == 0 && value == '\r') state = 1;
      else if (state == 1 && value == '\n') state = 2;
      else if (state == 2 && value == '\r') state = 3;
      else if (state == 3 && value == '\n') break;
      else state = 0;
    }
    return new String(out.toByteArray(), StandardCharsets.UTF_8);
  }

  private static String headerValue(String headers, String name) {
    String[] lines = headers.split("\r\n");
    for (int i = 1; i < lines.length; i += 1) {
      int colon = lines[i].indexOf(':');
      if (colon <= 0) continue;
      if (lines[i].substring(0, colon).trim().toLowerCase().equals(name)) {
        return lines[i].substring(colon + 1);
      }
    }
    return null;
  }
}
