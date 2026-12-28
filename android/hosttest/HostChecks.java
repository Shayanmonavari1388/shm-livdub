import com.shm.livdub.AudioCodec;
import com.shm.livdub.GeminiLiveClient;
import com.shm.livdub.GeminiProtocol;
import com.shm.livdub.GeminiRest;
import com.shm.livdub.RuntimeClient;
import com.shm.livdub.Settings;
import com.shm.livdub.WebSocketClient;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Desktop JVM checks for the pure-Java Android core classes.
 *
 * The Android app uses the same classes. Node tests run this program against
 * local test servers and the real local runtime on this machine.
 */
public final class HostChecks {
  public static void main(String[] args) throws Exception {
    String mode = args.length > 0 ? args[0] : "selftest";
    if ("selftest".equals(mode)) selftest();
    else if ("echo".equals(mode)) echo(args[1]);
    else if ("gemini".equals(mode)) gemini(args);
    else if ("localdub".equals(mode)) localdub(args[1], args[2]);
    else if ("runtime".equals(mode)) runtime(args[1], args[2]);
    else if ("geminitest".equals(mode)) geminiTest(args[1]);
    else if ("locallive".equals(mode)) localLive(args);
    else if ("videodub".equals(mode)) videoDub(args);
    else if ("geminifile".equals(mode)) geminiFile(args);
    else throw new IllegalArgumentException("unknown-mode:" + mode);
    System.out.println("OK " + mode);
  }

  private static void check(boolean condition, String message) {
    if (!condition) throw new AssertionError(message);
  }

  /* --------------------------- pure checks -------------------------- */

