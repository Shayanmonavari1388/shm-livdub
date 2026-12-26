import com.shm.livdub.AudioCodec;
import com.shm.livdub.GeminiLiveClient;
import com.shm.livdub.GeminiProtocol;
import com.shm.livdub.GeminiRest;
import com.shm.livdub.RuntimeClient;
import com.shm.livdub.Settings;
import com.shm.livdub.WebSocketClient;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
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
