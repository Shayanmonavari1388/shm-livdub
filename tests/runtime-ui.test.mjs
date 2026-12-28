import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRuntimeServer } from '../runtime/src/server.js';

async function boot() {
  const home = await fs.mkdtemp(join(tmpdir(), 'livdub-ui-'));
  process.env.LIVDUB_HOME = home;
  process.env.LIVDUB_MODELS = join(home, 'models');
  process.env.LIVDUB_NO_OPEN = '1';
  const runtime = await startRuntimeServer({ port: 0, dir: join(home, 'models') });
  return { runtime, base: `http://127.0.0.1:${runtime.port}` };
}

test('the control panel loads without a token but its data stays guarded', async () => {
  const { runtime, base } = await boot();
  try {
    const page = await fetch(`${base}/ui`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const html = await page.text();
    assert.match(html, /Sh\.M LiveDub/);
    assert.match(html, /\/ui\/app\.js/);
    assert.match(html, /href="https:\/\/shayanmonavari\.ir\/"/);
    assert.match(html, /ساخته‌ی شایان منوری/);

    // The root address shows the same panel, so the browser opens it plainly.
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /Sh\.M LiveDub/);

    const css = await fetch(`${base}/ui/style.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    assert.match(html, /id="btn-copy"/);
    assert.match(html, /id="btn-stop"/);
    const script = await fetch(`${base}/ui/app.js`);
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
    const scriptText = await script.text();
    assert.match(scriptText, /\/v1\/shutdown/);
    assert.match(scriptText, /navigator\.clipboard/);
    assert.match(html, /id="setup-profile"/);
    assert.match(html, /خودکار بر اساس سیستم/);
    assert.match(html, /id="video-source"/);
    assert.match(html, /id="video-target"/);
    assert.match(scriptText, /selectedProfile\(\)/);
    assert.match(scriptText, /source, target/);
    assert.doesNotMatch(scriptText, /runSetup\(\{ automatic: true \}\)/);

    assert.equal((await fetch(`${base}/v1/status`)).status, 401);
    assert.equal((await fetch(`${base}/v1/open-folder`, { method: 'POST' })).status, 401);
  } finally {
    runtime.server.close();
  }
});

test('the panel shutdown button needs the token and asks the engine to stop', async () => {
  const home = await fs.mkdtemp(join(tmpdir(), 'livdub-ui-'));
  process.env.LIVDUB_HOME = home;
  process.env.LIVDUB_MODELS = join(home, 'models');
  process.env.LIVDUB_NO_OPEN = '1';
  let stopped = 0;
  const runtime = await startRuntimeServer({
    port: 0,
    dir: join(home, 'models'),
    onShutdown: () => {
      stopped += 1;
    },
  });
  const base = `http://127.0.0.1:${runtime.port}`;
  try {
    const denied = await fetch(`${base}/v1/shutdown`, { method: 'POST' });
    assert.equal(denied.status, 401);

    const answer = await fetch(`${base}/v1/shutdown`, {
      method: 'POST',
      headers: { 'x-livdub-token': runtime.token },
    });
    assert.equal(answer.status, 200);
    const body = await answer.json();
    assert.equal(body.ok, true);
    assert.equal(body.stopping, true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(stopped, 1);
  } finally {
    runtime.server.close();
  }
});

test('the panel pairs itself and every panel endpoint answers', async () => {
  const { runtime, base } = await boot();
  try {
    const paired = await (
      await fetch(`${base}/v1/pair/auto`, { method: 'POST', headers: { origin: base } })
    ).json();
    assert.equal(paired.ok, true);
    const auth = { 'x-livdub-token': paired.token };

    const status = await (await fetch(`${base}/v1/status`, { headers: auth })).json();
    assert.equal(status.ok, true);
    assert.match(status.pairingCode, /^\d{6}$/);

    const folder = await fetch(`${base}/v1/open-folder`, { method: 'POST', headers: auth });
    assert.equal(folder.status, 200);
    assert.equal((await folder.json()).dir, runtime.modelsDir);

    assert.equal((await fetch(`${base}/v1/unknown`)).status, 401);
  } finally {
    runtime.server.close();
  }
});
