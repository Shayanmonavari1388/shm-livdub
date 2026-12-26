/**
 * Engine discovery.
 *
 * The runtime runs four external programs. This module finds the real
 * executables on this machine and reports what is missing. It never pretends
 * an engine exists.
 *
 *   whisper.cpp (whisper-cli / main)  speech to text
 *   llama.cpp   (llama-cli / llama-server)  translation
 *   piper                              text to speech
 *   ffmpeg                             audio conversion (optional)
 */
import { access, constants, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { runCommand } from './hardware.js';

export const ENGINE_BINARIES = {
  stt: ['whisper-cli', 'whisper.cpp', 'main'],
  translate: ['llama-cli', 'llama-server'],
  tts: ['piper'],
  ffmpeg: ['ffmpeg'],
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
export async function detectEngines({ binDirs = [] } = {}) {
  const [stt, translate, tts, ffmpeg] = await Promise.all([
    locate(ENGINE_BINARIES.stt, binDirs),
    locate(ENGINE_BINARIES.translate, binDirs),
    locate(ENGINE_BINARIES.tts, binDirs),
    locate(ENGINE_BINARIES.ffmpeg, binDirs),
  ]);

  const report = {
    stt: { available: Boolean(stt), path: stt, version: null },
    translate: { available: Boolean(translate), path: translate, version: null },
    tts: { available: Boolean(tts), path: tts, version: null },
    ffmpeg: { available: Boolean(ffmpeg), path: ffmpeg, version: null },
  };

  if (stt) report.stt.version = versionLine(await runCommand(stt, ['--help']));
  if (translate) report.translate.version = versionLine(await runCommand(translate, ['--version']));
  if (tts) report.tts.version = versionLine(await runCommand(tts, ['--help']));
  if (ffmpeg) report.ffmpeg.version = versionLine(await runCommand(ffmpeg, ['-version']));

  report.ready = report.stt.available && report.translate.available && report.tts.available;
  report.missing = Object.entries(report)
    .filter(([, value]) => value && value.available === false)
    .map(([key]) => key);

  return report;
}
