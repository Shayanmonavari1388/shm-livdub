# تست و انتشار Sh.M LiveDub

راهنمای گام‌به‌گام برای آزمایش روی دستگاه واقعی و انتشار بسته‌ها.

## ۱. تست روی گوشی واقعی (Android)

فایل: `dist/shm-livdub-android-1.0.0.apk` (SHA-256 جدید را با `sha256sum` بررسی کنید).

1. APK را به گوشی منتقل کنید (کابل، ایمیل یا ابر).
2. در گوشی: Settings → Security → «Install unknown apps» را برای مرورگر/فایل‌منیجر فعال کنید.
3. روی APK بزنید و نصب کنید.
4. اپ را باز کنید و بررسی کنید:
   - آیکون لانچر adaptive (دایره/مربع گوشه‌گرد) نمایش داده می‌شود.
   - مجوز ضبط صدا و اعلان درخواست می‌شود.
   - «شروع دوبلهٔ زنده» با میکروفون یک جملهٔ انگلیسی را ترجمه و فارسی پخش می‌کند.
   - «صدای دستگاه» با پخش ویدیو در یک برنامهٔ دیگر کار می‌کند (اجازهٔ ضبط صفحه/صدا).
   - دوبلهٔ ویدیو: انتخاب ویدیو، ارسال به کامپیوتر، ذخیره در `Download/ShMLiveDub` (MP4 + SRT).

## ۲. تست Gemini با کلید واقعی

1. در Freebuff: Settings → Project settings → Secrets، مقدار `GEMINI_API_KEY` را ذخیره کنید.
2. در ترمینال:
   ```
   GEMINI_API_KEY=<کلید> node -e "console.log(process.env.GEMINI_API_KEY ? 'set' : 'missing')"
   ```
3. اجرای تست:
   ```
   node android/hosttest/...   # یا HostChecks geminifile
   ```
   یا در اپ اندروید: تنظیمات Gemini → «تست کلید و انتخاب مدل».
4. کلید را هرگز در Git یا کد قرار ندهید.

## ۳. نصب واقعی .deb (لینوکس)

```
sudo dpkg -i dist/shm-livdub-local-runtime_1.4.0_amd64.deb
# یا دوبار کلیک در مرکز نرم‌افزار
```
بررسی: ورودی منو «Sh.M LiveDub - Local Engine»، آیکون hicolor، اجرای `livdub-runtime serve --open`، `/v1/health`.

## ۴. نصب واقعی .exe (ویندوز)

1. Inno Setup 6 را نصب کنید.
2. `installer\windows\build-setup.bat` را اجرا کنید.
3. `ShM-LiveDub-Setup-1.4.0.exe` را روی ویندوز اجرا کنید.
4. بررسی: میانبر دسکتاپ، منوی استارت، آیکون، اجرای موتور.

## ۵. CI روی GitHub

پس از push، تب Actions را بررسی کنید:
- job `test` روی ubuntu/windows.
- job `android` بیلد APK و Gradle.
- در release: jobهای `packages`, `android-apk`, `windows-setup`.

## ۶. پشتیبان‌گیری از کلید امضای Android

```
node tools/backup-keystore.mjs /media/usb/shm-livdub.jks
```
فایل را آفلاین نگه دارید. از دست دادن آن به‌روزرسانی اپ را غیرممکن می‌کند.

## ۷. بهبود سرعت موتور محلی

- اگر GPU دارید، مدل‌ها را با پشتیبانی GPU اجرا کنید (whisper.cpp با `-ngl`).
- از مدل‌های کوچک‌تر (Q4) استفاده کنید.
- CPU را در حالت performance بگذارید.

## ۸. QR code برای pair

فعلاً کد ۶ رقمی دستی وارد می‌شود. پیاده‌سازی QR (تولید در پنل، اسکن در اپ) به‌عنوان گام بعدی.

## ۹. دسترسی‌پذیری (a11y)

- پنل وب: labels، aria-live، کنتراست.
- اپ اندروید: contentDescription روی دکمه‌ها.
- متن بزرگ: تنظیمات سیستم را respxet کنید.

## ۱۰. گزارش خطا (opt-in)

پنل: دکمهٔ «کپی گزارش» گزارش نصب/ویدیو/سخت‌افزار را کپی می‌کند. برای گزارش خودکار، Sentry را با رضایت کاربر اضافه کنید.

## ۱۱. انتشار در Play Store / Chrome Web Store

- Play Store: حساب developer، listing (عنوان، توضیح، اسکرین‌شات، privacy policy)، آپلود APK/AAB.
- Chrome Web Store: بستهٔ افزونه، listing، privacy policy، پرداخت هزینهٔ ثبت.

## ۱۲. کاهش حجم APK

- R8/minify در build.gradle فعال است.
- از WebP برای آیکون استفاده کنید.
- `shrinkResources true` فعال است.

## ۱۳. ادامهٔ job ویدیو پس از قطع

فعلاً قطع = شکست. پیاده‌سازی checkpoint/resume در pipeline به‌عنوان گام بعدی.
