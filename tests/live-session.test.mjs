import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings } from '../extension/core/settings.js';
import { LiveTranslateSession } from '../extension/providers/gemini-live-translate.js';

/**
 * Fake WebSocket, so the real live session code runs in Node without a
 * network. Every frame the session sends is recorded for the assertions.
 */
class FakeSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static CONNECTING = 0;
  static CLOSING = 2;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = FakeSocket.CONNECTING;
    this.sent = [];
    this.abandoned = false;
    FakeSocket.instances.push(this);
  }

  send(text) {
    this.sent.push(JSON.parse(text));
  }

  close(code, reason) {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    if (this.onclose) this.onclose({ code: code || 1000, reason: reason || '', wasClean: true });
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    if (this.onopen) this.onopen();
  }

  message(object) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(object) });
  }

  drop(code = 1011) {
    this.readyState = FakeSocket.CLOSED;
    if (this.onclose) this.onclose({ code, reason: 'dropped', wasClean: false });
  }

  setupFrames() {
    return this.sent.filter((frame) => frame.setup).map((frame) => frame.setup);
  }

  audioFrames() {
    return this.sent.filter((frame) => frame.realtimeInput && frame.realtimeInput.audio);
  }
}

globalThis.WebSocket = FakeSocket;

const settings = normalizeSettings({
  session: { targetLang: 'fa', sourceLang: 'en' },
  audio: { voiceName: 'Kore' },
});

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function newSession(callbacks = {}) {
  FakeSocket.instances = [];
  return new LiveTranslateSession({
    model: 'gemini-3.5-live-translate-preview',
    settings,
    secret: 'test-key',
    callbacks,
  });
}

function live(session) {
  const socket = FakeSocket.instances[FakeSocket.instances.length - 1];
  socket.open();
  socket.message({ setupComplete: {} });
  return socket;
}

test('the first setup asks for session resumption', () => {
  const session = newSession();
  session.buildSetup({ relaxed: false, sessionHandle: 'h1' });
  const setup = session.buildSetup({ relaxed: false });
  assert.deepEqual(setup.sessionResumption, {}, 'resumption must be requested without a handle');
  assert.deepEqual(
    session.buildSetup({ relaxed: false, sessionHandle: 'h1' }).sessionResumption,
    { handle: 'h1' },
  );
});

test('turn detection is tuned for dubbing and dropped in the relaxed setup', () => {
  const session = newSession();
  const tuned = session.buildSetup({ relaxed: false });
  assert.equal(tuned.realtimeInputConfig.automaticActivityDetection.disabled, false);
  assert.ok(tuned.realtimeInputConfig.automaticActivityDetection.silenceDurationMs <= 500);
  const relaxed = session.buildSetup({ relaxed: true });
  assert.equal(relaxed.realtimeInputConfig, undefined);
  assert.deepEqual(relaxed.sessionResumption, {});
});

test('the turn pause comes from the latency setting', () => {
  const custom = new LiveTranslateSession({
    model: 'gemini-3.5-live-translate-preview',
    settings: normalizeSettings({ advanced: { vadSilenceMs: 420 } }),
    secret: 'test-key',
  });
  const vad = custom.buildSetup({ relaxed: false }).realtimeInputConfig.automaticActivityDetection;
  assert.equal(vad.silenceDurationMs, 420);
  assert.ok(vad.prefixPaddingMs <= 100);
});

test('audio buffered before the socket is live is mostly thrown away', async () => {
  const session = newSession();
  const starting = session.start();
  // 2 seconds of tab audio arrive while the handshake is still open.
  for (let i = 0; i < 20; i += 1) session.pushAudio(new Int16Array(1600).fill(100));
  const socket = live(session);
  await starting;
  assert.equal(session.state, 'live');
  const frames = socket.audioFrames();
  assert.ok(frames.length >= 1, 'the newest audio must be sent');
  assert.ok(frames.length <= 5, `stale audio must be dropped, sent ${frames.length} chunks`);
  assert.ok(session.droppedStaleMs > 1000, 'the drop is reported');
});

test('audio goes to the socket once the session is live', async () => {
  const session = newSession();
  const starting = session.start();
  const socket = live(session);
  await starting;
  session.pushAudio(new Int16Array(1600).fill(500));
  assert.equal(socket.audioFrames().length, 1);
});

test('a goAway followed by the close opens only one new socket', async () => {
  const session = newSession();
  const starting = session.start();
  const socket = live(session);
  await starting;
  socket.message({ goAway: { timeLeftMs: 1000 } });
  socket.drop(1001);
  await wait(700);
  assert.equal(FakeSocket.instances.length, 2, 'one reconnect, not two');
  FakeSocket.instances[1].open();
  assert.equal(FakeSocket.instances[1].setupFrames().length, 1);
  session.stop();
});

test('a refused setup field is retried once without the tuning', async () => {
  const session = newSession();
  const starting = session.start();
  const first = FakeSocket.instances[0];
  first.open();
  const firstSetup = first.setupFrames()[0];
  assert.ok(firstSetup.realtimeInputConfig, 'the tuned setup is tried first');
  first.message({
    error: { status: 'INVALID_ARGUMENT', message: 'realtimeInputConfig is not supported' },
  });
  await wait(10);
  assert.equal(FakeSocket.instances.length, 2, 'the session retries with a relaxed setup');
  const second = FakeSocket.instances[1];
  second.open();
  const secondSetup = second.setupFrames()[0];
  assert.equal(secondSetup.realtimeInputConfig, undefined);
  assert.equal(secondSetup.model, 'models/gemini-3.5-live-translate-preview');
  second.message({ setupComplete: {} });
  await starting;
  assert.equal(session.state, 'live');
  session.stop();
});

test('a handshake that never completes is retried without the tuning', async () => {
  FakeSocket.instances = [];
  const session = new LiveTranslateSession({
    model: 'gemini-3.5-live-translate-preview',
    settings,
    secret: 'test-key',
    setupTimeoutMs: 40,
  });
  const starting = session.start();
  await wait(70);
  assert.equal(FakeSocket.instances.length, 2, 'the tuned setup is retried relaxed');
  FakeSocket.instances[1].open();
  const setup = FakeSocket.instances[1].setupFrames()[0];
  assert.equal(setup.realtimeInputConfig, undefined);
  FakeSocket.instances[1].message({ setupComplete: {} });
  await starting;
  assert.equal(session.state, 'live');
  session.stop();
});

test('a mid-session invalid request is fatal, so the model can be swapped', async () => {
  const errors = [];
  const session = newSession({ onError: (event) => errors.push(event) });
  const starting = session.start();
  live(session);
  await starting;
  FakeSocket.instances[0].message({
    error: { status: 'INVALID_ARGUMENT', message: 'model does not support audio output' },
  });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].kind, 'invalid');
  assert.equal(errors[0].fatal, true);
  session.stop();
});

test('reconnect keeps the resume handle the server sent', async () => {
  const session = newSession();
  const starting = session.start();
  const socket = live(session);
  await starting;
  socket.message({ sessionResumptionUpdate: { resumable: true, newHandle: 'handle-42' } });
  socket.drop(1011);
  await wait(700);
  FakeSocket.instances[1].open();
  const resumed = FakeSocket.instances[1].setupFrames()[0];
  assert.deepEqual(resumed.sessionResumption, { handle: 'handle-42' });
  session.stop();
});
