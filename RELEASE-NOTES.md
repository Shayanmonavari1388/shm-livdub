# Sh.M LiveDub AI v1.1.12

Live AI dubbing for Chrome tabs, video files, and Android, by Shayan Monavari (Sh.M) — https://shayanmonavari.ir/

## Download / دانلود

Telegram TinyASR is now the light local speech-recognition option: the English + Persian INT4 pack is about 32 MB to download (model plus Silero VAD), uses about 46 MB of RAM, and runs fully on the user's computer. Automatic setup chooses TinyASR on weak systems and Whisper Large-v3 on strong systems; Light always chooses TinyASR for English/Persian speech, while other source languages keep using Whisper. The TinyASR engine is bundled for Windows, macOS and Linux, and the model pack downloads at setup time from TelegramMessenger/TinyASR (GPL-3.0-or-later; see runtime/native/THIRD-PARTY.md). Video dubbing has source-language and target-language selectors, model size is shown before download, and the local engine is now 1.4.5.

مدل محلی جدید تلگرام، TinyASR، حالا گزینه سبک تشخیص گفتار است: بسته انگلیسی + فارسی آن حدود ۳۲ مگابایت دانلود دارد (مدل و VAD)، حدود ۴۶ مگابایت رم می‌گیرد و کامل روی کامپیوتر کاربر اجرا می‌شود. حالت خودکار برای سیستم ضعیف TinyASR و برای سیستم قوی Whisper Large-v3 می‌گیرد؛ حالت سبک برای گفتار انگلیسی/فارسی همیشه TinyASR است و زبان‌های مبدأ دیگر همچنان با Whisper کار می‌کنند. موتور TinyASR برای ویندوز، مک و لینوکس همراه برنامه است و بسته مدل هنگام نصب از TelegramMessenger/TinyASR دانلود می‌شود (مجوز GPL-3.0-or-later؛ توضیح در runtime/native/THIRD-PARTY.md). در دوبله ویدیو انتخاب زبان مبدأ و مقصد هست، حجم مدل قبل از دانلود نشان داده می‌شود و نسخه موتور محلی 1.4.5 است.

- **Windows:** `ShM-LiveDub-Setup-*.exe` (installer) or `shm-livdub-1.1.12-windows-x64.zip` (portable, bundled Node.js)
- **macOS (Apple Silicon):** `shm-livdub-1.1.12-macos-arm64.zip` or `.tar.gz` (bundled Node.js)
- **Linux:** `shm-livdub-local-runtime_*_amd64.deb`, `shm-livdub-1.1.12-linux-x64.tar.gz`, or the Linux runtime zip (bundled Node.js)
- **Chrome extension:** `shm-livdub-ai-1.1.12.zip`
- **Android:** APK asset (Android 10+)
- **Complete package:** `shm-livdub-complete-*.zip`
- Verify downloads with `SHA256SUMS.txt`.

## Install / نصب

**English**
1. Windows: run the Setup, or unzip the portable package and double-click `Start-LiveDub.cmd`.
2. macOS: unzip, then double-click `Start-LiveDub.command` (first time: right-click → Open).
3. Linux: install the `.deb`, or extract the tarball and run `./start-livdub.sh`.
4. Chrome: open `chrome://extensions`, enable Developer mode, Load unpacked, select the `extension` folder.
5. Add your own API key in the extension panel, or choose the local engine. Control panel: http://127.0.0.1:8747/ui

<div dir="rtl" align="right">

**فارسی**
۱. ویندوز: فایل Setup را اجرا کنید، یا بسته قابل‌حمل را باز کنید و روی `Start-LiveDub.cmd` دوبار کلیک کنید.
۲. مک: بسته را باز کنید و روی `Start-LiveDub.command` دوبار کلیک کنید (بار اول: راست‌کلیک و Open).
۳. لینوکس: فایل `.deb` را نصب کنید، یا بسته را باز کنید و `./start-livdub.sh` را اجرا کنید.
۴. کروم: در `chrome://extensions` حالت Developer mode را روشن کنید، Load unpacked را بزنید و پوشه `extension` را انتخاب کنید.
۵. در پنل افزونه کلید API خودتان را وارد کنید یا موتور محلی را انتخاب کنید. پنل کنترل: http://127.0.0.1:8747/ui

</div>

## Status

Online dubbing needs your own API key. Local models are downloaded from the control panel after you choose Automatic, Light, Balanced or Best quality and see the download size. Offline voice output is Persian and English; other target languages use the online method.

MIT License. Copyright (c) 2026 Shayan Monavari.