  private static void selftest() {
    Settings defaults = Settings.fromJson(null);
    check(Settings.ENGINE_GEMINI.equals(defaults.engine), "default engine");
    check(Settings.DEFAULT_RUNTIME_URL.equals(defaults.runtimeUrl), "default runtime url");
    check("fa".equals(defaults.targetLang), "default target");
    check("auto".equals(defaults.sourceLang), "default source");
    check(Settings.AUDIO_DEVICE.equals(defaults.audioSource), "default audio source");

    check("http://192.168.1.10:8747".equals(Settings.normalizeRuntimeUrl("192.168.1.10:8747/")), "url without scheme");
    check("http://192.168.1.10:8747".equals(Settings.normalizeRuntimeUrl("http://192.168.1.10:8747//")), "trailing slash");
    check("".equals(Settings.normalizeRuntimeUrl("ftp://192.168.1.10")), "bad scheme");
    check("".equals(Settings.normalizeRuntimeUrl("not a url")), "bad url");

    Settings parsed = Settings.fromJson("{\"engine\":\"local\",\"runtimeUrl\":\"http://192.168.1.7:8747\",\"geminiKey\":\"  key-123  \",\"targetLang\":\"xx\",\"audioSource\":\"magic\",\"geminiModelType\":\"bad\",\"sourceLang\":\"en\",\"runtimeToken\":\"tok\"}");
    check(Settings.ENGINE_LOCAL.equals(parsed.engine), "engine parsed");
    check("http://192.168.1.7:8747".equals(parsed.runtimeUrl), "url parsed");
    check("key-123".equals(parsed.geminiKey), "key trimmed");
    check("fa".equals(parsed.targetLang), "bad target falls back");
    check(Settings.AUDIO_DEVICE.equals(parsed.audioSource), "bad audio falls back");
    check(Settings.MODEL_TRANSLATE.equals(parsed.geminiModelType), "bad model type falls back");
    check("en".equals(parsed.sourceLang), "source kept");
    Settings roundTrip = Settings.fromJson(parsed.toJson());
    check("tok".equals(roundTrip.runtimeToken), "token round trip");
    check(Settings.ENGINE_LOCAL.equals(roundTrip.engine), "engine round trip");

    String model = new Settings().selectedModel();
    check("gemini-3.5-live-translate-preview".equals(model), "default live translate model");
    Settings conv = new Settings();
    conv.geminiModelType = Settings.MODEL_CONVERSATIONAL;
    check("gemini-2.5-flash-native-audio-preview-09-2025".equals(conv.selectedModel()), "default conversational model");

    short[] pcm = {1, -1, 256, -256, Short.MAX_VALUE, Short.MIN_VALUE};
    byte[] bytes = AudioCodec.pcm16ToBytes(pcm);
    check(bytes.length == 12, "pcm bytes length");
    check(bytes[0] == 1 && bytes[1] == 0, "little endian low");
    check(bytes[3] == (byte) 0xff, "little endian high");
    short[] back = AudioCodec.bytesToPcm16(bytes);
    for (int i = 0; i < pcm.length; i += 1) check(back[i] == pcm[i], "pcm round trip " + i);
    check(AudioCodec.pcm16ToBase64(pcm).equals(Base64.getEncoder().encodeToString(bytes)), "base64 pcm");
    check(AudioCodec.base64ToPcm16("").length == 0, "empty base64");

    short[] constant = new short[4800];
    for (int i = 0; i < constant.length; i += 1) constant[i] = 1000;
    short[] down = AudioCodec.resampleTo16k(constant, constant.length, 48000);
    check(down.length == 1600, "48k to 16k length");
    check(down[0] == 1000 && down[1599] == 1000, "48k to 16k value");
    short[] same = AudioCodec.resampleTo16k(constant, 1600, 16000);
    check(same.length == 1600 && same[10] == 1000, "16k stays");
    check(AudioCodec.rms(new short[100], 100) == 0.0, "silent rms");
    short[] loud = {-32768, 32767, -32768, 32767};
    check(AudioCodec.rms(loud, loud.length) > 0.99, "loud rms");
    short[] joined = AudioCodec.concat(new short[]{1, 2}, 2, new short[]{3}, 1);
    check(joined.length == 3 && joined[2] == 3, "concat");

    JSONObject message = GeminiProtocol.buildSetupMessage(defaults, "gemini-3.5-live-translate-preview");
    JSONObject setup = message.optJSONObject("setup");
    check(setup != null, "setup wrapper");
    check("models/gemini-3.5-live-translate-preview".equals(setup.optString("model")), "setup model");
    JSONObject generation = setup.optJSONObject("generationConfig");
    check(generation != null && "AUDIO".equals(generation.optJSONArray("responseModalities").optString(0)), "response audio");
    JSONObject translation = generation.optJSONObject("translationConfig");
    check(translation != null && "fa".equals(translation.optString("targetLanguageCode")), "translation target");
    check(!translation.optBoolean("echoTargetLanguage", true), "no echo");
    check(setup.optJSONObject("inputAudioTranscription") != null, "input transcript");
    check(setup.optJSONObject("outputAudioTranscription") != null, "output transcript");
    check(setup.optJSONObject("sessionResumption") != null, "resumption");
    check(setup.optJSONObject("systemInstruction") == null, "translate model has no system instruction");
    JSONObject vad = setup.optJSONObject("realtimeInputConfig").optJSONObject("automaticActivityDetection");
    check(vad != null && vad.optInt("silenceDurationMs") == 500, "vad");
    check(setup.toString().contains("models/gemini-3.5-live-translate-preview"), "model string");

    JSONObject convSetup = GeminiProtocol.buildSetup(conv, "gemini-2.5-flash-native-audio-preview-09-2025");
    check(convSetup.optJSONObject("generationConfig").optJSONObject("translationConfig") == null, "conversational has no translationConfig");
    String instruction = convSetup.optJSONObject("systemInstruction").optJSONArray("parts").optJSONObject(0).optString("text");
    check(instruction.contains("Persian (Farsi)"), "interpreter target in prompt");

    String audioJson = GeminiProtocol.audioMessage(new short[]{1, 2, 3});
    JSONObject audioMsg = new JSONObject(audioJson);
    JSONObject audio = audioMsg.optJSONObject("realtimeInput").optJSONObject("audio");
    check(audio != null, "audio wrapper");
    check("audio/pcm;rate=16000".equals(audio.optString("mimeType")), "input mime");
    check(audio.optString("data").equals(AudioCodec.pcm16ToBase64(new short[]{1, 2, 3})), "audio base64");

    short[] reply = new short[]{100, -100, 200, -200};
    String replyB64 = AudioCodec.pcm16ToBase64(reply);
    String serverMessage = "{\"serverContent\":{\"modelTurn\":{\"parts\":[{\"inlineData\":{\"data\":\"" + replyB64 + "\",\"mimeType\":\"audio/pcm;rate=24000\"}}]},\"inputTranscription\":{\"text\":\"Hello\"},\"outputTranscription\":{\"text\":\"سلام\"},\"turnComplete\":true}}";
    GeminiProtocol.Parsed parsedMessage = GeminiProtocol.parse(serverMessage);
    check(parsedMessage.audioBase64.equals(replyB64), "audio parsed");
    check(parsedMessage.audioRate == 24000, "audio rate parsed");
    check("Hello".equals(parsedMessage.inputText), "input text parsed");
    check("سلام".equals(parsedMessage.outputText), "output text parsed");
    check(parsedMessage.turnComplete, "turn complete parsed");
    check(!parsedMessage.setupComplete, "no setup complete");
    check(GeminiProtocol.parse("{\"setupComplete\":{}}").setupComplete, "setup complete");
    check(GeminiProtocol.parse("{\"goAway\":{\"timeLeft\":\"5s\"}}").goAway, "goAway");
    check("bad key".equals(GeminiProtocol.parse("{\"error\":{\"message\":\"bad key\"}}").error), "error parsed");
    check(GeminiProtocol.parse("not json").audioBase64.isEmpty(), "bad json is empty");

    String twoParts = "{\"serverContent\":{\"modelTurn\":{\"parts\":["
        + "{\"inlineData\":{\"data\":\"" + AudioCodec.pcm16ToBase64(new short[]{1, 2}) + "\",\"mimeType\":\"audio/pcm;rate=24000\"}},"
        + "{\"inlineData\":{\"data\":\"" + AudioCodec.pcm16ToBase64(new short[]{3}) + "\",\"mimeType\":\"audio/pcm;rate=24000\"}}]}}}";
    GeminiProtocol.Parsed joinedParts = GeminiProtocol.parse(twoParts);
    check(AudioCodec.base64ToPcm16(joinedParts.audioBase64).length == 3, "two audio parts joined");

    JSONArray models = new JSONArray();
    models.put(new JSONObject().put("name", "models/gemini-2.5-flash").put("supportedGenerationMethods", new JSONArray().put("generateContent")));
    models.put(new JSONObject().put("name", "models/gemini-3.5-live-translate-preview").put("supportedGenerationMethods", new JSONArray().put("bidiGenerateContent")));
    models.put(new JSONObject().put("name", "models/gemini-2.5-flash-native-audio-preview-09-2025").put("supportedGenerationMethods", new JSONArray().put("bidiGenerateContent")));
    check("gemini-3.5-live-translate-preview".equals(GeminiProtocol.pickLiveModel(models, Settings.MODEL_TRANSLATE)), "pick translate model");
    check("gemini-2.5-flash-native-audio-preview-09-2025".equals(GeminiProtocol.pickLiveModel(models, Settings.MODEL_CONVERSATIONAL)), "pick conversational model");
    check(GeminiProtocol.pickLiveModel(new JSONArray(), Settings.MODEL_TRANSLATE) == null, "no live model");
    check(GeminiProtocol.wsUrl("a b").endsWith("?key=a+b"), "ws url encodes key");
  }

