/**
 * Provider registry. Add a provider in three steps:
 *   1. create providers/my-provider.js that exports `descriptor` and `createSession`
 *   2. import it here and add it to the list
 *   3. add its id to PROVIDER_IDS in core/constants.js
 * The core never needs to change.
 */
import * as liveTranslate from './gemini-live-translate.js';
import * as liveConversational from './gemini-live-conversational.js';
import * as geminiCascade from './gemini-cascade.js';
import * as openaiCascade from './openai-compatible-cascade.js';
import * as localRuntime from './local-runtime.js';

const MODULES = [localRuntime, liveTranslate, liveConversational, geminiCascade, openaiCascade];

const byId = new Map();
for (const module of MODULES) {
  if (module.descriptor && typeof module.createSession === 'function') {
    byId.set(module.descriptor.id, module);
  }
}

export function listProviders() {
  return MODULES.map((m) => m.descriptor);
}

export function getProvider(id) {
  return byId.get(id) || null;
}

export function providerDescriptor(id) {
  const provider = byId.get(id);
  return provider ? provider.descriptor : null;
}

export function isRealtime(id) {
  const descriptor = providerDescriptor(id);
  return Boolean(descriptor && descriptor.kind === 'realtime');
}

/**
 * Build a session for a provider id and model.
 * @param {{providerId:string, model:string, settings:object, secret:string, callbacks:object}} options
 */
export function createProviderSession({ providerId, model, settings, secret, callbacks, ...extra }) {
  const provider = byId.get(providerId);
  if (!provider) throw new Error(`provider-not-found:${providerId}`);
  // Extra options (for example the online key of a hybrid plan) must reach the
  // session. They were dropped here, so hybrid online stages had no key.
  return provider.createSession({ model, settings, secret, callbacks, ...extra });
}

/** Fallback order used when a key's model cannot be used. */
export const FALLBACK_ORDER = [
  'gemini-live-translate',
  'gemini-live-conversational',
  'gemini-cascade',
  'openai-compatible-cascade',
];
