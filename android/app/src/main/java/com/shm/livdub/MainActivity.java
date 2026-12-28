package com.shm.livdub;

import android.Manifest;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Typeface;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Sh.M LiveDub AI for Android.
 *
 * Live dubbing runs in LiveDubService: with the user's Gemini API key, or with
 * the models installed on the user's computer through the local runtime over
 * Wi-Fi. Video dubbing uploads the chosen video to that computer and saves the
 * dubbed MP4 and SRT to Downloads.
 */
public class MainActivity extends Activity {
  private static final int REQUEST_RECORD_AUDIO = 11;
  private static final int REQUEST_PROJECTION = 12;
  private static final int REQUEST_VIDEO = 13;
  private static final String PREFS = "livdub";
  private static final String KEY_SETTINGS = "settings";

  private static final int BG = Color.parseColor("#0f1115");
  private static final int CARD = Color.parseColor("#161b22");
  private static final int TEXT = Color.parseColor("#e5e7eb");
  private static final int MUTED = Color.parseColor("#94a3b8");
  private static final int ACCENT = Color.parseColor("#38bdf8");
  private static final int BUTTON = Color.parseColor("#1f2937");
  private static final int PRIMARY = Color.parseColor("#2563eb");
  private static final int ERROR = Color.parseColor("#f87171");

  private SharedPreferences prefs;
  private Settings settings = new Settings();
  private final ExecutorService io = Executors.newCachedThreadPool();

  private RadioButton rbGemini;
  private RadioButton rbLocal;
  private RadioButton rbDevice;
  private RadioButton rbMic;
  private Spinner spModelType;
  private Spinner spTarget;
  private EditText etGeminiKey;
  private EditText etRuntimeUrl;
  private EditText etPairCode;
  private TextView tvGeminiResult;
  private TextView tvRuntimeResult;
  private TextView tvLiveStatus;
  private TextView tvSource;
  private TextView tvTarget;
  private TextView tvFile;
  private TextView tvVideoStatus;
  private Button btnLive;
  private Button btnDubVideo;
  private Button btnOpenResult;
  private Button btnPickVideo;

  private boolean liveRunning = false;
  private boolean receiverRegistered = false;
  private Uri selectedVideoUri = null;
  private String selectedVideoName = "";
  private Uri lastVideoUri = null;

  private final BroadcastReceiver eventReceiver = new BroadcastReceiver() {
    @Override
    public void onReceive(Context context, Intent intent) {
      String type = intent.getStringExtra("type");
      String text = intent.getStringExtra("text") == null ? "" : intent.getStringExtra("text");
      if (LiveDubService.EVENT_SUBTITLE.equals(type)) {
        String stream = intent.getStringExtra("stream");
        if ("source".equals(stream)) tvSource.setText(text);
        else tvTarget.setText(text);
        return;
      }
      if (LiveDubService.EVENT_ERROR.equals(type)) {
        tvLiveStatus.setTextColor(ERROR);
        tvLiveStatus.setText("خطا: " + text);
        Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show();
        return;
      }
      if (LiveDubService.EVENT_STATUS.equals(type)) {
        if (text.startsWith("live")) {
          liveRunning = true;
          btnLive.setText("توقف دوبله");
          tvLiveStatus.setTextColor(ACCENT);
          tvLiveStatus.setText(text.contains("local")
              ? "وضعیت: دوبله‌ی زنده با مدل‌های کامپیوتر فعال است"
              : "وضعیت: دوبله‌ی زنده با Gemini فعال است");
        } else if ("stopped".equals(text) || "error".equals(text) || text.startsWith("ending")) {
          liveRunning = false;
          btnLive.setText("شروع دوبله‌ی زنده");
          if ("stopped".equals(text)) {
            tvLiveStatus.setTextColor(MUTED);
            tvLiveStatus.setText("وضعیت: متوقف شد");
          } else if (text.startsWith("ending")) {
            tvLiveStatus.setTextColor(ACCENT);
            tvLiveStatus.setText("وضعیت: نشست Gemini تمام شد؛ دوباره شروع کنید");
          }
        } else if (text.startsWith("در حال")) {
          tvLiveStatus.setTextColor(ACCENT);
          tvLiveStatus.setText("وضعیت: " + text);
        }
      }
    }
  };

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    settings = Settings.fromJson(prefs.getString(KEY_SETTINGS, ""));
    buildUi();
    fillUi();
    IntentFilter filter = new IntentFilter(LiveDubService.ACTION_EVENT);
    if (Build.VERSION.SDK_INT >= 33) {
      registerReceiver(eventReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
    } else {
      registerReceiver(eventReceiver, filter);
    }
    receiverRegistered = true;
  }

