# Sh.M LiveDub AI v1.1.15

Offline dubbing works end to end again. The warm llama/whisper servers are now found on Windows (the .exe names were missing, so every segment reloaded the model and timed out), engine downloads use pinned direct links instead of the rate-limited GitHub API, a half-installed Piper/llama is repaired instead of trusted, and on Linux/macOS the light TinyASR engine is installed where whisper.cpp has no ready binary. The extension pairs with the local runtime automatically at session start (and re-pairs if the token is stale), stage timeouts are 180 seconds, and a translation that copies the source line or answers in the wrong script is retried and then reported instead of being dubbed. Video translation in the app now works both offline with the installed models and online with Gemini (choose Gemini, enter only the key) or any OpenAI-compatible service. Installed models are recognised and reused, never downloaded again. Local engine 1.4.8.

دوبله آفلاین دوباره از اول تا آخر کار می‌کند. سرورهای گرم llama و whisper حالا در ویندوز پیدا می‌شوند (نام .exe جا افتاده بود و هر بخش مدل را از اول بارگذاری می‌کرد و تایم‌اوت می‌شد)، دانلود موتورها با نشانی مستقیم ثابت است و دیگر به API محدودشده گیت‌هاب وابسته نیست، نصب ناقص Piper و llama به جای اعتماد کردن تعمیر می‌شود و در لینوکس و مک جایی که whisper.cpp باینری آماده ندارد موتور سبک TinyASR نصب می‌شود. افزونه هنگام شروع خودکار با موتور محلی جفت می‌شود (و اگر توکن قدیمی باشد دوباره جفت می‌شود)، مهلت هر مرحله ۱۸۰ ثانیه است و ترجمه‌ای که متن مبدأ را کپی کند یا به خط اشتباه جواب دهد دوباره تلاش و در صورت تکرار گزارش می‌شود، نه اینکه دوبله شود. ترجمه ویدیو در نرم‌افزار حالا هم آفلاین با مدل‌های نصب‌شده انجام می‌شود و هم آنلاین با Gemini (Gemini را انتخاب کنید و فقط کلید را وارد کنید) یا هر سرویس سازگار OpenAI. مدل‌های نصب‌شده شناخته و دوباره استفاده می‌شوند و دوباره دانلود نمی‌شوند. موتور محلی 1.4.8 است.

Setup no longer downloads a new model every time. A new **Install prerequisites only** button installs just the prerequisite programs (speech/translation/voice engines and ffmpeg) and downloads no model at all. Models already on disk are recognised from their files even if the install registry is missing, a complete installed set is reused as-is instead of re-picking a different model on every setup press, and the panel shows only the remaining download size (zero when everything is installed). Local engine 1.4.8. Video dubbing no longer dies with `no-dub-segments` when piper.exe fails on the fa_IR-ganji-medium voice: piper now gets its voice config and espeak data paths explicitly, runs from its own folder, receives clean chunked text, setup prefers the gyro Persian voice, and a failing voice falls back to another installed Persian voice.

دکمه تازه «فقط نصب پیش‌نیازها» فقط برنامه‌های لازم را نصب می‌کند و هیچ مدلی دانلود نمی‌کند. مدل‌های موجود روی دیسک حتی بدون فهرست نصب شناخته می‌شوند، مجموعه کامل نصب‌شده دوباره استفاده می‌شود و با هر بار زدن نصب مدل تازه‌ای انتخاب و دانلود نمی‌شود؛ پنل هم فقط حجم باقی‌مانده دانلود را نشان می‌دهد. موتور محلی 1.4.8 است. دوبله ویدیو دیگر با خطای no-dub-segments و شکست piper.exe روی صدای ganji متوقف نمی‌شود؛ مسیر تنظیمات صدا و داده espeak صریح داده می‌شود، متن تمیز و تکه‌تکه خوانده می‌شود، صدای gyro در اولویت است و اگر صدایی شکست بخورد صدای فارسی نصب‌شده بعدی استفاده می‌شود.

LiveDub is now a real desktop app on every system: Windows Setup creates a desktop shortcut with the app icon (portable package starts with ShM-LiveDub.exe), macOS is a self-contained ShM-LiveDub.app you drag to Applications or the Desktop, and Linux installs a menu entry and desktop shortcut with its icon. ffmpeg is bundled in every desktop package, and if an older install has no ffmpeg, video dubbing downloads it automatically instead of failing with "ffmpeg is not installed" (the Windows ffmpeg.exe detection bug is fixed too). Local engine 1.4.8.

دوبله حالا در همه سیستم‌ها نرم‌افزار واقعی دسکتاپ است: نصب‌کننده ویندوز میان‌بر دسکتاپ با آیکون برنامه می‌سازد (بسته قابل‌حمل با ShM-LiveDub.exe اجرا می‌شود)، مک برنامه کامل ShM-LiveDub.app است که به Applications یا دسکتاپ می‌کشید، و لینوکس ورودی منو و میان‌بر دسکتاپ با آیکون خودش نصب می‌کند. ffmpeg همراه همه بسته‌های دسکتاپ است و اگر در نصب قدیمی نباشد، دوبله ویدیو خودش آن را خودکار دانلود می‌کند و دیگر خطای «ffmpeg نصب نیست» نمی‌دهد (اشکال شناسایی ffmpeg.exe در ویندوز هم اصلاح شد). موتور محلی 1.4.8 است.

