/**
 * Warm local engines.
 *
 * The one-shot programs (whisper-cli, llama-completion) load the model on
 * every call. For a 3 GB model that load costs more than the work itself, and
 * live dubbing needs one short segment every few seconds. So the runtime also
 * drives the server builds of the same engines and keeps them loaded:
 *
 *   whisper-server   POST /inference   speech to text
 *   llama-server     POST /completion  translation, with the prompt cache
 *
 * The servers listen on 127.0.0.1 on a port the OS gives us. When a server
 * build is not present the pool returns null and the pipeline falls back to
 * the one-shot programs: slower, but never fake.
 */
import { spawn } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { findProgram } from './engines.js';
import { runCommand } from './hardware.js';
import { combineSignals, raceCancel, throwIfCancelled } from './cancel.js';

const START_TIMEOUT_MS = 180000;
const REQUEST_TIMEOUT_MS = 180000;

/** A free TCP port on the loopback interface. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Full path of an installed model. Registry entries carry only the name. */
export function modelFilePath(modelsDir, model) {
  const file = model && (model.runtimeFile || model.file);
  if (!file) return null;
  if (isAbsolute(file)) return file;
  return join(modelsDir, model.id || '', file);
}

function engineEnv(program) {
  const libDir = dirname(program);
  const env = { ...process.env };
  if (existsSync(join(libDir, 'espeak-ng-data'))) {
    env.ESPEAK_DATA_PATH = join(libDir, 'espeak-ng-data');
  }
  if (process.platform === 'linux') {
    env.LD_LIBRARY_PATH = [libDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  } else if (process.platform === 'darwin') {
    env.DYLD_LIBRARY_PATH = [libDir, process.env.DYLD_LIBRARY_PATH].filter(Boolean).join(':');
  }
  return env;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tcpOpen(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(1000, () => done(false));
  });
}

/**
 * llama-server answers /health with 503 while it loads, so only a 200 means
 * ready. whisper-server has no /health on every build, so a port is enough.
 */
async function waitForHealth(port, mode = 'http', timeoutMs = START_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (mode === 'http') {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) return true;
      } catch {
        // not up yet
      }
    } else if (await tcpOpen(port)) {
      return true;
    }
    await sleep(400);
  }
  return false;
}

/** Server program for a stage inside <models>/bin, then on PATH. */
export async function findServerProgram(modelsDir, stage) {
  // On Windows the server programs carry .exe; without it the warm engines
  // never started there and every segment reloaded the model from disk.
  const names =
    stage === 'stt'
      ? ['whisper-server.exe', 'whisper-server']
      : ['llama-server.exe', 'llama-server'];
  const binDirs = [join(modelsDir, 'bin')];
  for (const dir of binDirs) {
    const found = await findProgram(dir, names);
    if (found) return found;
  }
  const which = await runCommand(process.platform === 'win32' ? 'where' : 'which', [names[0]]);
  const first = which && which.split('\n').map((line) => line.trim()).filter(Boolean)[0];
  return first || null;
}

class WarmProcess {
  constructor({ program, args, health }) {
    this.program = program;
    this.args = args;
    this.health = health;
    this.child = null;
    this.port = null;
    this.state = 'idle';
    this.lastError = null;
    this.lines = [];
  }

  get ready() {
    return this.state === 'ready';
  }

  async start() {
    if (this.state === 'ready') return this;
    if (this.starting) return this.starting;
    this.state = 'starting';
    this.starting = this.#spawn();
    try {
      return await this.starting;
    } catch (error) {
      this.state = 'failed';
      this.lastError = error.message;
      await this.stop();
      throw error;
    } finally {
      this.starting = null;
    }
  }

  async #spawn() {
    this.port = await freePort();
    const args = this.args.map((arg) => (arg === '{port}' ? String(this.port) : arg));
    this.child = spawn(this.program, args, {
      env: engineEnv(this.program),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const keep = (chunk) => {
      this.lines.push(String(chunk));
      if (this.lines.length > 60) this.lines.shift();
    };
    this.child.stdout.on('data', keep);
    this.child.stderr.on('data', keep);
    this.child.once('exit', (code) => {
      if (this.state === 'ready' || this.state === 'starting') {
        this.state = 'stopped';
        this.lastError = `engine-exited-${code}: ${this.tail()}`;
      }
    });
    const up = await waitForHealth(this.port, this.health, this.health === 'tcp' ? 60000 : START_TIMEOUT_MS);
    if (!up) throw new Error(`${this.program} did not open a port: ${this.tail()}`);
    if (this.health === 'tcp') {
      // whisper-server answers /inference but has no /health on every build.
      await sleep(200);
    }
    this.state = 'ready';
    return this;
  }

  tail() {
    return this.lines.join('').split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300);
  }

