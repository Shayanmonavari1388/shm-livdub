/**
 * Builds the two delivery zips with node:zlib only:
 *   dist/shm-livdub-ai-<version>.zip            the Chrome extension
 *   dist/shm-livdub-local-runtime-<version>.zip the local engine
 * Chrome cannot load a zip directly; the user unzips it and loads the folder.
 */
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, relative, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

import { restoreIcons } from './restore-icons.mjs';

restoreIcons();
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'dist');

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, files);
    else files.push(full);
  }
  return files;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipDir(sourceDir, outFile, files = walk(sourceDir), nameFor) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const file of files) {
    const name = nameFor ? nameFor(file) : relative(sourceDir, file).split('\\').join('/');
    const data = readFileSync(file);
    const deflated = deflateRawSync(data, { level: 9 });
    const nameBuffer = Buffer.from(name, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);

    // Unix permissions so that shell scripts, the launcher and the bundled
    // node binary keep their execute bit when the zip is unpacked on Linux.
    const mode = /(\.sh$|\/livdub-runtime$|\/node$|\/gradlew$|\/tinyasr-cli$)/.test(name) ? 0o100755 : 0o100644;
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // made by: Unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(mode * 65536, 38);
    central.writeUInt32LE(offset, 42);

    locals.push(local, nameBuffer, deflated);
    centrals.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + deflated.length;
  }

  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);

  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, Buffer.concat([...locals, centralBuffer, end]));
  console.log(`wrote ${relative(root, outFile)} (${files.length} files)`);
}

const extensionDir = join(root, 'extension');
const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8'));
zipDir(extensionDir, join(outDir, `shm-livdub-ai-${manifest.version}.zip`));

const runtimeDir = join(root, 'runtime');
const runtimeManifest = JSON.parse(readFileSync(join(runtimeDir, 'package.json'), 'utf8'));
zipDir(runtimeDir, join(outDir, `shm-livdub-local-runtime-${runtimeManifest.version}.zip`));

// The full source tree, ready to upload to GitHub: no build output, no caches.
// The Android signing keystore is generated on the build machine and must not
// be published with the source.
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'staging', 'keystore', '.gradle', '.idea', 'native-bin', 'tinyasr-upstream']);
function walkSource(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkSource(full, files);
    } else if (entry === 'ui-panel.png' || entry === 'local.properties' || entry.endsWith('.iml') || /\.(zip|exe|tar\.gz|sha256|apk)$/.test(entry)) {
      continue;
    } else {
      files.push(full);
    }
  }
  return files;
}
const rootPackage = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
zipDir(root, join(outDir, `shm-livdub-source-${rootPackage.version}.zip`), walkSource(root));

// One complete archive for the user. Every project is its own zip inside it:
//
//   README.txt
//   android/shm-livdub-android-<apk>.zip     Android project + the signed APK
//   extension/shm-livdub-ai-<ver>.zip        Chrome extension
//   runtime/shm-livdub-local-runtime-<ver>.zip  local engine (Windows, macOS, Linux)
//   linux/shm-livdub-local-runtime-<ver>-linux-x64.zip  Linux package with Node
//   windows/shm-livdub-windows-installer.zip Windows setup scripts
//   docs/shm-livdub-docs-<ver>.zip           documentation
//   source/shm-livdub-source-<ver>.zip       full source tree
const completeDir = join(root, 'build', 'complete');
function nameMapZip(outFile, entries) {
  const names = new Map(entries);
  zipDir(root, outFile, entries.map(([file]) => file), (file) => names.get(file));
}

const apkEntry = readdirSync(outDir).find((entry) => entry.endsWith('.apk'));
const androidVersion = apkEntry ? apkEntry.replace(/^shm-livdub-android-/, '').replace(/\.apk$/, '') : '1.0.0';
const androidZip = join(completeDir, `shm-livdub-android-${androidVersion}.zip`);
const androidEntries = walk(join(root, 'android'))
  .filter((file) => !file.split(sep).includes('keystore'))
  .map((file) => [file, relative(root, file).split('\\').join('/')]);
if (apkEntry) androidEntries.push([join(outDir, apkEntry), `apk/${apkEntry}`]);
nameMapZip(androidZip, androidEntries);

// Android Studio project (Gradle wrapper included): unzip and open the folder.
function walkStudio(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'build' || entry === '.gradle' || entry === '.idea' || entry === 'apk') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkStudio(full, files);
    else if (entry !== 'local.properties' && !entry.endsWith('.iml')) files.push(full);
  }
  return files;
}
const studioDir = join(root, 'android-studio');
const studioZipName = `shm-livdub-android-studio-${androidVersion}.zip`;
const studioZip = join(outDir, studioZipName);
const studioRoot = `shm-livdub-android-studio-${androidVersion}`;
const studioEntries = walkStudio(studioDir).map((file) => [file, `${studioRoot}/${relative(studioDir, file).split('\\').join('/')}`]);
if (apkEntry) studioEntries.push([join(outDir, apkEntry), `${studioRoot}/apk/${apkEntry}`]);
nameMapZip(studioZip, studioEntries);

const linuxName = `shm-livdub-local-runtime-${runtimeManifest.version}-linux-x64`;
const linuxStage = join(root, 'build', 'linux', linuxName);
const linuxZip = join(completeDir, `${linuxName}.zip`);
if (existsSync(linuxStage)) {
  const linuxEntries = walk(linuxStage).map((file) => [file, `${linuxName}/${relative(linuxStage, file).split('\\').join('/')}`]);
  nameMapZip(linuxZip, linuxEntries);
} else {
  console.log('note: no Linux staging folder (run npm run build:linux first); Linux zip skipped');
}

const windowsZip = join(completeDir, 'shm-livdub-windows-installer.zip');
nameMapZip(windowsZip, walk(join(root, 'installer', 'windows')).map((file) => [file, relative(root, file).split('\\').join('/')]));

const docsZip = join(completeDir, `shm-livdub-docs-${rootPackage.version}.zip`);
nameMapZip(docsZip, walk(join(root, 'docs')).map((file) => [file, `docs/${relative(join(root, 'docs'), file).split('\\').join('/')}`]));

const completeName = `shm-livdub-complete-${rootPackage.version}.zip`;
const completeEntries = [
  [join(root, 'installer', 'COMPLETE-README.txt'), 'README.txt'],
  [join(root, 'docs', 'tutorial-fa.md'), 'TUTORIAL-FA.md'],
  [androidZip, `android/${basename(androidZip)}`],
  [studioZip, `android/${studioZipName}`],
  [join(outDir, `shm-livdub-ai-${manifest.version}.zip`), `extension/shm-livdub-ai-${manifest.version}.zip`],
  [join(outDir, `shm-livdub-local-runtime-${runtimeManifest.version}.zip`), `runtime/shm-livdub-local-runtime-${runtimeManifest.version}.zip`],
  ...(existsSync(linuxZip) ? [[linuxZip, `linux/${basename(linuxZip)}`]] : []),
  ...readdirSync(outDir)
    .filter((entry) => /\.(deb|deb\.sha256)$/.test(entry))
    .map((entry) => [join(outDir, entry), `linux/${entry}`]),
  [windowsZip, `windows/${basename(windowsZip)}`],
  [docsZip, `docs/${basename(docsZip)}`],
  [join(outDir, `shm-livdub-source-${rootPackage.version}.zip`), `source/shm-livdub-source-${rootPackage.version}.zip`],
];
nameMapZip(join(outDir, completeName), completeEntries);