  /* ---------------------------- echo test --------------------------- */

  private static void echo(String url) throws Exception {
    CountDownLatch opened = new CountDownLatch(1);
    CountDownLatch got = new CountDownLatch(1);
    AtomicReference<String> textIn = new AtomicReference<>("");
    AtomicReference<String> failure = new AtomicReference<>("");
    final WebSocketClient[] holder = new WebSocketClient[1];
    holder[0] = new WebSocketClient(url, new WebSocketClient.Listener() {
      public void onOpen() {
        opened.countDown();
      }
      public void onText(String text) {
        textIn.set(text);
        got.countDown();
      }
      public void onBinary(byte[] data) {}
      public void onClose(int code, String reason) {}
      public void onError(Exception e) {
        failure.set(String.valueOf(e.getMessage()));
        got.countDown();
      }
    }, 10000);
    holder[0].connect();
    holder[0].startReader();
    check(opened.await(5, TimeUnit.SECONDS), "ws open");
    holder[0].sendText("livdub-ping-42");
    check(got.await(10, TimeUnit.SECONDS), "ws echo timeout " + failure.get());
    check(failure.get().isEmpty(), "ws error " + failure.get());
    String echoText = textIn.get();
    check(echoText != null && echoText.contains("livdub-ping-42"), "ws echo content: " + echoText);
    holder[0].close(1000, "done");
    System.out.println("ECHO " + echoText.replace('\n', ' '));
  }

