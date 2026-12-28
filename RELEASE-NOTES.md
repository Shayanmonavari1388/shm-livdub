# Sh.M LiveDub AI v1.1.11

Live AI dubbing for Chrome tabs, video files, and Android, by Shayan Monavari (Sh.M) — https://shayanmonavari.ir/

## Download / دانلود

The old LiveDub icon has been removed everywhere and replaced with the new Sh.M LiveDub icon in the app, Windows installer and launcher, Chrome extension, Android launcher, Linux packages, macOS app bundle, control panel and website. All extension buttons (download, pair, detect hardware, refresh and every other action) now use the dark app theme instead of the white browser-default style. Video dubbing now has source-language and target-language selectors (automatic source detection included). Model size is selectable before download: Automatic chooses a light model for weak systems and the large model for strong systems; Light, Balanced and Best quality can also be chosen manually. The panel shows the exact models and download size first and no longer starts a multi-gigabyte download by itself. Local engine is now 1.4.4. Windows now installs a real ShM-LiveDub.exe launcher with its own icon and AppUserModelID, so Start menu, taskbar, startup and Settings > Apps show Sh.M LiveDub instead of Windows Script Host.

آیکون قدیمی LiveDub همه‌جا حذف و آیکون جدید Sh.M LiveDub در برنامه، نصب‌کننده و لانچر ویندوز، افزونه کروم، لانچر اندروید، بسته‌های لینوکس، برنامه مک، پنل کنترل و سایت جایگزین شد. همه دکمه‌های افزونه (دانلود، اتصال، تشخیص سخت‌افزار، به‌روزرسانی و بقیه) حالا با تم تیره برنامه نمایش داده می‌شوند، نه استایل سفید پیش‌فرض مرورگر. در دوبله ویدیو انتخاب زبان مبدأ و مقصد اضافه شد (تشخیص خودکار مبدأ هم هست). حجم مدل قبل از دانلود قابل انتخاب است: حالت خودکار برای سیستم ضعیف مدل سبک و برای سیستم قوی مدل بزرگ می‌گیرد؛ سبک، متعادل و بهترین کیفیت هم دستی قابل انتخاب‌اند. پنل مدل‌ها و حجم دانلود را اول نشان می‌دهد و دیگر خودش دانلود چندگیگابایتی شروع نمی‌کند. نسخه موتور محلی 1.4.4 است. در ویندوز حالا لانچر واقعی ShM-LiveDub.exe با آیکون و هویت خودش نصب می‌شود تا منوی استارت، تسک‌بار، استارت‌آپ و فهرست برنامه‌ها Sh.M LiveDub را نشان دهند، نه Windows Script Host.

- **Windows:** `ShM-LiveDub-Setup-*.exe` (installer) or `shm-livdub-1.1.11-windows-x64.zip` (portable, bundled Node.js)
- **macOS (Apple Silicon):** `shm-livdub-1.1.11-macos-arm64.zip` or `.tar.gz` (bundled Node.js)
- **Linux:** `shm-livdub-local-runtime_*_amd64.deb`, `shm-livdub-1.1.11-linux-x64.tar.gz`, or the Linux runtime zip (bundled Node.js)
- **Chrome extension:** `shm-livdub-ai-1.1.11.zip`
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
