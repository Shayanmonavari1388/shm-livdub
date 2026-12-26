import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRuntimeServer } from '../runtime/src/server.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const JSON_JAR = join(ROOT, 'android', 'hosttest', 'lib', 'json.jar');
const SOURCES = [
  'Settings.java',
  'AudioCodec.java',
  'WebSocketClient.java',
  'GeminiProtocol.java',
  'GeminiLiveClient.java',
  'GeminiRest.java',
  'RuntimeClient.java',
].map((name) => join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'shm', 'livdub', name));
const HOST_CHECKS = join(ROOT, 'android', 'hosttest', 'HostChecks.java');

/** Java from JAVA_HOME, a PATH install, or the SDK folder used on this build machine. */
function findJava(name) {
  const homes = [];
  if (process.env.JAVA_HOME) homes.push(process.env.JAVA_HOME);
  for (const base of ['/tmp/android-build']) {
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base)) {
      if (entry.startsWith('jdk-17')) homes.push(join(base, entry));
    }
  }
  for (const home of homes) {
    const bin = join(home, 'bin', name);
    if (existsSync(bin)) return bin;
  }
  try {
    return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

const JAVA = findJava('java');
const JAVAC = findJava('javac');
const CAN_JAVA = Boolean(JAVA && JAVAC && existsSync(JSON_JAR));
const SKIP_JAVA = 'a JDK 17 is needed to run the Android core checks';

let compiledDir = null;
function classesDir() {
  if (compiledDir) return compiledDir;
  const dir = mkdtempSync(join(tmpdir(), 'livdub-hosttest-'));
  execFileSync(
    JAVAC,
    ['--release', '8', '-encoding', 'UTF-8', '-classpath', JSON_JAR, '-d', dir, ...SOURCES, HOST_CHECKS],
    { stdio: 'pipe', timeout: 60000 },
  );
  compiledDir = dir;
  return dir;
}

const execFileAsync = promisify(execFile);

/** Async, so in-process test servers can answer while the JVM runs. */
async function runJava(args, timeout = 40000) {
  const { stdout } = await execFileAsync(
    JAVA,
    ['-cp', `${classesDir()}${delimiter}${JSON_JAR}`, 'HostChecks', ...args],
    { encoding: 'utf8', timeout },
  );
  return stdout;
}

/** Minimal RFC 6455 server for the tests: text frames, close and ping. */
function startWsServer(onConnection) {
  const server = createServer();
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const conn = {
      sendText(text) {
        const payload = Buffer.from(text, 'utf8');
        let header;
        if (payload.length < 126) header = Buffer.from([0x81, payload.length]);
        else if (payload.length < 65536) {
          header = Buffer.alloc(4);
          header[0] = 0x81;
          header[1] = 126;
          header.writeUInt16BE(payload.length, 2);
        } else {
          header = Buffer.alloc(10);
          header[0] = 0x81;
          header[1] = 127;
          header.writeBigUInt64BE(BigInt(payload.length), 2);
        }
        socket.write(Buffer.concat([header, payload]));
      },
      onText: null,
    };
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffer.length < 10) return;
          length = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        const maskOffset = offset;
        if (masked) offset += 4;
        if (buffer.length < offset + length) return;
        let payload = buffer.subarray(offset, offset + length);
        if (masked) {
          const mask = buffer.subarray(maskOffset, maskOffset + 4);
          const copy = Buffer.from(payload);
          for (let i = 0; i < copy.length; i += 1) copy[i] ^= mask[i % 4];
          payload = copy;
        }
        buffer = buffer.subarray(offset + length);
        if (opcode === 0x1 && conn.onText) conn.onText(payload.toString('utf8'));
        else if (opcode === 0x8) socket.end();
      }
    });
    onConnection(conn);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function startStubServer(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    handler(req, res, Buffer.concat(chunks));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('the Android core logic passes its own checks on the desktop JVM', async (t) => {
  if (!CAN_JAVA) {
    t.skip(SKIP_JAVA);
    return;
  }
  const output = await runJava(['selftest']);
  assert.match(output, /OK selftest/);
});

test('the Android WebSocket client sends and receives text frames', async (t) => {
  if (!CAN_JAVA) {
    t.skip(SKIP_JAVA);
    return;
  }
  const ws = await startWsServer((conn) => {
    conn.onText = (text) => conn.sendText(`echo:${text}`);
  });
  try {
    const output = await runJava(['echo', `ws://127.0.0.1:${ws.port}`]);
    assert.match(output, /ECHO echo:livdub-ping-42/);
  } finally {
    await ws.close();
  }
});

test('the Android Gemini Live client sends setup and plays returned audio', async (t) => {
  if (!CAN_JAVA) {
    t.skip(SKIP_JAVA);
    return;
  }
  const received = { setup: null, audio: null };
  const pcm = Buffer.alloc(800);
  for (let i = 0; i < 400; i += 1) pcm.writeInt16LE(1200, i * 2);
  const audioBase64 = pcm.toString('base64');
  const ws = await startWsServer((conn) => {
    let count = 0;
    conn.onText = (text) => {
      const message = JSON.parse(text);
      count += 1;
      if (count === 1) {
        received.setupMessage = message;
        received.setup = message.setup;
        conn.sendText(JSON.stringify({ setupComplete: {} }));
        return;
      }
      received.audio = message;
      conn.sendText(
        JSON.stringify({
          serverContent: {
            modelTurn: {
              parts: [{ inlineData: { data: audioBase64, mimeType: 'audio/pcm;rate=24000' } }],
            },
            inputTranscription: { text: 'Hello' },
            outputTranscription: { text: 'سلام' },
            turnComplete: true,
          },
        }),
      );
    };
  });
  try {
    const output = await runJava(['gemini', `ws://127.0.0.1:${ws.port}`, 'test-key', 'translate', 'fa']);
    assert.deepEqual(Object.keys(received.setupMessage), ['setup']);
    assert.equal(received.setup.model, 'models/test-model');
    assert.deepEqual(received.setup.generationConfig.responseModalities, ['AUDIO']);
    assert.equal(received.setup.generationConfig.translationConfig.targetLanguageCode, 'fa');
    assert.equal(received.setup.inputAudioTranscription !== undefined, true);
    assert.equal(received.setup.outputAudioTranscription !== undefined, true);
    assert.equal(received.audio.realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
    assert.equal(Buffer.from(received.audio.realtimeInput.audio.data, 'base64').length, 3200);
    assert.match(output, /GEMINI audio=400 24000 1200 1200/);
    assert.match(output, /GEMINI source=Hello/);
    assert.match(output, /GEMINI target=سلام/);
  } finally {
    await ws.close();
  }
});

test('the Android runtime client sends one PCM segment and reads the answer', async (t) => {
  if (!CAN_JAVA) {
    t.skip(SKIP_JAVA);
    return;
  }
  const seen = {};
  const stub = await startStubServer((req, res, body) => {
    seen.url = req.url;
    seen.token = req.headers['x-livdub-token'];
    seen.type = req.headers['content-type'];
    seen.length = body.length;
    const audio = Buffer.alloc(200);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        sourceText: 'Hello from the computer',
        targetText: 'سلام از کامپیوتر',
        pcmBase64: audio.toString('base64'),
        sampleRate: 22050,
      }),
    );
  });
  try {
    const output = await runJava(['localdub', stub.url, 'tok-123']);
    assert.equal(seen.token, 'tok-123');
    assert.equal(seen.type, 'application/octet-stream');
    assert.equal(seen.length, 32000);
    assert.match(seen.url, /^\/v1\/pipeline\/audio\?source=en&target=fa$/);
    assert.match(output, /LOCAL source=Hello from the computer target=سلام از کامپیوتر samples=100 rate=22050/);
  } finally {
    await stub.close();
  }
});

test('the Android runtime client pairs with the real local runtime over the LAN address', async (t) => {
  if (!CAN_JAVA) {
    t.skip(SKIP_JAVA);
    return;
  }
  const home = mkdtempSync(join(tmpdir(), 'livdub-lan-home-'));
  process.env.LIVDUB_HOME = home;
  process.env.LIVDUB_MODELS = join(home, 'models');
  const runtime = await startRuntimeServer({ port: 0, dir: join(home, 'models'), host: '0.0.0.0' });
  const lanIp = Object.values(networkInterfaces())
    .flat()
    .find((item) => item && item.family === 'IPv4' && !item.internal);
  try {
    assert.ok(lanIp, 'no LAN address on this machine');
    const url = `http://${lanIp.address}:${runtime.port}`;
    const output = await runJava(['runtime', url, runtime.pairingCode()]);
    assert.match(output, /RUNTIME ready=false lan=true installed=0 token=48/);
  } finally {
    runtime.server.close();
  }
});
