# شناسنامهٔ نرم‌افزار — Sh.M LiveDub AI

## اطلاعات کلی
- **نام:** Sh.M LiveDub AI
- **نام کوتاه:** Sh.M LiveDub
- **نسخه:** 1.1.6 (runtime) / 1.0.0 (Android)
- **سازنده:** شایان منوری (Shayan Monavari)
- **وب‌سایت:** https://shayanmonavari.ir/
- **مجوز:** MIT
- **زبان‌ها:** فارسی، انگلیسی

## بسته‌ها
- **افزونهٔ Chrome (MV3):** `extension/` — `shm-livdub-ai-1.1.6.zip`
- **موتور محلی:** `runtime/` — `shm-livdub-local-runtime-1.4.0.zip` (Node همراه)
- **Linux:** `shm-livdub-local-runtime-1.4.0-linux-x64.tar.gz` + `.deb` (amd64)
- **Windows:** `ShM-LiveDub-Setup-1.4.0.exe` (Inno Setup)
- **Android:** `shm-livdub-android-1.0.0.apk` (minSdk 29, target 34)

## شناسه‌ها
- **پکیج Android:** `com.shm.livdub`
- **namespace:** `com.shm.livdub`
- **alias کلید امضا:** `shmlivdub`
- **رمز keystore:** `shmlivdub` (فقط برای بیلد محلی؛ در production امن نگه دارید)

## مجوزهای Android
INTERNET, RECORD_AUDIO, FOREGROUND_SERVICE, FOREGROUND_SERVICE_MEDIA_PROJECTION, FOREGROUND_SERVICE_MICROPHONE, POST_NOTIFICATIONS.

## پورت‌ها / مسیرها
- موتور محلی: 127.0.0.1:8747 (LAN با `--lan`)
- مدل‌ها: `~/.shm-livdub/models`
- خروجی ویدیو: `Download/ShMLiveDub`

## وابستگی‌ها
- Node.js (همراه بستهٔ runtime)
- ffmpeg (همراه / نصب‌شده)
- JDK 17 + Android SDK 34 (برای بیلد Android)