  /* --------------------------- Gemini client ------------------------ */

  private static void gemini(String[] args) throws Exception {
    String url = args[1];
    String key = args[2];
    String modelType = args[3];
    String target = args[4];
    Settings settings = new Settings();
    settings.geminiKey = key;
    settings.geminiModelType = modelType;
    settings.targetLang = target;
    settings.sourceLang = "auto";

    CountDownLatch live = new CountDownLatch(1);
    CountDownLatch audio = new CountDownLatch(1);
    CountDownLatch subtitles = new CountDownLatch(1);
    CountDownLatch failed = new CountDownLatch(1);
    AtomicReference<String> audioInfo = new AtomicReference<>("");
    AtomicReference<String> subtitleSource = new AtomicReference<>("");
    AtomicReference<String> subtitleTarget = new AtomicReference<>("");
    AtomicReference<String> error = new AtomicReference<>("");
    List<String> statuses = new ArrayList<>();

    GeminiLiveClient client = new GeminiLiveClient(settings, "test-model", url, new GeminiLiveClient.Callback() {
      public void onStatus(String state, String message) {
        statuses.add(state + ":" + message);
        if ("live".equals(state)) live.countDown();
      }
      public void onAudio(short[] pcm, int sampleRate) {
        audioInfo.set(pcm.length + " " + sampleRate + " " + pcm[0] + " " + pcm[pcm.length - 1]);
        audio.countDown();
      }
      public void onSubtitle(String stream, String text, boolean done) {
        if ("source".equals(stream)) subtitleSource.set(text);
        else subtitleTarget.set(text);
        if (done) subtitles.countDown();
      }
      public void onError(String message) {
        error.set(message);
        failed.countDown();
      }
      public void onInterrupted() {}
    });
    client.connect();
    check(live.await(10, TimeUnit.SECONDS), "gemini live timeout; " + statuses + " error=" + error.get());
    short[] chunk = new short[1600];
    for (int i = 0; i < chunk.length; i += 1) chunk[i] = 1000;
    client.sendAudio(chunk);
    check(audio.await(10, TimeUnit.SECONDS), "gemini audio timeout; error=" + error.get());
    check(subtitles.await(10, TimeUnit.SECONDS), "gemini subtitles timeout; error=" + error.get());
    check(error.get().isEmpty(), "gemini error " + error.get());
    check(subtitleSource.get().contains("Hello"), "source subtitle: " + subtitleSource.get());
    check(subtitleTarget.get().contains("سلام"), "target subtitle: " + subtitleTarget.get());
    client.stop();
    System.out.println("GEMINI audio=" + audioInfo.get());
    System.out.println("GEMINI source=" + subtitleSource.get());
    System.out.println("GEMINI target=" + subtitleTarget.get());
  }

  /* --------------------------- local runtime ------------------------ */

