/**
 * Local encryption for API keys.
 *
 * The AES-GCM CryptoKey is generated as non-extractable and stored as a
 * CryptoKey object in IndexedDB. Code (and any script that reads extension
 * storage) can use it to decrypt, but cannot export the raw key material.
 * This is local protection only: a key still never leaves the device, and no
 * key is ever written to the source tree.
 */

const DB_NAME = 'shm_livdub_secure';
const STORE = 'crypto';
const MASTER_ID = 'master';

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('idb-open-failed'));
  });
}

function tx(db, mode) {
  return db.transaction(STORE, mode).objectStore(STORE);
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('idb-request-failed'));
  });
}

async function getMasterKey() {
  const db = await openDb();
  try {
    const existing = await reqToPromise(tx(db, 'readonly').get(MASTER_ID));
    if (existing) return existing;
    const generated = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    await new Promise((resolve, reject) => {
      const store = tx(db, 'readwrite');
      const request = store.put(generated, MASTER_ID);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error('idb-put-failed'));
    });
    return generated;
  } finally {
    db.close();
  }
}

function toBase64(bytes) {
  let binary = '';
  const view = new Uint8Array(bytes);
  const step = 0x8000;
  for (let i = 0; i < view.length; i += step) {
    binary += String.fromCharCode.apply(null, view.subarray(i, i + step));
  }
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** @returns {Promise<{v:number, iv:string, ct:string}>} */
export async function encryptSecret(plainText) {
  const key = await getMasterKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(String(plainText));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return { v: 1, iv: toBase64(iv), ct: toBase64(ct) };
}

export async function decryptSecret(blob) {
  if (!blob || typeof blob.ct !== 'string' || typeof blob.iv !== 'string') {
    throw new Error('secret-blob-invalid');
  }
  const key = await getMasterKey();
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(blob.iv) },
    key,
    fromBase64(blob.ct),
  );
  return new TextDecoder().decode(plain);
}

/** Reset all stored secrets (used by "remove all keys"). */
export async function clearSecureStore() {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const store = tx(db, 'readwrite');
    const request = store.delete(MASTER_ID);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error('idb-delete-failed'));
  });
  db.close();
}
