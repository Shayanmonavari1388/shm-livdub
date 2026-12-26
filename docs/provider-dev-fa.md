# راهنمای افزودن سرویس‌دهنده‌ی جدید

افزودن سرویس جدید سه مرحله دارد و به هسته دست نمی‌زند.

## ۱. شناسه را اضافه کنید

در `extension/core/constants.js` شناسه را به `PROVIDER_IDS` اضافه کنید و در صورت نیاز مدل پیش‌فرض را در `DEFAULT_MODELS` بگذارید.

```js
export const PROVIDER_IDS = {
  // …
  MY_PROVIDER: 'my-provider',
};
```

## ۲. آداپتر را بنویسید

دو پایه‌ی آماده در `extension/providers/base.js` وجود دارد:

- `LiveProviderSession` برای سرویس‌های WebSocket بلادرنگ. مدیریت اتصال، اتصال دوباره، `GoAway`، بازیابی جلسه و صف صدا در همین پایه انجام می‌شود.
- `CascadeProviderSession` برای سرویس‌های HTTP که قطعه‌ی صدا را می‌گیرند و متن یا صدا برمی‌گردانند. برش با سکوت و صف پردازش در پایه است.

نمونه‌ی آداپتر بلادرنگ:

```js
import { LiveProviderSession } from './base.js';

export const descriptor = {
  id: 'my-provider',
  kind: 'realtime',            // یا 'cascade'
  labelEn: 'My live service',
  labelFa: 'سرویس زنده‌ی من',
  defaultModel: 'my-model-id',
  suggestedModels: ['my-model-id'],
  supportsVoice: true,
  supportsGlossary: true,
  noteFa: 'توضیح کوتاه برای کاربر',
};

class MySession extends LiveProviderSession {
  buildUrl() {
    return `wss://example.com/live?token=${encodeURIComponent(this.secret)}`;
  }

  buildSetup(extra = {}) {
    return {
      model: this.model,
      language: this.settings.session.targetLang,
      // هر چیزی که سرویس شما لازم دارد
      ...(extra.sessionHandle ? { resume: extra.sessionHandle } : {}),
    };
  }

  handleServerContent(content) {
    // content.modelTurn برای صدا در پایه پردازش می‌شود.
    if (content.inputTranscription?.text) {
      const { text, changed } = this.buffers.source.push(content.inputTranscription.text);
      if (changed) this.cb.onSubtitle({ stream: 'source', text, final: false });
    }
  }
}

export function createSession(options) {
  return new MySession(options);
}
```

نمونه‌ی آداپتر زنجیره‌ای:

```js
import { CascadeProviderSession } from './base.js';

class MyCascade extends CascadeProviderSession {
  async translateSegment(int16) {
    const wav = toWav(int16);            // ورودی: PCM 16 کیلوهرتز
    const text = await myStt(wav);       // متن اصلی
    this.cb.onSubtitle({ stream: 'source', text, final: true });
    const target = await myTranslate(text, this.settings.session.targetLang);
    this.cb.onSubtitle({ stream: 'target', text: target, final: true });
    const audio = await myTts(target);   // {"pcm": Int16Array, "sampleRate": 24000}
    this.cb.onAudio(audio);
  }
}
```

### قرارداد callbackها

| callback | ورودی | کاربرد |
| --- | --- | --- |
| `onStatus` | `{state, message}` | وضعیت در پنجره‌ی افزونه |
| `onAudio` | `{pcm: Int16Array, sampleRate}` | پخش دوبله |
| `onSubtitle` | `{stream:'source'\|'target', text, final}` | زیرنویس |
| `onUsage` | `{inputTokens, outputTokens, totalTokens}` | شمارش مصرف |
| `onError` | `{kind, message, fatal}` | خطا و سیاست failover |
| `onStats` | `{sentBytes, recvBytes, reconnects}` | آمار |
| `onInterrupt` | `{reason}` | خالی‌کردن بافر پخش |
| `onKeyFailover` | — | درخواست کلید تازه از Service Worker |

### قواعد مهم

- `kind` را درست اعلام کنید. مدل متنی را `realtime` معرفی نکنید.
- خطا را با `kind` درست گزارش کنید: `auth`، `quota`، `rate`، `transient`، `invalid`.
- هیچ کلیدی را در لاگ چاپ نکنید. از `core/logger.js` استفاده کنید که متن را پاک‌سازی می‌کند.
- کد از راه دور بارگذاری نکنید. Chrome Web Store این را ممنوع می‌کند.
- اگر سرویس شما دامنه‌ی دیگری لازم دارد، آن را در `host_permissions` یا `optional_host_permissions` بگذارید و در تنظیمات با `chrome.permissions.request` بگیرید.

## ۳. در ثبت‌کننده اضافه کنید

در `extension/providers/registry.js`:

```js
import * as myProvider from './my-provider.js';
const MODULES = [liveTranslate, liveConversational, geminiCascade, openaiCascade, myProvider];
```

اگر سرویس شما در زنجیره‌ی جایگزین هم باید باشد، آن را به `FALLBACK_ORDER` اضافه کنید.

## ۴. تست

1. `node --check` روی فایل‌های جدید.
2. `npm run check` و `npm test`.
3. یک تست واحد برای `buildSetup` یا `translateSegment` بنویسید؛ نمونه در `tests/providers.test.mjs`.
4. در صفحه‌ی **تست و عیب‌یابی** افزونه، با کلید واقعی اتصال را بررسی کنید.

## یادآوری درباره‌ی مدل‌ها

نام مدل‌ها تغییر می‌کند. پیش از استفاده، مستندات رسمی سرویس‌دهنده را ببینید. افزونه با فراخوانی فهرست مدل‌ها (`GET /v1beta/models`) بررسی می‌کند که مدل انتخابی واقعاً از `bidiGenerateContent` پشتیبانی می‌کند؛ همین کار را برای سرویس خودتان هم انجام دهید.