  private static void localdub(String url, String token) throws Exception {
    RuntimeClient client = new RuntimeClient(url, token);
    byte[] pcm = new byte[32000];
    JSONObject answer = client.processAudio(pcm, "en", "fa", 20000);
    check(answer.optBoolean("ok", false), "ok flag");
    check("Hello from the computer".equals(answer.optString("sourceText")), "source text");
    check("سلام از کامپیوتر".equals(answer.optString("targetText")), "target text");
    short[] audio = AudioCodec.base64ToPcm16(answer.optString("pcmBase64"));
    check(audio.length == 100, "audio samples " + audio.length);
    check(answer.optInt("sampleRate") == 22050, "sample rate");
    System.out.println("LOCAL source=" + answer.optString("sourceText") + " target=" + answer.optString("targetText") + " samples=" + audio.length + " rate=" + answer.optInt("sampleRate"));
  }

  /* ---------------------- real end-to-end flows -------------------- */

  /**
   * Real local engine, same call as LiveDubService: a 16 kHz PCM file is cut
   * into 3.5 s segments and each segment goes through RuntimeClient.processAudio.
   *   locallive <url> <token> <pcm16k.raw> <target> <outRawPcm> [chunkSamples]
   */
  private static void localLive(String[] args) throws Exception {
    String url = args[1];
    String token = args[2];
    String pcmPath = args[3];
    String target = args[4];
    String outPath = args[5];
    int chunkSamples = args.length > 6 ? Integer.parseInt(args[6]) : 56000;
    short[] pcm = AudioCodec.bytesToPcm16(Files.readAllBytes(Paths.get(pcmPath)));
    RuntimeClient client = new RuntimeClient(url, token);
    JSONObject status = client.status();
    System.out.println("LOCAL status ready=" + status.optBoolean("ready", false) + " missing=" + status.opt("missing"));
    check(status.optBoolean("ready", false), "local engine is not ready: " + status.opt("missing"));
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    int index = 0;
    for (int start = 0; start < pcm.length; start += chunkSamples) {
      int len = Math.min(chunkSamples, pcm.length - start);
      short[] segment = new short[len];
      System.arraycopy(pcm, start, segment, 0, len);
      double rms = AudioCodec.rms(segment, len);
      long t0 = System.currentTimeMillis();
      JSONObject answer = client.processAudio(AudioCodec.pcm16ToBytes(segment), "auto", target, 180000);
      long ms = System.currentTimeMillis() - t0;
      short[] audio = AudioCodec.base64ToPcm16(answer.optString("pcmBase64", ""));
      int rate = answer.optInt("sampleRate", 22050);
      double audioRms = AudioCodec.rms(audio, audio.length);
      if (audio.length > 0) out.write(AudioCodec.pcm16ToBytes(audio));
      index += 1;
      System.out.println("LOCAL segment=" + index + " samples=" + len + " rms=" + String.format("%.4f", rms)
          + " ms=" + ms + " serverMs=" + answer.optLong("ms", -1)
          + " sourceText=[" + answer.optString("sourceText", "") + "]"
          + " targetText=[" + answer.optString("targetText", "") + "]"
          + " audioSamples=" + audio.length + " rate=" + rate
          + " audioRms=" + String.format("%.4f", audioRms));
    }
    Files.write(Paths.get(outPath), out.toByteArray());
    System.out.println("LOCAL done segments=" + index + " outBytes=" + out.size());
  }

