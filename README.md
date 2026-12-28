# Sh.M LiveDub AI

## Download

Get the latest release: https://github.com/Shayanmonavari1388/shm-livdub/releases/latest

- **Windows:** `ShM-LiveDub-Setup-*.exe` installer, or portable `shm-livdub-1.1.15-windows-x64.zip` — unzip and double-click `ShM-LiveDub.exe`.
- **macOS (Intel, also runs on Apple Silicon via Rosetta):** `shm-livdub-1.1.15-macos-x64.zip` — unzip, drag `ShM-LiveDub.app` to Applications or your Desktop, and double-click it (first time: right-click → Open).
- **Linux:** `shm-livdub-local-runtime_*_amd64.deb`, or `shm-livdub-1.1.15-linux-x64.tar.gz` — extract, run `./install.sh` once, then click the Sh.M LiveDub desktop shortcut.
- **Chrome extension:** `shm-livdub-ai-1.1.15.zip` — unzip, open `chrome://extensions`, enable Developer mode, Load unpacked, select the `extension` folder.
- **Android:** APK in the release assets (Android 10+).

Node.js and ffmpeg are bundled in every desktop package; the Windows Setup creates a desktop shortcut with the app icon, macOS is a real ShM-LiveDub.app, and Linux installs a menu entry and desktop shortcut. If ffmpeg is missing from an older install, video dubbing downloads it automatically. After starting the engine, the control panel opens at http://127.0.0.1:8747/ui — add your own API key in the extension panel or choose the local engine.

<div dir="rtl" align="right">

## دانلود

آخرین نسخه: https://github.com/Shayanmonavari1388/shm-livdub/releases/latest

- **ویندوز:** نصب‌کننده `ShM-LiveDub-Setup-*.exe` یا بسته قابل‌حمل `shm-livdub-1.1.15-windows-x64.zip` — باز کنید و روی `ShM-LiveDub.exe` دوبار کلیک کنید.
- **مک (اینتل، روی Apple Silicon هم با Rosetta اجرا می‌شود):** فایل `shm-livdub-1.1.15-macos-x64.zip` — باز کنید، `ShM-LiveDub.app` را به Applications یا دسکتاپ بکشید و دوبار کلیک کنید (بار اول: راست‌کلیک و Open).
- **لینوکس:** فایل `shm-livdub-local-runtime_*_amd64.deb` یا `shm-livdub-1.1.15-linux-x64.tar.gz` — باز کنید، یک بار `./install.sh` را اجرا کنید و بعد روی میان‌بر دسکتاپ Sh.M LiveDub کلیک کنید.
- **افزونه کروم:** فایل `shm-livdub-ai-1.1.15.zip` — باز کنید، در `chrome://extensions` حالت Developer mode را روشن کنید، Load unpacked را بزنید و پوشه `extension` را انتخاب کنید.
- **اندروید:** فایل APK در دارایی‌های ریلیز (اندروید ۱۰ به بالا).

Node.js داخل همه بسته‌های دسکتاپ همراه است. بعد از اجرای موتور، پنل کنترل در http://127.0.0.1:8747/ui باز می‌شود؛ در پنل افزونه کلید API خودتان را وارد کنید یا موتور محلی را انتخاب کنید.

</div>