  @Override
  protected void onResume() {
    super.onResume();
    // The screen can be recreated while the live service keeps running.
    boolean active = LiveDubService.isActive();
    if (active && !liveRunning) {
      liveRunning = true;
      btnLive.setText("توقف دوبله");
      tvLiveStatus.setTextColor(ACCENT);
      tvLiveStatus.setText("وضعیت: دوبله‌ی زنده در حال اجراست");
    } else if (!active && liveRunning) {
      liveRunning = false;
      btnLive.setText("شروع دوبله‌ی زنده");
      tvLiveStatus.setTextColor(MUTED);
      tvLiveStatus.setText("وضعیت: متوقف شد");
    }
  }

  @Override
  protected void onDestroy() {
    if (receiverRegistered) {
      try {
        unregisterReceiver(eventReceiver);
      } catch (Exception ignored) {
        // already gone
      }
      receiverRegistered = false;
    }
    io.shutdownNow();
    super.onDestroy();
  }

  /* ------------------------------- UI ------------------------------- */

  private int dp(int value) {
    return Math.round(value * getResources().getDisplayMetrics().density);
  }

  private TextView heading(String text) {
    TextView view = new TextView(this);
    view.setText(text);
    view.setTextColor(ACCENT);
    view.setTextSize(16);
    view.setTypeface(Typeface.DEFAULT_BOLD);
    view.setPadding(0, dp(18), 0, dp(6));
    return view;
  }

  private TextView note(String text, int color) {
    TextView view = new TextView(this);
    view.setText(text);
    view.setTextColor(color);
    view.setTextSize(13);
    view.setLineSpacing(dp(2), 1f);
    view.setPadding(0, dp(4), 0, dp(4));
    return view;
  }

  private TextView box(String text) {
    TextView view = new TextView(this);
    view.setText(text);
    view.setTextColor(TEXT);
    view.setTextSize(15);
    view.setPadding(dp(10), dp(8), dp(10), dp(8));
    view.setBackgroundColor(CARD);
    view.setMinHeight(dp(40));
    view.setTextDirection(View.TEXT_DIRECTION_RTL);
    return view;
  }

  private Button button(String text, boolean primary, View.OnClickListener listener) {
    Button button = new Button(this);
    button.setText(text);
    button.setContentDescription(text);
    button.setAllCaps(false);
    button.setTextColor(Color.WHITE);
    button.setTextSize(15);
    button.setBackgroundColor(primary ? PRIMARY : BUTTON);
    button.setOnClickListener(listener);
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    params.topMargin = dp(8);
    button.setLayoutParams(params);
    return button;
  }

  private EditText input(String hint, int inputType) {
    EditText edit = new EditText(this);
    edit.setHint(hint);
    edit.setHintTextColor(MUTED);
    edit.setTextColor(TEXT);
    edit.setTextSize(15);
    edit.setInputType(inputType);
    edit.setSingleLine(true);
    edit.setBackgroundColor(CARD);
    edit.setPadding(dp(10), dp(10), dp(10), dp(10));
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    params.topMargin = dp(6);
    edit.setLayoutParams(params);
    return edit;
  }

  private RadioGroup radioGroup(int orientation, String[] labels, int checkedIndex) {
    RadioGroup group = new RadioGroup(this);
    group.setOrientation(orientation);
    for (int i = 0; i < labels.length; i += 1) {
      RadioButton button = new RadioButton(this);
      button.setId(View.generateViewId());
      button.setText(labels[i]);
      button.setTextColor(TEXT);
      button.setTextSize(14);
      button.setChecked(i == checkedIndex);
      group.addView(button);
    }
    return group;
  }

