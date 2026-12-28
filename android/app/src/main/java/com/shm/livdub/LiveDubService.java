package com.shm.livdub;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * Foreground service that does the live dubbing while the user watches a
 * video in another app. It captures audio, sends it to Gemini Live or to the
 * local runtime on the computer, and plays the translated voice.
 */
public class LiveDubService extends Service {
  public static final String ACTION_START = "com.shm.livdub.action.START";
  public static final String ACTION_STOP = "com.shm.livdub.action.STOP";
  public static final String ACTION_EVENT = "com.shm.livdub.EVENT";

  public static final String EXTRA_SETTINGS = "settings";
  public static final String EXTRA_PROJECTION_CODE = "projectionCode";
  public static final String EXTRA_PROJECTION_DATA = "projectionData";

  public static final String EVENT_STATUS = "status";
  public static final String EVENT_ERROR = "error";
  public static final String EVENT_SUBTITLE = "subtitle";

  private static final String CHANNEL_ID = "livdub_live";
  private static final int NOTIFICATION_ID = 7;
  /** 3.5 seconds of speech at 16 kHz per local runtime request. */
  private static final int LOCAL_SEGMENT_SAMPLES = 56000;
  private static final double LOCAL_SILENCE_RMS = 0.006;
  /** Newest segments waiting for the computer; old ones are dropped, not all speech. */
  private static final int LOCAL_QUEUE_MAX = 2;

  private final ExecutorService localWorker = Executors.newSingleThreadExecutor();
  private final AtomicBoolean localBusy = new AtomicBoolean(false);
  private final Object localBufferLock = new Object();
  private final java.util.ArrayDeque<short[]> localQueue = new java.util.ArrayDeque<>();
  private short[] localBuffer = new short[0];
  private volatile boolean running = false;
  /** True while the live service runs; the screen reads it after it is recreated. */
  private static volatile boolean active = false;

  public static boolean isActive() {
    return active;
  }
  private Settings settings;
  private volatile CaptureSource capture;
  private volatile AudioPlayer player;
  private volatile GeminiLiveClient gemini;
  private volatile RuntimeClient runtime;
  private boolean isLocalEngine = false;

  @Override
  public void onCreate() {
    super.onCreate();
    NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    if (manager != null) {
      NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "دوبله‌ی زنده", NotificationManager.IMPORTANCE_LOW);
      channel.setDescription("وضعیت دوبله‌ی زنده");
      manager.createNotificationChannel(channel);
    }
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    if (intent == null) {
      stopSelf();
      return START_NOT_STICKY;
    }
    if (ACTION_STOP.equals(intent.getAction())) {
      stopLive("stopped");
      return START_NOT_STICKY;
    }
    if (!ACTION_START.equals(intent.getAction())) {
      stopSelf();
      return START_NOT_STICKY;
    }
    settings = Settings.fromJson(intent.getStringExtra(EXTRA_SETTINGS));
    isLocalEngine = Settings.ENGINE_LOCAL.equals(settings.engine);
    // Android 14 needs the matching foreground type for the real capture:
    // microphone mode must not claim a screen capture permission token.
    startForegroundWith("در حال آماده‌سازی دوبله…", Settings.AUDIO_MIC.equals(settings.audioSource));
    if (running) return START_NOT_STICKY;
    player = new AudioPlayer();
    running = true;
    active = true;
    emit(EVENT_STATUS, "", "در حال اتصال…", false);

    final int projectionCode = intent.getIntExtra(EXTRA_PROJECTION_CODE, 0);
    final Intent projectionData = intent.getParcelableExtra(EXTRA_PROJECTION_DATA);
    final String audioSource = settings.audioSource;

