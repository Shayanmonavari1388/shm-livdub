/**
 * Outbound webhooks through Svix.
 *
 * When SVIX_API_KEY is set, key runtime events go to Svix. Svix signs every
 * message to the Standard Webhooks spec, retries failed deliveries and keeps
 * delivery logs. Without the key nothing is sent.
 */
import { Svix } from 'svix';

export const WEBHOOK_APP_NAME = 'shm-livdub';

let cached = null;

function apiKey() {
  return String(process.env.SVIX_API_KEY || '').trim();
}

export function webhooksEnabled() {
  return Boolean(apiKey());
}

function client() {
  const key = apiKey();
  if (!key) return null;
  if (!cached || cached.key !== key) {
    cached = { key, svix: new Svix(key), appId: null };
  }
  return cached;
}

async function appIdFor(state) {
  if (!state.appId) {
    const app = await state.svix.application.getOrCreate({ name: WEBHOOK_APP_NAME });
    state.appId = app.id;
  }
  return state.appId;
}

/**
 * Send one event to the customer endpoints. Never throws.
 * Returns { ok, skipped?, reason?, id?, error? }.
 */
export async function sendWebhook(eventType, payload) {
  const state = client();
  if (!state) return { ok: false, skipped: true, reason: 'svix-not-configured' };
  try {
    const appId = await appIdFor(state);
    const message = await state.svix.message.create(appId, {
      eventType,
      payload: payload && typeof payload === 'object' ? payload : { value: payload },
    });
    return { ok: true, id: message.id };
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : 'svix-send-failed' };
  }
}
