# Sh.M LiveDub AI v1.1.6.1

Live AI dubbing for Chrome tabs, video files, and Android, by Shayan Monavari (Sh.M) — https://shayanmonavari.ir/

## Download / دانلود

- **Windows:** `ShM-LiveDub-Setup-*.exe` (installer) or `shm-livdub-1.1.6.1-windows-x64.zip` (portable, bundled Node.js)
- **macOS (Apple Silicon):** `shm-livdub-1.1.6.1-macos-arm64.zip` or `.tar.gz` (bundled Node.js)
- **Linux:** `shm-livdub-local-runtime_*_amd64.deb`, `shm-livdub-1.1.6.1-linux-x64.tar.gz`, or the Linux runtime zip (bundled Node.js)
- **Chrome extension:** `shm-livdub-ai-1.1.6.zip`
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

222 tests pass, 5 skipped; 2 LAN tests require direct local-network access on the test machine. Online dubbing needs your own API key. Local models are downloaded from the control panel on first setup.

MIT License. Copyright (c) 2026 Shayan Monavari.