    Thread starter = new Thread(() -> {
      try {
        if (isLocalEngine) {
          startLocalEngine();
        } else {
          startGeminiEngine();
        }
        if (!running) return;
        MediaProjection projection = null;
        if (!Settings.AUDIO_MIC.equals(audioSource)) {
          if (projectionCode == 0 || projectionData == null) throw new IllegalStateException("projection-permission-missing");
          MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
          projection = manager.getMediaProjection(projectionCode, projectionData);
          if (projection == null) throw new IllegalStateException("projection-not-available");
          projection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
              if (running) emit(EVENT_ERROR, "", "ضبط صدای دستگاه متوقف شد", false);
            }
          }, new Handler(Looper.getMainLooper()));
        }
        CaptureSource source = new CaptureSource();
        capture = source;
        if (projection == null) source.startMic(this::onCapturedPcm);
        else source.startPlayback(projection, this::onCapturedPcm);
        emit(EVENT_STATUS, "", "live", false);
        updateNotification("دوبله‌ی زنده فعال است");
      } catch (Exception error) {
        emit(EVENT_ERROR, "", humanMessage(error), false);
        stopLive("error");
      }
    }, "livdub-start");
    starter.setDaemon(true);
    starter.start();
    return START_NOT_STICKY;
  }

  private void startGeminiEngine() throws Exception {
    if (settings.geminiKey.isEmpty()) throw new IllegalStateException("gemini-key-missing");
    String model = settings.selectedModel();
    GeminiLiveClient client = new GeminiLiveClient(settings, model, new GeminiLiveClient.Callback() {
      @Override
      public void onStatus(String state, String message) {
        if ("live".equals(state)) {
          emit(EVENT_STATUS, "", "live:" + message, false);
          updateNotification("دوبله زنده فعال است — " + message);
        } else if ("ending".equals(state)) {
          if (running) {
            emit(EVENT_ERROR, "", "نشست Gemini تمام شد؛ دوباره شروع کنید", false);
            stopLive("error");
          }
        }
      }

      @Override
      public void onAudio(short[] pcm, int sampleRate) {
        if (player != null) player.write(pcm, sampleRate);
      }

      @Override
      public void onSubtitle(String stream, String text, boolean done) {
        emit(EVENT_SUBTITLE, stream, text, done);
      }

      @Override
      public void onError(String message) {
        if (running) {
          emit(EVENT_ERROR, "", "خطای جمینی: " + message, false);
          stopLive("error");
        }
      }

      @Override
      public void onInterrupted() {
        if (player != null) player.flush();
      }
    });
    gemini = client;
    client.connect();
  }

  private void startLocalEngine() throws Exception {
    if (settings.runtimeUrl.isEmpty()) throw new IllegalStateException("runtime-url-missing");
    if (settings.runtimeToken.isEmpty()) throw new IllegalStateException("runtime-token-missing");
    RuntimeClient client = new RuntimeClient(settings.runtimeUrl, settings.runtimeToken);
    runtime = client;
    JSONObject status = client.status();
    if (!status.optBoolean("ready", false)) {
      throw new IllegalStateException("local-not-ready: " + status.optString("missing", ""));
    }
    emit(EVENT_STATUS, "", "live:local", false);
  }

  /** Called on the capture thread about every 50 ms with 16 kHz mono PCM. */
  private void onCapturedPcm(short[] pcm) {
    if (!running) return;
    if (!isLocalEngine) {
      if (gemini != null) gemini.sendAudio(pcm);
      return;
    }
    short[] segment = null;
    synchronized (localBufferLock) {
      localBuffer = AudioCodec.concat(localBuffer, localBuffer.length, pcm, pcm.length);
      if (localBuffer.length >= LOCAL_SEGMENT_SAMPLES) {
        segment = localBuffer;
        localBuffer = new short[0];
      }
    }
    if (segment == null) return;
    if (AudioCodec.rms(segment, segment.length) < LOCAL_SILENCE_RMS) return;
    synchronized (localQueue) {
      // A slow computer must not swallow all speech. Keep the newest segments
      // and drop the oldest ones, so the dubbing stays close to the video.
      if (localQueue.size() >= LOCAL_QUEUE_MAX) localQueue.removeFirst();
      localQueue.addLast(segment);
    }
    scheduleLocal();
  }

  /** Take the oldest waiting segment when the computer is free. */
  private void scheduleLocal() {
    if (!running || !localBusy.compareAndSet(false, true)) return;
    final short[] chunk;
    synchronized (localQueue) {
      chunk = localQueue.pollFirst();
    }
    if (chunk == null) {
      localBusy.set(false);
      return;
    }
    try {
      localWorker.execute(() -> {
        try {
          long started = System.currentTimeMillis();
          JSONObject answer = runtime.processAudio(AudioCodec.pcm16ToBytes(chunk), settings.sourceLang, settings.targetLang, 180000);
          long elapsed = System.currentTimeMillis() - started;
          String sourceText = answer.optString("sourceText", "");
          String targetText = answer.optString("targetText", "");
          if (!sourceText.isEmpty()) emit(EVENT_SUBTITLE, "source", sourceText, true);
          if (!targetText.isEmpty()) emit(EVENT_SUBTITLE, "target", targetText, true);
          short[] translated = AudioCodec.base64ToPcm16(answer.optString("pcmBase64", ""));
          int sampleRate = answer.optInt("sampleRate", 22050);
          if (translated.length > 0 && running && player != null) player.write(translated, sampleRate);
          if (elapsed > 8000 && running && active) {
            emit(EVENT_STATUS, "", "در حال دوبله با کامپیوتر… کامپیوتر کند است (هر قطعه " + (elapsed / 1000) + " ثانیه)", false);
          }
        } catch (IOException error) {
          if (running) emit(EVENT_ERROR, "", "خطای کامپیوتر: " + humanMessage(error), false);
        } finally {
          localBusy.set(false);
          scheduleLocal();
        }
      });
    } catch (RuntimeException rejected) {
      // The service stopped between the check and the submit.
      localBusy.set(false);
    }
  }

  private String humanMessage(Exception error) {
    String message = error == null ? "error" : String.valueOf(error.getMessage());
    if (message.contains("gemini-key-missing")) return "کلید API جیمینی وارد نشده است.";
    if (message.contains("runtime-url-missing")) return "نشانی کامپیوتر وارد نشده است.";
    if (message.contains("runtime-token-missing")) return "اول با کد اتصال به کامپیوتر وصل شوید.";
    if (message.contains("local-not-ready")) return "مدل‌های کامپیوتر آماده نیستند. " + message.replace("local-not-ready:", "").trim();
    if (message.contains("audio-record-not-initialized")) return "ضبط صدا روی این دستگاه شروع نشد.";
    if (message.contains("projection")) return "اجازه‌ی ضبط صدای دستگاه داده نشد.";
    if (message.contains("runtime-offline")) return "کامپیوتر در دسترس نیست. Wi-Fi و اجرای موتور را بررسی کنید.";
    if (message.contains("busy")) return "کامپیوتر مشغول است (شاید دوبله‌ی ویدیو در حال اجراست). کمی بعد دوباره امتحان کنید.";
    if (message.contains("unauthorised") || message.contains("runtime-not-paired")) return "اتصال به کامپیوتر معتبر نیست؛ دوباره با کد اتصال وصل شوید.";
    return message;
  }

  private void stopLive(String state) {
    if (!running && state == null) return;
    running = false;
    active = false;
    synchronized (localQueue) {
      localQueue.clear();
    }
    if (capture != null) capture.stop();
    if (gemini != null) gemini.stop();
    if (player != null) player.release();
    localWorker.shutdownNow();
    emit(EVENT_STATUS, "", state == null ? "stopped" : state, false);
    try {
      stopForeground(true);
    } catch (Exception ignored) {
      // service is already stopping
    }
    stopSelf();
  }

  @Override
  public void onDestroy() {
    running = false;
    active = false;
    synchronized (localQueue) {
      localQueue.clear();
    }
    if (capture != null) capture.stop();
    if (gemini != null) gemini.stop();
    if (player != null) player.release();
    localWorker.shutdownNow();
    super.onDestroy();
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  private void emit(String type, String stream, String text, boolean done) {
    Intent intent = new Intent(ACTION_EVENT);
    intent.setPackage(getPackageName());
    intent.putExtra("type", type);
    intent.putExtra("stream", stream);
    intent.putExtra("text", text);
    intent.putExtra("done", done);
    sendBroadcast(intent);
  }

  private Notification buildNotification(String text) {
    Intent open = new Intent(this, MainActivity.class);
    open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    PendingIntent openIntent = PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Intent stop = new Intent(this, LiveDubService.class);
    stop.setAction(ACTION_STOP);
    PendingIntent stopIntent = PendingIntent.getService(this, 2, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    return new Notification.Builder(this, CHANNEL_ID)
        .setContentTitle("Sh.M LiveDub — دوبله‌ی زنده")
        .setContentText(text)
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setContentIntent(openIntent)
        .setOngoing(true)
        .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_pause, "توقف", stopIntent).build())
        .build();
  }

  private void startForegroundWith(String text, boolean micMode) {
    Notification notification = buildNotification(text);
    if (micMode) {
      if (Build.VERSION.SDK_INT >= 30) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
      } else {
        startForeground(NOTIFICATION_ID, notification);
      }
    } else {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
    }
  }

  private void updateNotification(String text) {
    NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    if (manager != null) manager.notify(NOTIFICATION_ID, buildNotification(text));
  }
}
