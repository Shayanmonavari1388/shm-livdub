# نسخه‌های دسکتاپ: ویندوز، لینوکس و بسته‌ی گیت‌هاب

این سند می‌گوید چطور ستاپ ویندوز، بسته‌ی لینوکس و بسته‌ی منبع گیت‌هاب را بسازید و چه چیزی واقعاً آزمایش شده است.

## ۱. ستاپ ویندوز با Inno Setup

### ساختن

روی ویندوز این دو برنامه لازم است:

- [Inno Setup 6](https://jrsoftware.org/isdl.php) (فایل `ISCC.exe`).
- اینترنت برای دانلود یک‌باره‌ی Node.js پرتابل.

سپس `installer\windows\build-setup.bat` را دوبار کلیک کنید (یا در ترمینال اجرا کنید). این فایل:

1. نسخه‌ی Node.js (`v26.15.1`) را یک بار در `build\cache` دانلود می‌کند و فقط `node.exe` را برمی‌دارد.
2. نسخه‌ی برنامه را از `runtime\package.json` می‌خواند.
3. موتور محلی را در `installer\windows\staging` کنار هم می‌چیند: `node\node.exe`، `runtime\` (کد، پنل، `start-windows.cmd`).
4. با `ISCC.exe` فایل `livdub-runtime.iss` را کامپایل می‌کند.
5. خروجی را می‌نویسد: `dist\ShM-LiveDub-Setup-<version>.exe`.

### نصب‌کننده چه می‌کند

| مورد | توضیح |
| --- | --- |
| محل نصب | `%LOCALAPPDATA%\Programs\ShM LiveDub` — بدون درخواست مدیر (UAC) |
| Node.js | همراه برنامه است؛ کاربر چیزی نصب نمی‌کند |
| میان‌بر منوی استارت | «Sh.M LiveDub - Local Engine» در پوشه‌ی Sh.M LiveDub |
| میان‌بر دسکتاپ | پیش‌فرض روشن؛ قابل برداشتن در صفحه‌ی کارها |
| شروع با ویندوز | پیش‌فرض روشن؛ در پوشه‌ی Startup کاربر |
| باز شدن بدون پنجره‌ی سیاه | `start-hidden.vbs` موتور را بی‌صدا اجرا می‌کند و پنل در پنجره‌ی Edge/Chrome باز می‌شود |
| اجرای دوباره | کلیک دوباره روی میان‌بر فقط پنل را باز می‌کند؛ سرور دوباره راه نمی‌افتد |
| حذف برنامه | «Remove Sh.M LiveDub» در منوی استارت؛ فقط همان پردازش موتور را می‌بندد |
| مدل‌ها | در `%USERPROFILE%\.shm-livdub` می‌مانند و با حذف برنامه پاک نمی‌شوند |
| مجوز | فایل `LICENSE` (MIT) در صفحه‌ی نصب و در پوشه‌ی برنامه نشان داده می‌شود |

پارامتر نسخه را می‌توان دستی هم داد:

```bat
ISCC.exe /DAppVersion=1.4.0 installer\windows\livdub-runtime.iss
```

اگر `build-setup.bat` را بدون staging اجرا کنید، ISCC خطای فایل پیدا نکردن می‌دهد؛ همیشه فایل `.bat` را اجرا کنید.

## ۲. بسته‌ی لینوکس

### فایل نصبی .deb (نصب بدون ترمینال)

```bash
npm run build:deb
```

خروجی‌ها:

- `dist/shm-livdub-local-runtime_<version>_amd64.deb` (روی ARM64 نام `arm64` می‌شود)
- `dist/shm-livdub-local-runtime_<version>_amd64.deb.sha256`

این بسته Node.js و موتور و آیکون را دارد و این‌ها را نصب می‌کند:

| مورد | مسیر |
| --- | --- |
| برنامه | `/opt/shm-livdub/` (شامل `runtime/`، `node/`، `icons/`، `livdub-runtime`) |
| فرمان | `/usr/bin/livdub-runtime` (پیوند نمادین) |
| میان‌بر منو | `/usr/share/applications/shm-livdub.desktop` |
| آیکون | `/usr/share/icons/hicolor/128x128/apps/shm-livdub.png` |
| مستندات | `/usr/share/doc/shm-livdub-local-runtime/` |

**نصب:** روی اوبونتو، دبیان، مینت و دیگر توزیع‌های خانواده‌ی دبیان فایل `.deb` را دوبار کلیک کنید (یا در «Software» باز کنید) و «Install» را بزنید. مدیر بسته رمز کاربر را می‌پرسد. روی اوبونتو ۲۴.۰۴+ اگر دوبار کلیک باز نشد، فایل را با «App Center» باز کنید. بعد از نصب، «Sh.M LiveDub - Local Engine» در منوی برنامه‌ها ظاهر می‌شود و پنل را در پنجره‌ی مرورگر باز می‌کند.

حذف: از مرکز نرم‌افزار یا `sudo dpkg -r shm-livdub-local-runtime`. مدل‌ها و تنظیمات در `~/.shm-livdub` می‌مانند.

نیازها: کتابخانه‌های پایه‌ی سیستم (`libc6`، `libstdc++6`، `libatomic1`، `libgcc-s1`) و برای باز شدن پنل یک مرورگر (Chromium/Chrome برای پنجره‌ی برنامه‌مانند، وگرنه مرورگر پیش‌فرض).

### بسته‌ی tar.gz

### ساختن

```bash
npm run build:linux
# یا: bash installer/linux/build-linux.sh
```

خروجی‌ها:

- `dist/shm-livdub-local-runtime-<version>-linux-x64.tar.gz` (برای ARM64 نام `linux-arm64` می‌شود)
- `dist/shm-livdub-local-runtime-<version>-linux-x64.tar.gz.sha256`

اسکریپت نسخه‌ی Node.js (`v26.15.1`) را یک بار در `build/cache` دانلود می‌کند و فقط `node` را داخل بسته می‌گذارد؛ پس کاربر به Node جداگانه نیاز ندارد.

### نصب

```bash
tar -xzf shm-livdub-local-runtime-1.4.0-linux-x64.tar.gz
cd shm-livdub-local-runtime-1.4.0-linux-x64
./install.sh              # نصب برای همین کاربر + میان‌بر منوی برنامه‌ها
./install.sh --autostart  # همان، به‌علاوه اجرای خودکار در ورود به سیستم
```

`install.sh` این کارها را می‌کند:

| مورد | مسیر |
| --- | --- |
| پوشه‌ی برنامه | `~/.local/share/shm-livdub` |
| فرمان | `~/.local/bin/livdub-runtime` (پیوند نمادین) |
| میان‌بر منو | `~/.local/share/applications/shm-livdub.desktop` |
| شروع خودکار (اختیاری) | `~/.config/autostart/shm-livdub.desktop` |

بعد از نصب، «Sh.M LiveDub - Local Engine» را از منوی برنامه‌ها باز کنید. پنل در پنجره‌ی Chromium/Chrome یا مرورگر پیش‌فرض باز می‌شود و اولین اجرا خودش مدل‌های مناسب همین کامپیوتر را دانلود می‌کند.

```bash
~/.local/bin/livdub-runtime serve --open
~/.local/bin/livdub-runtime detect
~/.local/bin/livdub-runtime models
```

حذف برنامه (مدل‌های `~/.shm-livdub` می‌مانند):

```bash
~/.local/share/shm-livdub/uninstall.sh
```

## ۳. بسته‌ی گیت‌هاب

### بسته‌ی منبع

```bash
npm run zip
```

می‌سازد:

- `dist/shm-livdub-ai-<version>.zip` — افزونه (همان پوشه‌ی `extension`)
- `dist/shm-livdub-local-runtime-<version>.zip` — موتور محلی
- `dist/shm-livdub-source-<version>.zip` — کل درخت منبع: افزونه، موتور، `installer/`، `.github/`، `tests/`، `docs/`، `LICENSE`؛ بدون `dist`، `build`، `.git` و `node_modules`
- `dist/shm-livdub-complete-<version>.zip` — زیپ کامل برای تحویل: هر پروژه یک زیپ جداست و داخل آن‌ها فایل‌های ساخته‌شده هم هست:
  - `android/shm-livdub-android-<apk>.zip` — پروژه‌ی اندروید + فایل APK امضاشده در `apk/`
  - `extension/shm-livdub-ai-<version>.zip` — افزونه‌ی کروم
  - `runtime/shm-livdub-local-runtime-<version>.zip` — موتور محلی
  - `linux/shm-livdub-local-runtime-<version>-linux-x64.zip` — بسته‌ی لینوکس با Node (اگر `npm run build:linux` قبلاً اجرا شده باشد)
  - `linux/shm-livdub-local-runtime_<version>_amd64.deb` (+ `.sha256`) — فایل نصبی لینوکس (اگر `npm run build:deb` قبلاً اجرا شده باشد)
  - `windows/shm-livdub-windows-installer.zip` — اسکریپت‌های ستاپ ویندوز
  - `docs/shm-livdub-docs-<version>.zip` — مستندات
  - `source/shm-livdub-source-<version>.zip` — کل کد منبع
  - `README.txt` — راهنمای محتویات زیپ

### اجرای خودکار گیت‌هاب

| فایل | کار |
| --- | --- |
| `.github/workflows/ci.yml` | در هر push و pull request روی Ubuntu و Windows: `npm run check` و `npm test` |
| `.github/workflows/release.yml` | با برچسب `v*` یا اجرای دستی: تست‌ها → ساخت zipها، بسته‌ی لینوکس و ستاپ ویندوز → ساخت GitHub Release با همه‌ی فایل‌ها |

مراحل انتشار یک نسخه:

```bash
git tag v1.4.0
git push origin v1.4.0
```

خروجی Release شامل این‌هاست: `shm-livdub-ai-*.zip`، `shm-livdub-local-runtime-*.zip`، `shm-livdub-source-*.zip`، `shm-livdub-complete-*.zip`، `shm-livdub-local-runtime-*-linux-x64.tar.gz` (+ `.sha256`)، `shm-livdub-local-runtime_*_amd64.deb` (+ `.sha256`) و `ShM-LiveDub-Setup-*.exe`.

در بیلد ویندوز، گیت‌هاب Inno Setup 6 را با `choco install innosetup` نصب می‌کند و سپس `installer\windows\build-setup.bat` را اجرا می‌کند.

### کارهایی که باید خودتان روی مخزن گیت‌هاب انجام دهید

1. مخزن تازه بسازید و محتوای پروژه (یا `shm-livdub-source-*.zip` خارج‌شده) را در شاخه‌ی `main` بگذارید.
2. یک برچسب مثل `v1.4.0` بفرستید تا workflow انتشار اجرا شود.
3. اگر Release خودکار اجازه نخواست، در Settings → Actions → General، مقدار Workflow permissions را روی «Read and write permissions» بگذارید.

## ۴. قابلیت‌های پنل گرافیکی (نسخه ۱.۴.۰)

پنل در `http://127.0.0.1:8747/ui` از خود سرور سرو می‌شود و ظاهر و رفتار آن روی ویندوز و لینوکس یکی است:

- وضعیت آماده‌بودن و قطعه‌های کم، با نصب خودکار در اولین اجرا
- جدول سخت‌افزار: سیستم‌عامل، پردازنده، حافظه، کارت گرافیک، موتورهای گرم
- نتیجه‌ی اندازه‌گیری واقعی، دکمه‌ی اندازه‌گیری سرعت و باز کردن پوشه‌ی مدل‌ها
- آزمون ترجمه و پخش صدا
- فهرست مدل‌ها از کوچک به بزرگ با نصب و حذف
- **کپی کد اتصال**
- **خاموش کردن موتور** (سرور و مدل‌های گرم را می‌بندد)
- **دوبله‌ی ویدیو و ذخیره‌ی آن**: انتخاب فایل ویدیو، روش آفلاین یا آنلاین (سرویس سازگار OpenAI)، پیشرفت زنده، پخش و ذخیره‌ی MP4 و SRT، و فهرست خروجی‌های قبلی — راهنما: [video-dubbing-fa.md](video-dubbing-fa.md)
- اگر موتور از قبل روشن باشد، اجرای دوباره‌ی برنامه فقط پنل را باز می‌کند

## ۵. چه چیزی آزمایش شده و چه چیزی نه

آزمایش‌شده روی این ماشین (لینوکس):

- ساخت واقعی بسته‌ی لینوکس با `npm run build:linux` و دانلود Node داخل آن.
- ساخت واقعی فایل نصبی `.deb` با `npm run build:deb`؛ `dpkg-deb -I` مشخصات کنترلی و وابستگی‌ها را درست نشان داد و `dpkg-deb -c` مسیرها و مجوزها را تأیید کرد. بسته را در پوشه‌ی موقت باز کردم؛ فرمان نصب‌شده با Node همراه بالا آمد، `/v1/health` جواب داد و میان‌بر منو و آیکون سر جای خود بودند.
- **نصب واقعی `.deb` با `dpkg -i` یا مرکز نرم‌افزار و باز کردن از منوی برنامه‌ها آزمایش نشد**؛ این ماشین نه root دارد و نه محیط گرافیکی. لطفاً بعد از نصب روی سیستم خودتان یک بار از منو باز کنید.
- اجرای بسته‌ی خارج‌شده با Node همراه: `health` نسخه ۱.۳.۲ را داد، `/ui` دکمه‌های تازه را داشت، `POST /v1/shutdown` موتور را بست و پورت آزاد شد.
- `install.sh --autostart` روی یک HOME موقت: پیوند `~/.local/bin/livdub-runtime`، میان‌بر منو و فایل شروع خودکار ساخته شدند؛ فرمان نصب‌شده موتور را بالا آورد.
- `uninstall.sh`: پیوند، پوشه‌ی برنامه و میان‌بر منو پاک شدند.
- اجرای دوباره‌ی `serve` روی پورت مشغول: پیام «already running» با کد خروج ۰.
- آزمون‌های خودکار `tests/installer.test.mjs`: درستی ارجاع‌های `.iss`، هم‌خوانی نسخه، CRLF فایل‌های ویندوز، ساختار فایل ICO و اسکریپت‌های لینوکس و workflowها.
- ۱۹۵ آزمون پروژه قبول؛ `node tools/check.mjs` پاس.

آزمایش‌نشده:

- **کامپایل واقعی ستاپ ویندوز:** این ماشین لینوکس است و Inno Setup و ویندوز ندارد. فایل `ShM-LiveDub-Setup-*.exe` هنوز ساخته نشده؛ باید روی ویندوز با `build-setup.bat` ساخته شود.
- **نصب و اجرای ستاپ روی ویندوز واقعی:** میان‌بر منو، دسکتاپ، Startup، `wscript.exe` و حذف پردازش با PowerShell دیده نشدند.
- **اجرای GitHub Actions:** workflowها فقط از نظر ساختار بررسی شدند؛ در گیت‌هاب اجرا نشدند.
- **پنل گرافیکی با دکمه‌های تازه در مرورگر:** مسیرها و متن صفحه با آزمون بررسی شد، ولی ظاهر دکمه‌های جدید با چشم دیده نشد.
- باز شدن پنجره‌ی `--app` مرورگر و `xdg-open` در دسکتاپ واقعی آزمایش نشد.

برای دیدن وضعیت کامل موتور محلی به [local-engine-fa.md](local-engine-fa.md) و برای گزارش آزمون‌ها به [test-report-fa.md](test-report-fa.md) نگاه کنید.