ساخته‌ی **شایان منوری** — وب‌سایت سازنده: [shayanmonavari.ir](https://shayanmonavari.ir/)

افزونه‌ی Chrome برای **دوبله‌ی زنده‌ی صدای هر تب** با هوش مصنوعی: صدا را می‌شنود، ترجمه می‌کند و صدای ترجمه‌شده را با کمترین تأخیر پخش می‌کند. پشتیبانی از چند کلید API، مدیریت خودکار خطا و سرویس‌دهنده‌های چندگانه.

> وضعیت صادقانه: کد کامل و آزمایش‌شده از نظر منطق و ساختار است (۲۲۹ تست واحد + بررسی ایستا). اتصال واقعی به مدل آنلاین نیاز به کلید شخصی شما دارد؛ صفحه‌ی **تست و عیب‌یابی** یک نشست زنده باز می‌کند. موتور محلی ساخته و آزمون شده، اما استنتاج واقعی مدل روی این ماشین اجرا نشده است؛ جزئیات در [docs/local-engine-fa.md](docs/local-engine-fa.md).

## ویژگی‌ها

- دوبله‌ی زنده‌ی هر تب Chrome با مدل گفتار‌به‌گفتار (بدون آپلود فایل).
- **Multi API Manager**: کلیدهای نام‌دار، فعال/غیرفعال، سلامت، مصرف محلی، انتخاب دستی یا خودکار، failover و محدودیت نرخ.
- چهار سرویس‌دهنده با آداپتر مستقل: Gemini Live Translate، Gemini Live گفت‌وگویی، زنجیره‌ی REST جمینی، سرویس سازگار OpenAI.
- زیرنویس زنده‌ی دوزبانه با ظاهر قابل تنظیم، مستقل از سایت.
- تنظیم صدا: حجم دوبله و اصلی، حالت پخش، بافر هموارسازی، سرعت، ارسال نکردن سکوت.
- رابط کاربری تیره و راست‌به‌چپ به فارسی، با نسخه‌ی انگلیسی.
- ذخیره‌ی محلی و رمزنگاری‌شده‌ی کلیدها؛ بدون تلمتری.
- **موتور محلی (آفلاین)**: تشخیص گفتار، ترجمه و صدای فارسی روی همین کامپیوتر، بدون API key. گزینه سبک تشخیص گفتار **Telegram TinyASR** است: بسته انگلیسی + فارسی حدود ۳۲ مگابایت دانلود و حدود ۴۶ مگابایت رم، کاملاً محلی؛ سیستم ضعیف در حالت خودکار همین را می‌گیرد و سیستم قوی Whisper Large-v3.
- **حالت ترکیبی**: هر مرحله جداگانه آنلاین یا محلی.
- تشخیص واقعی سخت‌افزار، کاتالوگ مدل با مجوز، انتخاب خودکار مدل برای سه پروفایل، دانلود ادامه‌دار با بررسی SHA256 و مدیر مدل.
- **دوبله‌ی ویدیو و ذخیره‌ی آن (آفلاین و آنلاین):** یک فایل ویدیو می‌دهید، نسخه‌ی دوبله‌شده‌ی MP4 با صدای فارسی و فایل زیرنویس SRT تحویل می‌گیرید. آفلاین با مدل‌های محلی و ffmpeg همراه، آنلاین با هر سرویس سازگار OpenAI. جزئیات در [docs/video-dubbing-fa.md](docs/video-dubbing-fa.md).
- **نسخه‌ی اندروید (APK):** دوبله‌ی زنده‌ی صدای دستگاه یا میکروفون با Gemini API، یا اتصال از Wi-Fi به مدل‌های نصب‌شده روی کامپیوتر شما (`serve --lan`) و دوبله‌ی ویدیو با آن کامپیوتر. جزئیات در [docs/android-fa.md](docs/android-fa.md).

## نمای رابط کاربری

![پنجره افزونه](docs/screenshots/popup.png)
![کلیدهای API](docs/screenshots/options-keys.png)

## نصب سریع

فایل زیپ افزونه را از حالت فشرده خارج کنید. سپس در `chrome://extensions` گزینه‌ی Developer mode را روشن کنید و با **Load unpacked** پوشه‌ی `extension` را انتخاب کنید.

راهنمای کامل: [docs/install-fa.md](docs/install-fa.md) · افزودن کلید: [docs/api-key-fa.md](docs/api-key-fa.md) · موتور محلی: [docs/local-engine-fa.md](docs/local-engine-fa.md) · دوبله‌ی ویدیو: [docs/video-dubbing-fa.md](docs/video-dubbing-fa.md) · نصب ویندوز و لینوکس: [docs/desktop-apps-fa.md](docs/desktop-apps-fa.md) · اندروید: [docs/android-fa.md](docs/android-fa.md)

## نسخه‌ی اندروید

فایل `dist/shm-livdub-android-1.0.0.apk` (اندروید ۱۰ به بالا) با کلید خود کاربر به Gemini API وصل می‌شود و اگر روی کامپیوتر او موتور محلی با مدل‌های نصب‌شده باشد، از Wi-Fi به همان مدل‌ها وصل می‌شود. راهنمای نصب، اتصال و محدودیت‌ها: [docs/android-fa.md](docs/android-fa.md).

پروژه‌ی آماده‌ی Android Studio (با Gradle Wrapper): `dist/shm-livdub-android-studio-1.0.0.zip`؛ زیپ را باز کنید، در Android Studio گزینه‌ی **File → Open** را بزنید و پوشه‌ی آن را انتخاب کنید، بعد Run را بزنید. پوشه‌ی `android-studio/` در مخزن همین پروژه است.

## نسخه‌ی ویندوز و لینوکس

- **ویندوز:** با `installer\windows\build-setup.bat` ستاپ `ShM-LiveDub-Setup-<version>.exe` با Inno Setup 6 ساخته می‌شود؛ Node همراه آن است و میان‌بر منو، دسکتاپ، شروع با ویندوز و حذف‌کننده دارد.
- **لینوکس:** دو راه:
  - **Debian/Ubuntu:** فایل `shm-livdub-local-runtime_<version>_amd64.deb` را در مرکز نرم‌افزار باز کنید (Node همراه آن است). ورودی منو «Sh.M LiveDub - Local Engine» خودکار اضافه می‌شود.
  - **همهٔ توزیع‌ها (Debian, Ubuntu, Fedora, Arch, ...):** فایل `shm-livdub-local-runtime-1.4.0-linux-x64.zip` یا `shm-livdub-local-runtime-1.4.0-linux-x64.tar.gz` را باز کنید و در پوشه‌ی آن `bash install.sh` را اجرا کنید. اگر فایل `tar.gz` را جدا دارید، می‌توانید اسکریپت نصب را هم به این شکل صدا بزنید:
    ```bash
    bash installer/linux/install-from-github.sh /path/to/shm-livdub-local-runtime-1.4.0-linux-x64.tar.gz
    ```
    یا نشانی مستقیم فایل `tar.gz` را به جای مسیر بدهید. نصب per-user است (بدون root) و آیکون/ورودی منو خودکار اضافه می‌شود.
- **گیت‌هاب:** `shm-livdub-source-<version>.zip` کل منبع است؛ `.github/workflows` تست‌ها را اجرا می‌کند و با برچسب `v*` همه‌ی بسته‌ها را به Release می‌فرستد. جزئیات در [docs/desktop-apps-fa.md](docs/desktop-apps-fa.md).

## دستورها

```bash
npm test              # ۲۲۹ تست واحد و ساختاری
npm run check         # تجزیه‌ی همه‌ی فایل‌ها و بررسی importها
npm run zip           # zip افزونه، zip موتور محلی و zip کل منبع
npm run ico           # ساخت آیکون نصب‌کننده از آیکون‌های افزونه
npm run build:linux   # ساخت بسته‌ی لینوکس با Node همراه (tar.gz)
npm run build:deb     # ساخت فایل نصبی لینوکس (.deb) با Node همراه
npm run build:windows # ساخت ستاپ ویندوز (روی ویندوز با Inno Setup 6)
npm run build:android # ساخت APK اندروید (نیاز به JDK 17 و Android SDK 34)
npm run runtime       # اجرای موتور محلی روی 127.0.0.1:8747
npm run runtime:detect    # گزارش واقعی سخت‌افزار
npm run runtime:recommend # سه پروفایل پیشنهادی مدل
```

## ساختار

```
extension/
  manifest.json            Manifest V3
  background/              service worker: tabCapture، وضعیت، کلیدها، تست‌ها
  offscreen/               سند offscreen: ضبط، مدل، پخش
  audio/                   worklet ضبط ۱۶ کیلوهرتز و worklet پخش با بافر حلقه‌ای
  ai/                      سوکت زنده، کلاینت REST جمینی، کنترل‌کننده‌ی دوبله
  providers/               آداپتر سرویس‌دهنده‌ها + ثبت‌کننده
  api-manager/             انتخاب کلید، سلامت، failover، محدودیت نرخ، طبقه‌بندی خطا
  translation/             سازنده‌ی دستور ترجمه (واژه‌نامه، زبان)
  speech/                  فهرست صداهای آماده
  subtitle/                تجمیع متن و تاریخچه‌ی خطوط
  content/                 لایه‌ی زیرنویس در shadow DOM
  popup/                   کنترل سریع
  options/                 تنظیمات، کلیدها، تاریخچه، گزارش، تست
  core/                    ثابت‌ها، تنظیمات، ذخیره‌سازی امن، i18n، IndexedDB
  utils/                   کمک‌ی‌های صوتی و قالب‌بندی
tests/                     تست‌های Node
docs/                      راهنماهای فارسی و گزارش تست
installer/
  windows/                 اسکریپت Inno Setup، build-setup.bat، start-hidden.vbs
  linux/                   build-linux.sh، install.sh، uninstall.sh، livdub-runtime
  icons/                   آیکون .ico ویندوز و .png لینوکس
.github/workflows/         CI و انتشار خودکار در گیت‌هاب
android/                   کد و ساخت APK اندروید (Java، بدون Gradle)
tools/                     ساخت آیکون، بررسی ایستا، بسته‌بندی
```

## مستندات

- [تحلیل LivDub و معماری](docs/livdub-analysis-fa.md)
- [نصب و عیب‌یابی](docs/install-fa.md)
- [کلیدهای API و سیاست failover](docs/api-key-fa.md)
- [افزودن سرویس‌دهنده‌ی جدید](docs/provider-dev-fa.md)
- [نسخه‌های ویندوز، لینوکس و گیت‌هاب](docs/desktop-apps-fa.md)
- [دوبله‌ی ویدیو: آفلاین و آنلاین](docs/video-dubbing-fa.md)
- [نسخه‌ی اندروید](docs/android-fa.md)
- [راهنمای تست نسخه‌ی اندروید روی گوشی واقعی](docs/android-test-guide-fa.md)
- [گزارش تست‌ها](docs/test-report-fa.md)

## حریم خصوصی

صدا و متن فقط بین مرورگر شما و سرویس‌دهنده‌ای که کلیدش را وارد کرده‌اید رد و بدل می‌شود. این پروژه هیچ سروری ندارد و داده‌ای جمع نمی‌کند. تاریخچه و گزارش خطا فقط محلی است.
