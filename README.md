# Sh.M LiveDub AI

<p align="center"><img src="docs/assets/icon.png" alt="Sh.M LiveDub AI icon" width="180"></p>

Live AI dubbing for Chrome tabs, video files, and Android — by **Shayan Monavari** ([shayanmonavari.ir](https://shayanmonavari.ir/)), under **Sh.M**.

**Live site:** https://shayanmonavari1388.github.io/shm-livdub/

## Download

Get every package from the [v1.1.6 release](https://github.com/Shayanmonavari1388/shm-livdub/releases/tag/v1.1.6):

- **Android:** `shm-livdub-android-1.0.0.zip` — contains the signed APK for Android 10 or newer.
- **Chrome extension:** `shm-livdub-ai-1.1.6.zip`
- **Local runtime:** `shm-livdub-local-runtime-1.4.0.zip` — needs Node.js 22 or newer.
- **Linux:** `shm-livdub-local-runtime-1.4.0-linux-x64.zip` — includes its own Node.js.
- **Windows:** `shm-livdub-windows-installer.zip` — Inno Setup scripts that build the setup on Windows; the finished Setup.exe is built by the release workflow when available.
- **Guides:** `shm-livdub-docs-1.1.6.zip`
- **Source:** `shm-livdub-source-1.1.6.zip`

## Features

- Live dubbing of any Chrome tab with speech-to-speech models, bilingual live subtitles, and adjustable voice, volume, buffer, and speed.
- Multi API Manager: named keys, health checks, manual or automatic selection, failover, and rate limits.
- Providers: Gemini Live Translate, Gemini Live conversational, Gemini REST cascade, and OpenAI-compatible services.
- Local offline engine: speech recognition, translation, and Persian voice on your own computer, with hardware detection, a licensed model catalogue, resumable SHA256-checked downloads, and a model manager.
- Video dubbing: give it a video file, get a dubbed MP4 with Persian voice and an SRT subtitle file, offline or online.
- Android app: live dubbing with your own Gemini API key, or over Wi-Fi to the local runtime on your computer.
- Keys are stored locally and encrypted; no telemetry and no project server.

## Install and run

### Chrome extension

1. Download and unzip `shm-livdub-ai-1.1.6.zip`.
2. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the unzipped folder.
3. Add your own API key in the extension options, or install the local runtime and choose **Local engine**.

### Android

1. Download and unzip `shm-livdub-android-1.0.0.zip`.
2. Install `apk/shm-livdub-android-1.0.0.apk` (Android 10 or newer).
3. Enter a Gemini API key, or run `livdub-runtime serve --lan` on your computer and enter the Wi-Fi address and pairing code shown there.

### Linux

```bash
unzip shm-livdub-local-runtime-1.4.0-linux-x64.zip
cd shm-livdub-local-runtime-1.4.0-linux-x64
./install.sh
```

Then open **Sh.M LiveDub - Local Engine** from the applications menu. Live dubbing in the browser uses the Chrome extension above.

### Windows

Build the setup with Inno Setup 6 using `installer\windows\build-setup.bat` from the windows installer package, then run the produced `ShM-LiveDub-Setup-<version>.exe`. The local engine control panel is at `http://127.0.0.1:8747/ui`.

### From source

```bash
git clone https://github.com/Shayanmonavari1388/shm-livdub.git
cd shm-livdub
npm run check
npm test
npm run runtime
```

Node.js 22 or newer is required. `npm run runtime` starts the local engine on `127.0.0.1:8747`.

## Honest status

The code is complete and tested for logic and structure (229 unit and structural tests). A real online model connection needs your own API key. The local engine is built and tested, but real model inference was not run on the build machine; details are in [docs/local-engine-fa.md](docs/local-engine-fa.md) and [docs/test-report-fa.md](docs/test-report-fa.md).

## Documentation

Persian guides are in [docs/](docs/): installation, API keys, local engine, video dubbing, desktop apps, Android, and the test report.

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 Shayan Monavari.

---

<div dir="rtl" lang="fa">

# Sh.M LiveDub AI

دوبله‌ی زنده با هوش مصنوعی برای تب‌های Chrome، فایل ویدیو و اندروید — ساخته‌ی **شایان منوری** ([shayanmonavari.ir](https://shayanmonavari.ir/)) با برند **Sh.M**.

## دانلود

همه‌ی بسته‌ها در [نسخه‌ی v1.1.6](https://github.com/Shayanmonavari1388/shm-livdub/releases/tag/v1.1.6) هستند:

- **اندروید:** `shm-livdub-android-1.0.0.zip` — شامل APK امضاشده برای اندروید ۱۰ به بالا.
- **افزونه‌ی Chrome:** `shm-livdub-ai-1.1.6.zip`
- **موتور محلی:** `shm-livdub-local-runtime-1.4.0.zip` — نیاز به Node.js نسخه‌ی ۲۲ به بالا دارد.
- **لینوکس:** `shm-livdub-local-runtime-1.4.0-linux-x64.zip` — Node.js همراهش است.
- **ویندوز:** `shm-livdub-windows-installer.zip` — اسکریپت‌های Inno Setup که ستاپ را روی ویندوز می‌سازند.
- **راهنماها:** `shm-livdub-docs-1.1.6.zip`
- **سورس:** `shm-livdub-source-1.1.6.zip`

## ویژگی‌ها

- دوبله‌ی زنده‌ی هر تب Chrome با زیرنویس دوزبانه‌ی زنده و تنظیم صدا، حجم، بافر و سرعت.
- مدیریت چند کلید API: کلید نام‌دار، بررسی سلامت، انتخاب دستی یا خودکار، failover و محدودیت نرخ.
- سرویس‌دهنده‌ها: Gemini Live Translate، گفت‌وگویی Gemini Live، زنجیره‌ی REST جمینی و سرویس‌های سازگار با OpenAI.
- موتور محلی آفلاین: تشخیص گفتار، ترجمه و صدای فارسی روی کامپیوتر خودتان، با تشخیص سخت‌افزار، کاتالوگ مدل و دانلود ادامه‌دار با بررسی SHA256.
- دوبله‌ی ویدیو: فایل ویدیو می‌دهید و MP4 دوبله‌شده با صدای فارسی و زیرنویس SRT تحویل می‌گیرید.
- نسخه‌ی اندروید: دوبله‌ی زنده با کلید Gemini خودتان یا اتصال Wi-Fi به موتور محلی کامپیوتر.
- کلیدها محلی و رمزنگاری‌شده ذخیره می‌شوند؛ بدون تلمتری و بدون سرور پروژه.

## نصب و اجرا

### افزونه‌ی Chrome

۱. فایل `shm-livdub-ai-1.1.6.zip` را دانلود و باز کنید.
۲. در `chrome://extensions` حالت Developer mode را روشن کنید، **Load unpacked** را بزنید و پوشه‌ی بازشده را انتخاب کنید.
۳. کلید API خودتان را در تنظیمات افزونه وارد کنید یا موتور محلی را نصب و گزینه‌ی **Local engine** را انتخاب کنید.

### اندروید

۱. فایل `shm-livdub-android-1.0.0.zip` را دانلود و باز کنید.
۲. فایل `apk/shm-livdub-android-1.0.0.apk` را نصب کنید (اندروید ۱۰ به بالا).
۳. کلید Gemini وارد کنید یا روی کامپیوتر `livdub-runtime serve --lan` را اجرا و نشانی Wi-Fi و کد جفت‌سازی را در برنامه وارد کنید.

### لینوکس

```bash
unzip shm-livdub-local-runtime-1.4.0-linux-x64.zip
cd shm-livdub-local-runtime-1.4.0-linux-x64
./install.sh
```

بعد از منوی برنامه‌ها **Sh.M LiveDub - Local Engine** را باز کنید. دوبله‌ی زنده در مرورگر با افزونه‌ی Chrome انجام می‌شود.

### ویندوز

با Inno Setup 6 و فایل `installer\windows\build-setup.bat` ستاپ را بسازید و `ShM-LiveDub-Setup-<version>.exe` ساخته‌شده را اجرا کنید. پنل موتور محلی در `http://127.0.0.1:8747/ui` است.

### از سورس

```bash
git clone https://github.com/Shayanmonavari1388/shm-livdub.git
cd shm-livdub
npm run check
npm test
npm run runtime
```

Node.js نسخه‌ی ۲۲ به بالا لازم است.

## وضعیت صادقانه

کد از نظر منطق و ساختار کامل و آزمایش‌شده است (۲۲۹ تست واحد و ساختاری). اتصال واقعی به مدل آنلاین نیاز به کلید شخصی شما دارد. موتور محلی ساخته و آزمون شده، اما استنتاج واقعی مدل روی ماشین ساخت اجرا نشده است؛ جزئیات در [docs/local-engine-fa.md](docs/local-engine-fa.md) و [docs/test-report-fa.md](docs/test-report-fa.md).

## مستندات

راهنماهای فارسی در پوشه‌ی [docs/](docs/) هستند: نصب، کلید API، موتور محلی، دوبله‌ی ویدیو، نسخه‌های دسکتاپ، اندروید و گزارش تست.

## مجوز

MIT — فایل [LICENSE](LICENSE) را ببینید. Copyright (c) 2026 Shayan Monavari.

</div>