  /** Resident memory of this engine in MB, or null when it cannot be read. */
  rssMb() {
    const pid = this.child && this.child.pid;
    if (!pid || process.platform !== 'linux') return null;
    try {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
      return match ? Math.round(Number(match[1]) / 1024) : null;
    } catch {
      return null;
    }
  }

  async stop() {
    const child = this.child;
    this.child = null;
    this.state = 'stopped';
    if (!child) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }
}

/** llama-server: keeps a translation model in memory between segments. */
export class WarmTranslator {
  constructor({ program, model, threads = 4, contextSize = 4096 }) {
    this.model = model;
    this.engine = program
      ? new WarmProcess({
          program,
          args: ['-m', model, '-c', String(contextSize), '-t', String(threads), '--host', '127.0.0.1', '--port', '{port}', '-np', '1'],
          health: 'http',
        })
      : null;
    this.tokens = 0;
    this.ms = 0;
  }

  get ready() {
    return Boolean(this.engine && this.engine.ready);
  }

  get lastError() {
    return this.engine ? this.engine.lastError : 'no-llama-server';
  }

  /** Memory of the loaded model in MB, or null when the engine is not running. */
  get memoryMb() {
    return this.engine ? this.engine.rssMb() : null;
  }

  async start() {
    if (!this.engine) throw new Error('no-llama-server');
    await this.engine.start();
    return this;
  }

  /**
   * One completion. `cache_prompt` lets llama.cpp keep the system rule in its
   * KV cache, so only the new line is evaluated after the first segment.
   */
  async complete(prompt, { nPredict = 96, stop = ['<|im_end|>'], temperature = 0, signal = null } = {}) {
    throwIfCancelled(signal);
    if (!this.ready) await raceCancel(this.start(), signal);
    throwIfCancelled(signal);
    const started = Date.now();
    // The prompt starts with a stable rule block, so a video reuses its cached
    // tokens for every line. The changing context and text come last.
    const body = JSON.stringify({
      prompt,
      n_predict: nPredict,
      temperature,
      top_k: 1,
      repeat_penalty: 1.05,
      cache_prompt: true,
      stop,
    });
    let res = null;
    // A slot can still be busy for a moment after /health reports ok.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      throwIfCancelled(signal);
      res = await fetch(`http://127.0.0.1:${this.engine.port}/completion`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: combineSignals(signal, REQUEST_TIMEOUT_MS),
      });
      if (res.status !== 503) break;
      await sleep(400);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`translate-http-${res.status}: ${detail.slice(0, 200)}`);
    }
    const data = await res.json();
    throwIfCancelled(signal);
    this.ms = Date.now() - started;
    this.tokens = Number(data.tokens_predicted || 0);
    return { text: String(data.content || ''), tokens: this.tokens, ms: this.ms, cached: Number(data.tokens_cached || 0) };
  }

  async stop() {
    if (this.engine) await this.engine.stop();
  }
}

/** whisper-server: keeps a speech model in memory between segments. */
export class WarmTranscriber {
  constructor({ program, model, threads = 4 }) {
    this.model = model;
    this.engine = program
      ? new WarmProcess({
          program,
          args: ['-m', model, '-t', String(threads), '--host', '127.0.0.1', '--port', '{port}'],
          health: 'tcp',
        })
      : null;
    this.ms = 0;
  }

  get ready() {
    return Boolean(this.engine && this.engine.ready);
  }

  get lastError() {
    return this.engine ? this.engine.lastError : 'no-whisper-server';
  }

  /** Memory of the loaded model in MB, or null when the engine is not running. */
  get memoryMb() {
    return this.engine ? this.engine.rssMb() : null;
  }

  async start() {
    if (!this.engine) throw new Error('no-whisper-server');
    await this.engine.start();
    return this;
  }