  /**
   * Real video dubbing from the app's RuntimeClient: upload, poll job, download MP4 and SRT.
   *   videodub <url> <token> <videoPath> <name> <mode> <source> <target> <outDir>
   */
  private static void videoDub(String[] args) throws Exception {
    String url = args[1];
    String token = args[2];
    String videoPath = args[3];
    String name = args[4];
    String mode = args[5];
    String source = args[6];
    String target = args[7];
    Path outDir = Paths.get(args[8]);
    Files.createDirectories(outDir);
    byte[] video = Files.readAllBytes(Paths.get(videoPath));
    RuntimeClient client = new RuntimeClient(url, token);
    long t0 = System.currentTimeMillis();
    JSONObject started;
    try (InputStream in = new ByteArrayInputStream(video)) {
      started = client.uploadVideo(in, video.length, name, mode, source, target);
    }
    System.out.println("VIDEO uploadMs=" + (System.currentTimeMillis() - t0) + " answer=" + started);
    JSONObject jobInfo = started.optJSONObject("job");
    String jobId = jobInfo == null ? "" : jobInfo.optString("id", "");
    check(!jobId.isEmpty(), "job id missing: " + started);
    JSONObject job = null;
    String state = "running";
    long lastPrint = 0;
    while (true) {
      Thread.sleep(1500);
      JSONObject answer = client.job(jobId);
      job = answer.optJSONObject("job");
      if (job == null) throw new IOException("job-not-found");
      state = job.optString("state", "running");
      long now = System.currentTimeMillis();
      if (now - lastPrint > 10000 || !"running".equals(state)) {
        lastPrint = now;
        System.out.println("VIDEO job state=" + state + " done=" + job.optInt("done", 0)
            + "/" + job.optInt("total", 0) + " current=[" + job.optString("current", "") + "]");
      }
      if (!"running".equals(state)) break;
    }
    check("done".equals(state), "job failed: state=" + state + " error=" + (job == null ? "" : job.optString("error", "")));
    JSONObject result = job.optJSONObject("result");
    check(result != null, "result missing");
    String outputName = result.optString("outputName", "");
    String srtName = result.optString("srtName", "");
    check(!outputName.isEmpty(), "outputName missing: " + result);
    Path videoOut = outDir.resolve(outputName);
    try (OutputStream out = Files.newOutputStream(videoOut)) {
      client.downloadOutput(outputName, out);
    }
    long srtBytes = 0;
    if (!srtName.isEmpty()) {
      try (OutputStream out = Files.newOutputStream(outDir.resolve(srtName))) {
        client.downloadOutput(srtName, out);
      }
      srtBytes = Files.size(outDir.resolve(srtName));
    }
    System.out.println("VIDEO done totalMs=" + (System.currentTimeMillis() - t0)
        + " output=" + outputName + " videoBytes=" + Files.size(videoOut)
        + " srt=" + srtName + " srtBytes=" + srtBytes + " result=" + result);
  }