  private Spinner spinner(String[] labels, int selected) {
    Spinner spinner = new Spinner(this);
    ArrayAdapter<String> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, labels);
    adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
    spinner.setAdapter(adapter);
    spinner.setSelection(Math.max(0, Math.min(selected, labels.length - 1)));
    spinner.setBackgroundColor(CARD);
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    params.topMargin = dp(6);
    spinner.setLayoutParams(params);
    return spinner;
  }

  private void buildUi() {
    LinearLayout root = new LinearLayout(this);
    root.setOrientation(LinearLayout.VERTICAL);
    root.setBackgroundColor(BG);
    root.setPadding(dp(16), dp(20), dp(16), dp(28));
    root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

    TextView title = new TextView(this);
    title.setText("Sh.M LiveDub AI");
    title.setTextColor(TEXT);
    title.setTextSize(24);
    title.setTypeface(Typeface.DEFAULT_BOLD);
    root.addView(title);

    root.addView(note("نسخه‌ی اندروید ۱٫۰٫۰ — دوبله‌ی زنده با Gemini API یا مدل‌های نصب‌شده روی کامپیوتر شما", MUTED));

    TextView link = note("ساخته‌ی شایان منوری — shayanmonavari.ir", ACCENT);
    link.setOnClickListener(v -> {
      try {
        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://shayanmonavari.ir/")));
      } catch (Exception ignored) {
        // no browser installed
      }
    });
    root.addView(link);

    /* engine */
    root.addView(heading("موتور دوبله"));
    RadioGroup engineGroup = radioGroup(RadioGroup.VERTICAL, new String[]{"Gemini API (کلید خودتان)", "کامپیوتر من (مدل نصب‌شده روی لپ‌تاپ/PC)"}, 0);
    rbGemini = (RadioButton) engineGroup.getChildAt(0);
    rbLocal = (RadioButton) engineGroup.getChildAt(1);
    root.addView(engineGroup);
    tvLiveStatus = note("وضعیت: آماده", MUTED);
    root.addView(tvLiveStatus);

    /* live */
    root.addView(heading("دوبله‌ی زنده"));
    root.addView(note("صدای دستگاه یعنی صدای ویدیو یا برنامه‌ای که در برنامه‌ی دیگری پخش می‌شود. اندروید برای این کار اجازه‌ی ضبط صفحه/صدا می‌خواهد. صدای ترجمه روی همین دستگاه پخش می‌شود؛ اگر صدای اصلی هم شنیده می‌شود آن را کم کنید.", MUTED));
    RadioGroup audioGroup = radioGroup(RadioGroup.VERTICAL, new String[]{"صدای دستگاه (ویدیو و برنامه‌های دیگر)", "میکروفون"}, 0);
    rbDevice = (RadioButton) audioGroup.getChildAt(0);
    rbMic = (RadioButton) audioGroup.getChildAt(1);
    root.addView(audioGroup);

    root.addView(note("زبان مقصد", MUTED));
    spTarget = spinner(new String[]{"فارسی", "انگلیسی", "عربی"}, 0);
    root.addView(spTarget);

    btnLive = button("شروع دوبله‌ی زنده", true, v -> toggleLive());
    root.addView(btnLive);

    root.addView(note("متن اصلی", MUTED));
    tvSource = box("—");
    root.addView(tvSource);
    root.addView(note("ترجمه", MUTED));
    tvTarget = box("—");
    root.addView(tvTarget);

    /* video */
    root.addView(heading("دوبله‌ی ویدیو با کامپیوتر"));
    root.addView(note("ویدیو را به موتور روی کامپیوتر می‌فرستد و نسخه‌ی دوبله‌شده با مدل‌های نصب‌شده برمی‌گردد. خروجی در پوشه‌ی Download/ShMLiveDub ذخیره می‌شود.", MUTED));
    btnPickVideo = button("انتخاب ویدیو", false, v -> pickVideo());
    root.addView(btnPickVideo);
    tvFile = note("فایلی انتخاب نشده است", MUTED);
    root.addView(tvFile);
    btnDubVideo = button("دوبله کن و ذخیره کن", false, v -> dubVideo());
    btnDubVideo.setEnabled(false);
    root.addView(btnDubVideo);
    tvVideoStatus = note("", TEXT);
    root.addView(tvVideoStatus);
    btnOpenResult = button("باز کردن ویدیوی دوبله‌شده", false, v -> openResult());
    btnOpenResult.setVisibility(View.GONE);
    root.addView(btnOpenResult);

    /* Gemini */
    root.addView(heading("تنظیمات Gemini API"));
    etGeminiKey = input("کلید API جیمینی (فقط روی همین گوشی ذخیره می‌شود)", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
    root.addView(etGeminiKey);
    spModelType = spinner(new String[]{"ترجمه‌ی زنده (Live Translate)", "مترجم (Native Audio، جایگزین)"}, 0);
    root.addView(spModelType);
    root.addView(button("تست کلید و انتخاب مدل", false, v -> testGemini()));
    tvGeminiResult = note("", TEXT);
    root.addView(tvGeminiResult);

    /* computer */
    root.addView(heading("تنظیمات کامپیوتر (لپ‌تاپ / PC)"));
    root.addView(note("روی کامپیوتر دستور زیر را اجرا کنید تا موتور روی Wi-Fi باز شود:\nlivdub-runtime serve --lan\nنشانی Wi-Fi و کد اتصال را از پنجره‌ی آن بردارید. گوشی و کامپیوتر باید به یک Wi-Fi وصل باشند.", MUTED));
    etRuntimeUrl = input("http://192.168.1.10:8747", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    root.addView(etRuntimeUrl);
    etPairCode = input("کد اتصال ۶ رقمی", InputType.TYPE_CLASS_NUMBER);
    root.addView(etPairCode);
    root.addView(button("اتصال با کد اتصال", false, v -> pairRuntime()));
    root.addView(button("تست وضعیت مدل‌های کامپیوتر", false, v -> testRuntime()));
    tvRuntimeResult = note("", TEXT);
    root.addView(tvRuntimeResult);

    root.addView(button("ذخیره‌ی تنظیمات", false, v -> {
      collectAndSave();
      Toast.makeText(this, "ذخیره شد", Toast.LENGTH_SHORT).show();
    }));
    root.addView(note("Sh.M LiveDub AI — اندروید ۱٫۰٫۰ — ساخته‌ی شایان منوری (shayanmonavari.ir)", MUTED));

    ScrollView scroll = new ScrollView(this);
    scroll.setBackgroundColor(BG);
    scroll.addView(root);
    setContentView(scroll);
  }

  private void fillUi() {
    boolean local = Settings.ENGINE_LOCAL.equals(settings.engine);
    rbGemini.setChecked(!local);
    rbLocal.setChecked(local);
    boolean mic = Settings.AUDIO_MIC.equals(settings.audioSource);
    rbDevice.setChecked(!mic);
    rbMic.setChecked(mic);
    etGeminiKey.setText(settings.geminiKey);
    etRuntimeUrl.setText(settings.runtimeUrl);
    spModelType.setSelection(Settings.MODEL_CONVERSATIONAL.equals(settings.geminiModelType) ? 1 : 0);
    int langIndex = 0;
    for (int i = 0; i < Settings.LANGUAGES.length; i += 1) {
      if (Settings.LANGUAGES[i].equals(settings.targetLang)) langIndex = i;
    }
    spTarget.setSelection(langIndex);
  }

  private Settings collectAndSave() {
    Settings next = new Settings();
    next.engine = rbLocal.isChecked() ? Settings.ENGINE_LOCAL : Settings.ENGINE_GEMINI;
    next.audioSource = rbMic.isChecked() ? Settings.AUDIO_MIC : Settings.AUDIO_DEVICE;
    next.geminiKey = etGeminiKey.getText().toString().trim();
    next.geminiModelType = spModelType.getSelectedItemPosition() == 1 ? Settings.MODEL_CONVERSATIONAL : Settings.MODEL_TRANSLATE;
    // A model picked for one type must not be used for the other type.
    next.geminiModel = next.geminiModelType.equals(settings.geminiModelType) ? settings.geminiModel : "";
    next.targetLang = Settings.LANGUAGES[Math.max(0, Math.min(spTarget.getSelectedItemPosition(), Settings.LANGUAGES.length - 1))];
    next.sourceLang = "auto";
    next.runtimeUrl = Settings.normalizeRuntimeUrl(etRuntimeUrl.getText().toString());
    next.runtimeToken = settings.runtimeToken;
    settings = Settings.normalize(next);
    etRuntimeUrl.setText(settings.runtimeUrl);
    prefs.edit().putString(KEY_SETTINGS, settings.toJson()).apply();
    return settings;
  }

  private void saveSettings() {
    prefs.edit().putString(KEY_SETTINGS, settings.toJson()).apply();
  }

  private void toast(String text) {
    Toast.makeText(this, text, Toast.LENGTH_LONG).show();
  }

  /* --------------------------- Gemini API --------------------------- */

  private void testGemini() {
    final Settings current = collectAndSave();
    if (current.geminiKey.isEmpty()) {
      toast("کلید API جیمینی را وارد کنید.");
      return;
    }
    tvGeminiResult.setTextColor(TEXT);
    tvGeminiResult.setText("در حال تست کلید…");
    io.execute(() -> {
      try {
        JSONObject result = GeminiRest.testKey(current.geminiKey);
        String translateModel = result.optString("translateModel", "");
        String conversationalModel = result.optString("conversationalModel", "");
        String picked = Settings.MODEL_CONVERSATIONAL.equals(current.geminiModelType) ? conversationalModel : translateModel;
        StringBuilder message = new StringBuilder();
        message.append("کلید درست است. ").append(result.optInt("count", 0)).append(" مدل پیدا شد.");
        if (!translateModel.isEmpty()) message.append("\nمدل ترجمه‌ی زنده: ").append(translateModel);
        if (!conversationalModel.isEmpty()) message.append("\nمدل مترجم جایگزین: ").append(conversationalModel);
        if (picked.isEmpty()) {
          message.append("\nمدل زنده‌ای در فهرست این کلید پیدا نشد.");
        }
        final String text = message.toString();
        runOnUiThread(() -> {
          if (!picked.isEmpty()) {
            settings.geminiModel = picked;
            saveSettings();
          }
          tvGeminiResult.setTextColor(TEXT);
          tvGeminiResult.setText(text);
        });
      } catch (Exception error) {
        final String message = "خطا: " + error.getMessage();
        runOnUiThread(() -> {
          tvGeminiResult.setTextColor(ERROR);
          tvGeminiResult.setText(message);
        });
      }
    });
  }

  /* --------------------------- computer ----------------------------- */

  private void pairRuntime() {
    final Settings current = collectAndSave();
    if (current.runtimeUrl.isEmpty()) {
      toast("نشانی کامپیوتر درست نیست. نمونه: http://192.168.1.10:8747");
      return;
    }
    final String code = etPairCode.getText().toString().trim();
    if (code.isEmpty()) {
      toast("کد اتصال ۶ رقمی را از پنجره‌ی موتور روی کامپیوتر وارد کنید.");
      return;
    }
    tvRuntimeResult.setTextColor(TEXT);
    tvRuntimeResult.setText("در حال اتصال به کامپیوتر…");
    io.execute(() -> {
      try {
        RuntimeClient client = new RuntimeClient(current.runtimeUrl, "");
        client.pair(code);
        final String token = client.getToken();
        JSONObject status = client.status();
        final String statusText = describeStatus(status);
        runOnUiThread(() -> {
          settings.runtimeToken = token;
          saveSettings();
          etPairCode.setText("");
          tvRuntimeResult.setTextColor(TEXT);
          tvRuntimeResult.setText("وصل شد.\n" + statusText);
        });
      } catch (Exception error) {
        final String message = "اتصال ناموفق: " + humanize(error.getMessage());
        runOnUiThread(() -> {
          tvRuntimeResult.setTextColor(ERROR);
          tvRuntimeResult.setText(message);
        });
      }
    });
  }

  private void testRuntime() {
    final Settings current = collectAndSave();
    if (current.runtimeUrl.isEmpty()) {
      toast("نشانی کامپیوتر درست نیست.");
      return;
    }
    if (current.runtimeToken.isEmpty()) {
      toast("اول با کد اتصال به کامپیوتر وصل شوید.");
      return;
    }
    tvRuntimeResult.setTextColor(TEXT);
    tvRuntimeResult.setText("در حال خواندن وضعیت کامپیوتر…");
    io.execute(() -> {
      try {
        RuntimeClient client = new RuntimeClient(current.runtimeUrl, current.runtimeToken);
        JSONObject status = client.status();
        final String text = describeStatus(status);
        runOnUiThread(() -> {
          tvRuntimeResult.setTextColor(TEXT);
          tvRuntimeResult.setText(text);
        });
      } catch (Exception error) {
        final String message = "خطا: " + humanize(error.getMessage());
        runOnUiThread(() -> {
          tvRuntimeResult.setTextColor(ERROR);
          tvRuntimeResult.setText(message);
        });
      }
    });
  }

  private String describeStatus(JSONObject status) {
    StringBuilder out = new StringBuilder();
    boolean ready = status.optBoolean("ready", false);
    if (ready) out.append("کامپیوتر آماده است.");
    else out.append("کامپیوتر آماده نیست. قطعه‌های ناقص: ").append(joinArray(status.optJSONArray("missing")));
    JSONObject installed = status.optJSONObject("installed");
    if (installed != null && installed.length() > 0) {
      List<String> names = new ArrayList<>();
      Iterator<String> keys = installed.keys();
      while (keys.hasNext()) names.add(keys.next());
      out.append("\nمدل‌های نصب‌شده: ").append(android.text.TextUtils.join("، ", names));
    } else {
      out.append("\nهیچ مدلی روی کامپیوتر نصب نشده است.");
    }
    if (status.optBoolean("lan", false)) {
      JSONArray addresses = status.optJSONArray("addresses");
      if (addresses != null && addresses.length() > 0) {
        out.append("\nنشانی Wi-Fi: ").append(joinArray(addresses));
      }
    }
    return out.toString();
  }

  private String joinArray(JSONArray array) {
    if (array == null) return "نامشخص";
    List<String> items = new ArrayList<>();
    for (int i = 0; i < array.length(); i += 1) items.add(array.optString(i, ""));
    return items.isEmpty() ? "نامشخص" : android.text.TextUtils.join("، ", items);
  }

  private String humanize(String raw) {
    String message = raw == null ? "خطای نامشخص" : raw;
    if (message.contains("runtime-offline")) return "کامپیوتر در دسترس نیست. Wi-Fi و اجرای موتور با --lan را بررسی کنید.";
    if (message.contains("bad-pairing-code")) return "کد اتصال درست نیست یا منقضی شده است.";
    if (message.contains("unauthorised")) return "اتصال معتبر نیست؛ دوباره با کد اتصال وصل شوید.";
    if (message.contains("too-many-attempts")) return "تلاش زیاد با کد اشتباه؛ کمی بعد دوباره امتحان کنید.";
    if (message.contains("not-ready")) return "مدل‌های کامپیوتر آماده نیستند. روی کامپیوتر setup را اجرا کنید.";
    if (message.contains("ffmpeg-missing")) return "ffmpeg روی کامپیوتر پیدا نشد؛ روی کامپیوتر setup را اجرا کنید.";
    if (message.contains("busy")) return "کامپیوتر مشغول است؛ کمی بعد دوباره امتحان کنید.";
    return message;
  }

  /* --------------------------- live dubbing -------------------------- */

  private void toggleLive() {
    if (liveRunning) {
      Intent stop = new Intent(this, LiveDubService.class);
      stop.setAction(LiveDubService.ACTION_STOP);
      startService(stop);
      return;
    }
    Settings current = collectAndSave();
    if (Settings.ENGINE_GEMINI.equals(current.engine) && current.geminiKey.isEmpty()) {
      toast("اول کلید API جیمینی را وارد کنید یا موتور را روی کامپیوتر بگذارید.");
      return;
    }
    if (Settings.ENGINE_LOCAL.equals(current.engine) && (current.runtimeUrl.isEmpty() || current.runtimeToken.isEmpty())) {
      toast("اول با کد اتصال به کامپیوتر وصل شوید.");
      return;
    }
    List<String> needed = new ArrayList<>();
    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      needed.add(Manifest.permission.RECORD_AUDIO);
    }
    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
      needed.add("android.permission.POST_NOTIFICATIONS");
    }
    if (!needed.isEmpty()) {
      requestPermissions(needed.toArray(new String[0]), REQUEST_RECORD_AUDIO);
      return;
    }
    startLiveWithPermissions();
  }

  private void startLiveWithPermissions() {
    Settings current = collectAndSave();
    if (!Settings.AUDIO_MIC.equals(current.audioSource)) {
      MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
      try {
        startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_PROJECTION);
      } catch (Exception error) {
        toast("اجازه‌ی ضبط صدای دستگاه در این دستگاه در دسترس نیست؛ میکروفون را انتخاب کنید.");
      }
    } else {
      launchLiveService(0, null);
    }
  }

  private void launchLiveService(int resultCode, Intent projectionData) {
    Intent intent = new Intent(this, LiveDubService.class);
    intent.setAction(LiveDubService.ACTION_START);
    intent.putExtra(LiveDubService.EXTRA_SETTINGS, settings.toJson());
    if (projectionData != null) {
      intent.putExtra(LiveDubService.EXTRA_PROJECTION_CODE, resultCode);
      intent.putExtra(LiveDubService.EXTRA_PROJECTION_DATA, projectionData);
    }
    startForegroundService(intent);
    liveRunning = true;
    btnLive.setText("توقف دوبله");
    tvLiveStatus.setTextColor(ACCENT);
    tvLiveStatus.setText("وضعیت: در حال شروع…");
    tvSource.setText("—");
    tvTarget.setText("—");
  }

  @Override
  public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    if (requestCode != REQUEST_RECORD_AUDIO) return;
    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
      startLiveWithPermissions();
    } else {
      toast("اجازه‌ی ضبط صدا داده نشد؛ دوبله‌ی زنده بدون آن کار نمی‌کند.");
    }
  }

  /* --------------------------- video dubbing ------------------------- */

  private void pickVideo() {
    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
    intent.addCategory(Intent.CATEGORY_OPENABLE);
    intent.setType("*/*");
    intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"video/*"});
    try {
      startActivityForResult(intent, REQUEST_VIDEO);
    } catch (Exception error) {
      toast("انتخاب‌گر فایل در این دستگاه پیدا نشد.");
    }
  }

  private void dubVideo() {
    final Settings current = collectAndSave();
    if (selectedVideoUri == null) {
      toast("اول یک ویدیو انتخاب کنید.");
      return;
    }
    if (current.runtimeUrl.isEmpty() || current.runtimeToken.isEmpty()) {
      toast("اول با کد اتصال به کامپیوتر وصل شوید؛ دوبله‌ی ویدیو با مدل‌های کامپیوتر انجام می‌شود.");
      return;
    }
    final Uri videoUri = selectedVideoUri;
    final String videoName = selectedVideoName.isEmpty() ? "video.mp4" : selectedVideoName;
    btnDubVideo.setEnabled(false);
    btnOpenResult.setVisibility(View.GONE);
    tvVideoStatus.setTextColor(TEXT);
    tvVideoStatus.setText("در حال فرستادن ویدیو به کامپیوتر… (ممکن است چند دقیقه طول بکشد؛ برنامه را باز نگه دارید)");
    io.execute(() -> {
      try {
        RuntimeClient client = new RuntimeClient(current.runtimeUrl, current.runtimeToken);
        long size = -1;
        String[] projection = {OpenableColumns.SIZE};
        try (Cursor cursor = getContentResolver().query(videoUri, projection, null, null, null)) {
          if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) size = cursor.getLong(0);
        } catch (Exception ignored) {
          // unknown size: the upload falls back to chunked mode
        }
        JSONObject started;
        try (InputStream in = getContentResolver().openInputStream(videoUri)) {
          if (in == null) throw new IOException("cannot-read-video");
          started = client.uploadVideo(in, size, videoName, "offline", current.sourceLang, current.targetLang);
        }
        JSONObject jobInfo = started.optJSONObject("job");
        String jobId = jobInfo == null ? "" : jobInfo.optString("id", "");
        if (jobId.isEmpty()) throw new IOException("job-id-missing");

        String state = "running";
        JSONObject job = null;
        while (true) {
          Thread.sleep(1500);
          JSONObject answer = client.job(jobId);
          job = answer.optJSONObject("job");
          if (job == null) throw new IOException("job-not-found");
          state = job.optString("state", "running");
          final String progress = describeJob(job);
          runOnUiThread(() -> tvVideoStatus.setText(progress));
          if (!"running".equals(state)) break;
        }
        if (!"done".equals(state)) {
          throw new IOException("دوبله ناموفق: " + (job == null ? state : job.optString("error", state)));
        }
        JSONObject result = job.optJSONObject("result");
        if (result == null) throw new IOException("result-missing");
        String outputName = result.optString("outputName", "");
        String srtName = result.optString("srtName", "");
        if (outputName.isEmpty()) throw new IOException("output-name-missing");
        Uri savedVideo = saveToDownloads(client, outputName, "video/mp4");
        if (!srtName.isEmpty()) saveToDownloads(client, srtName, "text/plain");
        final String savedText = "ذخیره شد در Download/ShMLiveDub: " + outputName + (srtName.isEmpty() ? "" : " و " + srtName);
        runOnUiThread(() -> {
          lastVideoUri = savedVideo;
          btnDubVideo.setEnabled(true);
          btnOpenResult.setVisibility(View.VISIBLE);
          tvVideoStatus.setTextColor(TEXT);
          tvVideoStatus.setText(savedText);
        });
      } catch (InterruptedException error) {
        runOnUiThread(() -> btnDubVideo.setEnabled(true));
      } catch (Exception error) {
        final String message = "خطا: " + humanize(error.getMessage());
        runOnUiThread(() -> {
          btnDubVideo.setEnabled(true);
          tvVideoStatus.setTextColor(ERROR);
          tvVideoStatus.setText(message);
        });
      }
    });
  }

  private String describeJob(JSONObject job) {
    String state = job.optString("state", "running");
    int done = job.optInt("done", 0);
    int total = job.optInt("total", 0);
    String current = job.optString("current", "");
    StringBuilder out = new StringBuilder();
    if ("running".equals(state)) {
      out.append("در حال دوبله");
      if (total > 0) out.append(" — ").append(done).append(" از ").append(total);
    } else if ("done".equals(state)) {
      out.append("دوبله تمام شد؛ در حال ذخیره‌ی فایل‌ها…");
    } else if ("cancelled".equals(state)) {
      out.append("لغو شد");
    } else {
      out.append("ناموفق: ").append(job.optString("error", state));
    }
    if (!current.isEmpty()) out.append("\n").append(current);
    return out.toString();
  }

  private Uri saveToDownloads(RuntimeClient client, String name, String mimeType) throws IOException {
    ContentValues values = new ContentValues();
    values.put(MediaStore.Downloads.DISPLAY_NAME, name);
    values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
    values.put(MediaStore.Downloads.RELATIVE_PATH, "Download/ShMLiveDub");
    Uri target = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
    if (target == null) throw new IOException("downloads-insert-failed");
    try (OutputStream out = getContentResolver().openOutputStream(target)) {
      if (out == null) throw new IOException("downloads-open-failed");
      client.downloadOutput(name, out);
    }
    return target;
  }

  private void openResult() {
    if (lastVideoUri == null) {
      toast("هنوز ویدیوی دوبله‌شده‌ای ذخیره نشده است.");
      return;
    }
    try {
      Intent intent = new Intent(Intent.ACTION_VIEW);
      intent.setDataAndType(lastVideoUri, "video/mp4");
      intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
      startActivity(intent);
    } catch (Exception error) {
      toast("پخش‌کننده‌ای پیدا نشد. فایل در Download/ShMLiveDub است.");
    }
  }

  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    super.onActivityResult(requestCode, resultCode, data);
    if (requestCode == REQUEST_PROJECTION) {
      if (resultCode == RESULT_OK && data != null) {
        launchLiveService(resultCode, data);
      } else {
        toast("اجازه‌ی ضبط صدای دستگاه داده نشد.");
      }
      return;
    }
    if (requestCode == REQUEST_VIDEO) {
      if (resultCode == RESULT_OK && data != null && data.getData() != null) {
        selectedVideoUri = data.getData();
        selectedVideoName = displayName(selectedVideoUri);
        tvFile.setText("فایل انتخاب‌شده: " + selectedVideoName);
        btnDubVideo.setEnabled(true);
        tvVideoStatus.setText("");
      }
      return;
    }
  }

  private String displayName(Uri uri) {
    String name = "";
    try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
      if (cursor != null && cursor.moveToFirst()) name = cursor.getString(0);
    } catch (Exception ignored) {
      name = "";
    }
    if (name == null || name.isEmpty()) name = "video.mp4";
    if (!name.contains(".")) name = name + ".mp4";
    return name;
  }
}
