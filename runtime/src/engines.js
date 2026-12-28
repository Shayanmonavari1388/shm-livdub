/**
 * Engine discovery.
 *
 * The runtime runs four external programs. This module finds the real
 * executables on this machine and reports what is missing. It never pretends
 * an engine exists.
 *
 *   whisper.cpp (whisper-cli / main)  speech to text
 *   TinyASR     (tinyasr-cli)         light local speech to text
 *   llama.cpp   (llama-cli / llama-server)  translation
 *   piper                              text to speech
 *   ffmpeg                             audio conversion (optional)
 */
import { access, constants, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCommand } from './hardware.js';

export const ENGINE_BINARIES = {
  stt: ['whisper-cli.exe', 'whisper-cli', 'whisper.cpp', 'main.exe', 'main'],
  tinyasr: ['tinyasr-cli.exe', 'tinyasr-cli'],
  translate: ['llama-cli.exe', 'llama-cli', 'llama-server.exe', 'llama-server'],
  tts: ['piper.exe', 'piper'],
  // On Windows the bundled file is ffmpeg.exe; searching only for
  // "ffmpeg" made a correctly installed copy look missing.
  ffmpeg: ['ffmpeg.exe', 'ffmpeg'],
};

async function isExecutable(path) {
  try {
    // A folder can carry the execute bit too, and piper's archive has a folder
    // named `piper` next to the program.
    const info = await stat(path);
    if (!info.isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Find one program inside a folder tree. Prebuilt archives keep their own
 * top folder and their shared libraries and data next to the program, so the
 * search must not be flat.
 */
export async function findProgram(dir, names, depth = 3) {
  if (depth < 0) return null;
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const name of names) {
    const full = join(dir, name);
    if (await isExecutable(full)) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findProgram(join(dir, entry.name), names, depth - 1);
    if (found) return found;
  }
  return null;
}

async function locate(names, extraDirs = []) {
  for (const dir of extraDirs) {
    const found = await findProgram(dir, names);
    if (found) return found;
  }
  for (const name of names) {
    const found = await runCommand(process.platform === 'win32' ? 'where' : 'which', [name]);
    const first = found && found.split('\n').map((line) => line.trim()).filter(Boolean)[0];
    if (first) return first;
  }
  return null;
}

function versionLine(text) {
  const line = String(text || '')
    .split('\n')
    .map((row) => row.trim())
    .filter(Boolean)[0];
  return line ? line.slice(0, 120) : null;
}

/**
 * @param {{binDirs?: string[]}} options extra folders, e.g. <modelsDir>/bin
 */
const BUNDLED_BIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'native-bin');

export async function detectEngines({ binDirs = [] } = {}) {
  const searchDirs = [...binDirs, BUNDLED_BIN_DIR];
  const [stt, tinyasr, translate, tts, ffmpeg] = await Promise.all([
    locate(ENGINE_BINARIES.stt, searchDirs),
    locate(ENGINE_BINARIES.tinyasr, searchDirs),
    locate(ENGINE_BINARIES.translate, searchDirs),
    locate(ENGINE_BINARIES.tts, searchDirs),
    locate(ENGINE_BINARIES.ffmpeg, searchDirs),
  ]);

  const report = {
    stt: {
      available: Boolean(stt || tinyasr),
      path: stt,
      whisperPath: stt,
      whisperAvailable: Boolean(stt),
      tinyasrPath: tinyasr,
      tinyasrAvailable: Boolean(tinyasr),
      version: null,
      tinyasrVersion: null,
    },
    tinyasr: { available: Boolean(tinyasr), path: tinyasr, version: null },
    translate: { available: Boolean(translate), path: translate, version: null },
    tts: { available: Boolean(tts), path: tts, version: null },
    ffmpeg: { available: Boolean(ffmpeg), path: ffmpeg, version: null },
  };

  if (stt) report.stt.version = versionLine(await runCommand(stt, ['--help']));
  if (tinyasr) {
    report.tinyasr.version = versionLine(await runCommand(tinyasr, ['--version']));
    report.stt.tinyasrVersion = report.tinyasr.version;
  }
  if (translate) report.translate.version = versionLine(await runCommand(translate, ['--version']));
  if (tts) report.tts.version = versionLine(await runCommand(tts, ['--help']));
  if (ffmpeg) report.ffmpeg.version = versionLine(await runCommand(ffmpeg, ['-version']));

  report.ready = report.stt.available && report.translate.available && report.tts.available;
  report.missing = ['stt', 'translate', 'tts', 'ffmpeg'].filter(
    (key) => report[key] && report[key].available === false,
  );

  return report;
}
