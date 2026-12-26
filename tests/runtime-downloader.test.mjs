import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadFile, sha256File } from '../runtime/src/downloader.js';

/** A real HTTP server that supports Range requests. */
async function startFileServer(payload) {
  const server = http.createServer((req, res) => {
    const range = req.headers.range;
    if (range) {
      const start = Number(/bytes=(\d+)-/.exec(range)[1]);
      const rest = payload.subarray(start);
      res.writeHead(206, {
        'content-length': rest.length,
        'content-range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
      });
      res.end(rest);
      return;
    }
    res.writeHead(200, { 'content-length': payload.length });
    res.end(payload);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/model.bin` };
}

test('a partial file is resumed, not downloaded again', async () => {
  const payload = randomBytes(300 * 1024);
  const { server, url } = await startFileServer(payload);
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-dl-'));
  const dest = join(dir, 'model.bin');
  const part = `${dest}.part`;
  await fs.writeFile(part, payload.subarray(0, 100 * 1024));

  const events = [];
  const result = await downloadFile({
    url,
    dest,
    expectedBytes: payload.length,
    onProgress: (event) => {
      if (event.resumedFrom !== undefined) events.push(event.resumedFrom);
    },
  });
  server.close();
  assert.equal(result.ok, true);
  assert.equal(events[0], 100 * 1024, 'the download must start at the partial size');
  assert.deepEqual(await fs.readFile(dest), payload);
});

test('a bad sha256 removes the file instead of keeping broken weights', async () => {
  const payload = randomBytes(64 * 1024);
  const { server, url } = await startFileServer(payload);
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-dl-'));
  const dest = join(dir, 'model.bin');
  await assert.rejects(
    downloadFile({ url, dest, sha256: '00'.repeat(32) }),
    /sha256-mismatch/,
  );
  server.close();
  await assert.rejects(fs.stat(dest));
  await assert.rejects(fs.stat(`${dest}.part`));
});

test('the real hash of the file is checked and kept', async () => {
  const payload = randomBytes(32 * 1024);
  const digest = createHash('sha256').update(payload).digest('hex');
  const { server, url } = await startFileServer(payload);
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-dl-'));
  const dest = join(dir, 'model.bin');
  const result = await downloadFile({ url, dest, sha256: digest });
  server.close();
  assert.equal(result.sha256, digest);
  assert.equal(await sha256File(dest), digest);
});

test('a finished file is not downloaded twice', async () => {
  const payload = randomBytes(10 * 1024);
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-dl-'));
  const dest = join(dir, 'model.bin');
  await fs.writeFile(dest, payload);
  const result = await downloadFile({
    url: 'http://127.0.0.1:1/never',
    dest,
    expectedBytes: payload.length,
  });
  assert.equal(result.alreadyPresent, true);
});