  /** @param {Buffer} wavBuffer mono WAV file */
  async transcribe(wavBuffer, { language = 'auto', prompt = '', temperature = 0, signal = null } = {}) {
    throwIfCancelled(signal);
    if (!this.ready) await raceCancel(this.start(), signal);
    throwIfCancelled(signal);
    const form = new FormData();
    form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'audio.wav');
    form.append('temperature', String(temperature));
    form.append('response_format', 'json');
    if (language && language !== 'auto') form.append('language', language);
    if (prompt) form.append('prompt', prompt);
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${this.engine.port}/inference`, {
      method: 'POST',
      body: form,
      signal: combineSignals(signal, REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`stt-http-${res.status}`);
    const data = await res.json();
    throwIfCancelled(signal);
    this.ms = Date.now() - started;
    return { text: String(data.text || '').trim(), ms: this.ms };
  }

  async stop() {
    if (this.engine) await this.engine.stop();
  }
}

/**
 * Holds one warm translator and one warm transcriber for the runtime server.
 * A model change stops the old engine, because it cannot swap weights.
 */
export class WarmPool {
  constructor({ modelsDir, threads = 4, log = () => {} }) {
    this.modelsDir = modelsDir;
    this.threads = threads;
    this.log = log;
    this.translator = null;
    this.transcriber = null;
    this.skipped = null;
  }

  /**
   * Both models stay in memory at the same time, so a machine that cannot
   * hold them must not try: the OS would kill one engine in the middle of a
   * sentence. Such a machine gets the one-shot programs instead.
   */
  #fitsMemory(models, stages) {
    if (process.env.LIVDUB_WARM_FORCE === '1') return true;
    const totalMb = Math.round(os.totalmem() / (1024 * 1024));
    const needMb =
      stages.reduce((sum, stage) => sum + ((models[stage] && models[stage].ramMb) || 0), 0) + 1000;
    if (needMb <= totalMb) return true;
    this.skipped = `warm-needs-${needMb}mb-of-${totalMb}mb`;
    return false;
  }

  setModels(models = {}) {
    const sttFile = modelFilePath(this.modelsDir, models.stt);
    const translateFile = modelFilePath(this.modelsDir, models.translate);
    if (this.translator && this.translator.model !== translateFile) {
      this.translator.stop().catch(() => {});
      this.translator = null;
    }
    if (this.transcriber && this.transcriber.model !== sttFile) {
      this.transcriber.stop().catch(() => {});
      this.transcriber = null;
    }
    this.sttId = models.stt && models.stt.id;
    this.translateId = models.translate && models.translate.id;
  }

  async #program(stage) {
    return findServerProgram(this.modelsDir, stage);
  }

  /**
   * Warm engines for these models, or nulls when a server build is absent or
   * the machine cannot hold the models.
   * @param {{stages?: string[]}} options which stages this request needs
   */
  async warm(models = {}, { stages = ['stt', 'translate'] } = {}) {
    this.setModels(models);
    const result = { translator: null, transcriber: null, reason: null };
    const wanted = ['stt', 'translate'].filter(
      (stage) => stages.includes(stage) || (stage === 'stt' ? this.transcriber : this.translator),
    );
    if (!this.#fitsMemory(models, wanted)) {
      result.reason = this.skipped;
      return result;
    }
    if (stages.includes('translate') && models.translate && models.translate.file && !this.translator) {
      try {
        const program = await this.#program('translate');
        const file = modelFilePath(this.modelsDir, models.translate);
        if (program && file) {
          this.translator = new WarmTranslator({
            program,
            model: file,
            threads: this.threads,
          });
        }
      } catch (error) {
        this.log(`warm translate unavailable: ${error.message}`);
      }
    }
    if (stages.includes('stt') && models.stt && models.stt.file && models.stt.engine !== 'tinyasr' && !this.transcriber) {
      try {
        const program = await this.#program('stt');
        const file = modelFilePath(this.modelsDir, models.stt);
        if (program && file) {
          this.transcriber = new WarmTranscriber({
            program,
            model: file,
            threads: this.threads,
          });
        }
      } catch (error) {
        this.log(`warm stt unavailable: ${error.message}`);
      }
    }
    result.translator = this.translator;
    result.transcriber = this.transcriber;
    return result;
  }

  async stop() {
    await Promise.all([
      this.translator ? this.translator.stop() : null,
      this.transcriber ? this.transcriber.stop() : null,
    ]);
    this.translator = null;
    this.transcriber = null;
  }
}