Live AI dubbing for Chrome tabs, video files, and Android, by Shayan Monavari (Sh.M) — https://shayanmonavari.ir/

## Download / دانلود

Telegram TinyASR is now the light local speech-recognition option: the English + Persian INT4 pack is about 32 MB to download (model plus Silero VAD), uses about 46 MB of RAM, and runs fully on the user's computer. Automatic setup chooses TinyASR on weak systems and Whisper Large-v3 on strong systems; Light always chooses TinyASR for English/Persian speech, while other source languages keep using Whisper. The TinyASR engine is bundled for Windows, macOS and Linux, and the model pack downloads at setup time from TelegramMessenger/TinyASR (GPL-3.0-or-later; see runtime/native/THIRD-PARTY.md). Video dubbing has source-language and target-language selectors, model size is shown before download, and the local engine is now 1.4.8.

مدل محلی جدید تلگرام، TinyASR، حالا گزینه سبک تشخیص گفتار است: بسته انگلیسی + فارسی آن حدود ۳۲ مگابایت دانلود دارد (مدل و VAD)، حدود ۴۶ مگابایت رم می‌گیرد و کامل روی کامپیوتر کاربر اجرا می‌شود. حالت خودکار برای سیستم ضعیف TinyASR و برای سیستم قوی Whisper Large-v3 می‌گیرد؛ حالت سبک برای گفتار انگلیسی/فارسی همیشه TinyASR است و زبان‌های مبدأ دیگر همچنان با Whisper کار می‌کنند. موتور TinyASR برای ویندوز، مک و لینوکس همراه برنامه است و بسته مدل هنگام نصب از TelegramMessenger/TinyASR دانلود می‌شود (مجوز GPL-3.0-or-later؛ توضیح در runtime/native/THIRD-PARTY.md). در دوبله ویدیو انتخاب زبان مبدأ و مقصد هست، حجم مدل قبل از دانلود نشان داده می‌شود و نسخه موتور محلی 1.4.8 است.

- **Windows:** `ShM-LiveDub-Setup-*.exe` (installer) or `shm-livdub-1.1.15-windows-x64.zip` (portable, bundled Node.js)
- **macOS (Intel, also runs on Apple Silicon via Rosetta):** `shm-livdub-1.1.15-macos-x64.zip` or `.tar.gz` (bundled Node.js)
- **Linux:** `shm-livdub-local-runtime_*_amd64.deb`, `shm-livdub-1.1.15-linux-x64.tar.gz`, or the Linux runtime zip (bundled Node.js)
- **Chrome extension:** `shm-livdub-ai-1.1.15.zip`
- **Android:** APK asset (Android 10+)
- **Complete package:** `shm-livdub-complete-*.zip`
- Verify downloads with `SHA256SUMS.txt`.

## Install / نصب

**English**
1. Windows: run the Setup, or unzip the portable package and double-click `ShM-LiveDub.exe`.
2. macOS: unzip, drag `ShM-LiveDub.app` to Applications or your Desktop, then double-click it (first time: right-click → Open).
3. Linux: install the `.deb`, or extract the tarball, run `./install.sh` once, then click the Sh.M LiveDub desktop shortcut.
4. Chrome: open `chrome://extensions`, enable Developer mode, Load unpacked, select the `extension` folder.
5. Add your own API key in the extension panel, or choose the local engine. Control panel: http://127.0.0.1:8747/ui

<div dir="rtl" align="right">

**فارسی**
۱. ویندوز: فایل Setup را اجرا کنید، یا بسته قابل‌حمل را باز کنید و روی `ShM-LiveDub.exe` دوبار کلیک کنید.
۲. مک: بسته را باز کنید، `ShM-LiveDub.app` را به Applications یا دسکتاپ بکشید و دوبار کلیک کنید (بار اول: راست‌کلیک و Open).
۳. لینوکس: فایل `.deb` را نصب کنید، یا بسته را باز کنید، یک بار `./install.sh` را اجرا کنید و بعد روی میان‌بر دسکتاپ Sh.M LiveDub کلیک کنید.
۴. کروم: در `chrome://extensions` حالت Developer mode را روشن کنید، Load unpacked را بزنید و پوشه `extension` را انتخاب کنید.
۵. در پنل افزونه کلید API خودتان را وارد کنید یا موتور محلی را انتخاب کنید. پنل کنترل: http://127.0.0.1:8747/ui

</div>

## Status

Online dubbing needs your own API key. Local models are downloaded from the control panel after you choose Automatic, Light, Balanced or Best quality and see the download size. Offline voice output is Persian and English; other target languages use the online method.

MIT License. Copyright (c) 2026 Shayan Monavari.
