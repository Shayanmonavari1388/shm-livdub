/**
 * Resumable model downloader with hash checking.
 *
 * Files go to <dest>.part and are renamed only after the size and the hash are
 * correct. A broken connection keeps the bytes already written, and the next
 * call asks the server for the rest with a Range header.
 */
import { createWriteStream, promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline as streamPipeline } from 'node:stream/promises';

const CHUNK_REPORT_MS = 200;

export async function fileSize(path) {
  try {
    const stat = await fs.stat(path);
    return stat.size;
  } catch {
    return 0;
  }
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  const handle = await fs.open(path, 'r');
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

/**
 * Download one file, resuming a previous partial file.
 * @param {{url:string, dest:string, sha256?:string|null, expectedBytes?:number|null,
 *          onProgress?:Function, fetchImpl?:Function, signal?:AbortSignal}} options
 */
export async function downloadFile({
  url,
  dest,
  sha256 = null,
  expectedBytes = null,
  onProgress = () => {},
  fetchImpl = globalThis.fetch,
  signal,
}) {
  if (!url) throw new Error('missing-url');
  await fs.mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;

  if (!sha256 && expectedBytes && (await fileSize(dest)) === expectedBytes) {
    return { ok: true, alreadyPresent: true, bytes: expectedBytes };
  }

  let start = await fileSize(part);
  if (expectedBytes && start > expectedBytes) {
    await fs.rm(part, { force: true });
    start = 0;
  }

  const headers = {};
  if (start > 0) headers.Range = `bytes=${start}-`;

  let response = await fetchImpl(url, { headers, signal });
  if (start > 0 && response.status === 200) {
    // The server ignored the Range header: start again from zero.
    await fs.rm(part, { force: true });
    start = 0;
  } else if (start > 0 && response.status !== 206) {
    throw new Error(`range-not-supported (${response.status})`);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`http-${response.status}${text ? `: ${text.slice(0, 120)}` : ''}`);
  }

  const total = expectedBytes || (start > 0 ? start + Number(response.headers.get('content-length') || 0) : Number(response.headers.get('content-length') || 0)) || null;

  let written = start;
  let lastReport = 0;
  const out = createWriteStream(part, { flags: start > 0 ? 'a' : 'w' });
  const body = Readable.fromWeb(response.body);
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      written += chunk.length;
      const now = Date.now();
      if (now - lastReport > CHUNK_REPORT_MS) {
        lastReport = now;
        onProgress({ bytes: written, total, resumedFrom: start });
      }
      callback(null, chunk);
    },
  });

  try {
    await streamPipeline(body, counter, out, { signal });
  } catch (error) {
    onProgress({ bytes: written, total, resumedFrom: start, error: error.message });
    throw error;
  }
  onProgress({ bytes: written, total, resumedFrom: start, done: true });

  if (total && written !== total) {
    throw new Error(`incomplete-download ${written}/${total}`);
  }

  let digest = null;
  if (sha256) {
    digest = await sha256File(part);
    if (digest.toLowerCase() !== String(sha256).toLowerCase()) {
      await fs.rm(part, { force: true });
      throw new Error(`sha256-mismatch expected ${sha256} got ${digest}`);
    }
  }

  await fs.rename(part, dest);
  return { ok: true, bytes: written, sha256: digest };
}

/** Small helper used by the server job runner. */
export function createJob(id, total) {
  return {
    id,
    state: 'running',
    total,
    done: 0,
    bytes: 0,
    totalBytes: 0,
    current: null,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
  };
}