  /**
   * Real Gemini Live with a real key and a real 16 kHz PCM speech file. Audio is
   * streamed in 50 ms chunks, exactly like CaptureSource does on the phone.
   *   geminifile <wsUrl|real> <key> <modelType> <targetLang> <modelId> <pcm16k.raw> <outRawPcm>
   */
  private static void geminiFile(String[] args) throws Exception {
    String wsArg = args[1];
    String key = args[2];
    String modelType = args[3];
    String target = args[4];
    String modelId = args[5];
    short[] pcm = AudioCodec.bytesToPcm16(Files.readAllBytes(Paths.get(args[6])));
    final String outPath = args[7];
    Settings settings = new Settings();
    settings.geminiKey = key;
    settings.geminiModelType = modelType;
    settings.targetLang = target;
    settings.sourceLang = "auto";
    settings.geminiModel = modelId;

    final ByteArrayOutputStream out = new ByteArrayOutputStream();
    final AtomicInteger chunks = new AtomicInteger();
    final AtomicInteger rate = new AtomicInteger(24000);
    final AtomicLong lastAudioAt = new AtomicLong();
    final AtomicReference<String> source = new AtomicReference<>("");
    final AtomicReference<String> targetText = new AtomicReference<>("");
    final AtomicReference<String> error = new AtomicReference<>("");
    final List<String> statuses = Collections.synchronizedList(new ArrayList<>());
    final CountDownLatch live = new CountDownLatch(1);
    final CountDownLatch failed = new CountDownLatch(1);
    final CountDownLatch turnDone = new CountDownLatch(1);

    GeminiLiveClient client = new GeminiLiveClient(settings, modelId, "real".equals(wsArg) ? null : wsArg, new GeminiLiveClient.Callback() {
      public void onStatus(String state, String message) {
        statuses.add(state + ":" + message);
        if ("live".equals(state)) live.countDown();
      }
      public void onAudio(short[] audio, int sampleRate) {
        chunks.incrementAndGet();
        rate.set(sampleRate);
        lastAudioAt.set(System.currentTimeMillis());
        synchronized (out) {
          out.write(AudioCodec.pcm16ToBytes(audio), 0, audio.length * 2);
        }
      }
      public void onSubtitle(String stream, String text, boolean done) {
        if ("source".equals(stream)) source.set(text);
        else targetText.set(text);
        if (done && "target".equals(stream)) turnDone.countDown();
      }
      public void onError(String message) {
        error.set(message);
        failed.countDown();
      }
      public void onInterrupted() {}
    });
    long t0 = System.currentTimeMillis();
    client.connect();
    boolean ready = live.await(20, TimeUnit.SECONDS);
    System.out.println("GEMINI setup live=" + ready + " afterMs=" + (System.currentTimeMillis() - t0)
        + " statuses=" + statuses + " error=[" + error.get() + "]");
    if (!ready) {
      client.stop();
      throw new AssertionError("gemini setup failed: " + statuses + " error=" + error.get());
    }
    int sentChunks = 0;
    for (int start = 0; start < pcm.length; start += 800) {
      short[] chunk = Arrays.copyOfRange(pcm, start, Math.min(start + 800, pcm.length));
      client.sendAudio(chunk);
      sentChunks += 1;
      Thread.sleep(50);
    }
    System.out.println("GEMINI sent samples=" + pcm.length + " chunks=" + sentChunks);
    long deadline = System.currentTimeMillis() + 40000;
    while (System.currentTimeMillis() < deadline) {
      if (turnDone.getCount() == 0) break;
      if (failed.getCount() == 0 && lastAudioAt.get() == 0) break;
      long last = lastAudioAt.get();
      if (last > 0 && System.currentTimeMillis() - last > 5000) break;
      Thread.sleep(100);
    }
    client.stop();
    byte[] audioBytes;
    synchronized (out) {
      audioBytes = out.toByteArray();
    }
    Files.write(Paths.get(outPath), audioBytes);
    int samples = audioBytes.length / 2;
    double rms = samples > 0 ? AudioCodec.rms(AudioCodec.bytesToPcm16(audioBytes), samples) : 0;
    System.out.println("GEMINI result chunks=" + chunks.get() + " samples=" + samples + " rate=" + rate.get()
        + " rms=" + String.format("%.4f", rms) + " bytes=" + audioBytes.length
        + " source=[" + source.get() + "] target=[" + targetText.get() + "] error=[" + error.get() + "]");
    if (!error.get().isEmpty() || samples == 0) throw new AssertionError("gemini session failed: " + error.get());
  }

  /** Manual check of the REST key test against the real Gemini API. */
  private static void geminiTest(String key) {
    try {
      JSONObject result = GeminiRest.testKey(key);
      System.out.println("GEMINITEST ok count=" + result.optInt("count") + " translate=" + result.optString("translateModel") + " conversational=" + result.optString("conversationalModel"));
    } catch (Exception error) {
      int status = error instanceof GeminiRest.ApiException ? ((GeminiRest.ApiException) error).status : 0;
      System.out.println("GEMINITEST error status=" + status + " message=" + error.getMessage());
    }
  }

  private static void runtime(String url, String code) throws Exception {
    RuntimeClient client = new RuntimeClient(url, "");
    try {
      client.pair("000000");
      throw new AssertionError("wrong code was accepted");
    } catch (RuntimeClient.ApiException expected) {
      check("bad-pairing-code".equals(expected.getMessage()) || "too-many-attempts".equals(expected.getMessage()), "wrong code error: " + expected.getMessage());
    }
    client.pair(code);
    check(client.getToken().length() == 48, "token length " + client.getToken().length());
    JSONObject status = client.status();
    check(status.optBoolean("ok", false), "status ok");
    check(status.optBoolean("lan", false), "status lan flag");
    int installed = status.optJSONObject("installed") == null ? 0 : status.optJSONObject("installed").length();
    System.out.println("RUNTIME ready=" + status.optBoolean("ready", false) + " lan=" + status.optBoolean("lan", false) + " installed=" + installed + " token=" + client.getToken().length());
  }
}
