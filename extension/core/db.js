/**
 * IndexedDB history for dubbing sessions. Only metadata is stored: no audio,
 * no transcripts beyond the line counter.
 */
import { LIMITS } from './constants.js';

const DB_NAME = 'shm_livdub_history';
const DB_VERSION = 1;
const STORE = 'sessions';

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('startedAt', 'startedAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('history-open-failed'));
  });
}

function done(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('history-tx-failed'));
    transaction.onabort = () => reject(transaction.error || new Error('history-tx-aborted'));
  });
}

export async function addSession(row) {
  const db = await openDb();
  try {
    const transaction = db.transaction(STORE, 'readwrite');
    transaction.objectStore(STORE).put(row);
    await done(transaction);
  } finally {
    db.close();
  }
  await pruneSessions();
}

export async function listSessions(limit = 50) {
  const db = await openDb();
  try {
    const transaction = db.transaction(STORE, 'readonly');
    const store = transaction.objectStore(STORE);
    const rows = await new Promise((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error('history-read-failed'));
    });
    await done(transaction);
    return rows.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)).slice(0, limit);
  } finally {
    db.close();
  }
}

export async function clearSessions() {
  const db = await openDb();
  try {
    const transaction = db.transaction(STORE, 'readwrite');
    transaction.objectStore(STORE).clear();
    await done(transaction);
  } finally {
    db.close();
  }
}

async function pruneSessions() {
  const rows = await listSessions(LIMITS.MAX_HISTORY_ROWS + 1);
  if (rows.length <= LIMITS.MAX_HISTORY_ROWS) return;
  const db = await openDb();
  try {
    const transaction = db.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    for (const row of rows.slice(LIMITS.MAX_HISTORY_ROWS)) store.delete(row.id);
    await done(transaction);
  } finally {
    db.close();
  }
}
