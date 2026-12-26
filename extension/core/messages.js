/**
 * Safe helpers around chrome.runtime messaging.
 * Every message is a plain JSON object: { type, payload }.
 */

export function sendRuntime(type, payload = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    try {
      chrome.runtime.sendMessage({ type, payload }, (response) => {
        // Reading lastError keeps Chrome quiet when no receiver exists.
        const err = chrome.runtime.lastError;
        if (err) done({ ok: false, error: err.message });
        else done(response || { ok: false, error: 'no-response' });
      });
    } catch (error) {
      done({ ok: false, error: error.message });
    }
  });
}

export function sendToTab(tabId, type, payload = {}) {
  return new Promise((resolve) => {
    if (!Number.isInteger(tabId)) return resolve({ ok: false, error: 'no-tab' });
    try {
      chrome.tabs.sendMessage(tabId, { type, payload }, (response) => {
        const err = chrome.runtime.lastError;
        if (err) resolve({ ok: false, error: err.message });
        else resolve(response || { ok: true });
      });
    } catch (error) {
      resolve({ ok: false, error: error.message });
    }
  });
}

export function isMessage(message, type) {
  return Boolean(message && typeof message === 'object' && message.type === type);
}

/** onMessage listener with async handler and a single response. */
export function onRuntimeMessage(type, handler) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isMessage(message, type)) return false;
    Promise.resolve(handler(message.payload || {}, sender))
      .then((result) => sendResponse(result === undefined ? { ok: true } : result))
      .catch((error) =>
        sendResponse({ ok: false, error: error && error.message ? error.message : String(error) }),
      );
    return true; // keep the channel open for the async response
  });
}
