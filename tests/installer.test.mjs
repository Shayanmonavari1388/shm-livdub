import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const runtimeVersion = JSON.parse(readFileSync(join(root, 'runtime', 'package.json'), 'utf8')).version;
const issPath = join(root, 'installer', 'windows', 'livdub-runtime.iss');
const iss = readFileSync(issPath, 'utf8');
const bat = readFileSync(join(root, 'installer', 'windows', 'build-setup.bat'), 'utf8');
const launcher = readFileSync(join(root, 'installer', 'windows', 'launcher.cs'), 'utf8');

/** Windows keeps its files with CRLF; a .bat with LF can break cmd parsing. */
function assertCrlf(text, name) {
  const stray = text.replace(/\r\n/g, '').includes('\n');
  assert.ok(!stray, `${name} must use CRLF line endings`);
}

test('the Inno Setup script carries the current runtime version and real files', () => {
  assert.match(iss, /^; Sh\.M LiveDub/m);
  for (const section of ['[Setup]', '[Languages]', '[Tasks]', '[Files]', '[Icons]', '[Run]', '[UninstallRun]']) {
    assert.ok(iss.includes(section), `missing ${section}`);
  }
  const fallback = iss.match(/#define AppVersion "(\d+\.\d+\.\d+)"/);
  assert.ok(fallback, 'AppVersion fallback is missing');
  assert.equal(fallback[1], runtimeVersion, '.iss fallback version must match runtime/package.json');
  assert.match(iss, /OutputBaseFilename=ShM-LiveDub-Setup-\{#AppVersion\}/);
  assert.match(iss, /PrivilegesRequired=lowest/);
  assert.match(iss, /ArchitecturesAllowed=x64compatible/);
  assert.match(iss, /Name: "desktopicon"/);
  assert.match(iss, /Name: "autostart"/);
  assert.ok(!iss.includes('wscript.exe'), 'shortcuts must not target Windows Script Host');
  assert.match(iss, /AppUserModelID: "ShM\.LiveDub"/);
  assert.match(iss, /CreateUninstallRegKey=yes/);
  assert.match(iss, /UninstallDisplayIcon=\{app\}\\ShM-LiveDub\.exe/);
  assert.match(iss, /CurrentVersion\\Run/);
  assert.match(iss, /App Paths\\ShM-LiveDub\.exe/);
  assert.match(iss, /Flags: nowait postinstall skipifsilent/);
  assert.ok(iss.includes('Stop-Process') && iss.includes('livdub-runtime'), 'uninstall must stop only this engine');

  // Every local file the script points to must exist.
  const localFiles = [
    join(root, 'installer', 'windows', 'launcher.cs'),
    join(root, 'installer', 'icons', 'shm-livdub.ico'),
    join(root, 'LICENSE'),
    join(root, 'README.md'),
    join(root, 'runtime', 'bin', 'livdub-runtime.js'),
    join(root, 'runtime', 'src', 'server.js'),
    join(root, 'runtime', 'ui', 'index.html'),
    join(root, 'runtime', 'package.json'),
  ];
  for (const file of localFiles) assert.ok(existsSync(file), `missing ${file}`);
  assert.match(iss, /SetupIconFile=\.\.\\icons\\shm-livdub\.ico/);
  assert.match(iss, /LicenseFile=\.\.\\\.\.\\LICENSE/);
  assertCrlf(iss, 'livdub-runtime.iss');
});

test('the Windows .bat downloads Node once, stages the runtime and calls ISCC', () => {
  assert.match(bat, /chcp 65001/);
  assert.match(bat, /nodejs\.org\/dist\/%NODE_VERSION%\/node-%NODE_VERSION%-win-x64\.zip/);
  assert.match(bat, /Expand-Archive/);
  assert.match(bat, /Inno Setup 6\\ISCC\.exe/);
  assert.match(bat, /for \/f .*runtime\\package\.json/);
  assert.match(bat, /set "APP_VERSION=%%V"/);
  assert.match(bat, /\/DAppVersion=%APP_VERSION%/);
  assert.match(bat, /livdub-runtime\.iss/);
  assert.match(bat, /xcopy "%ROOT%\\runtime\\bin"/);
  assert.match(bat, /copy \/y "%ROOT%\\runtime\\package\.json"/);
  assertCrlf(bat, 'build-setup.bat');
  assertCrlf(launcher, 'launcher.cs');
  assert.match(bat, /csc\.exe/);
  assert.match(bat, /win32icon/);
  assert.match(bat, /ShM-LiveDub\.exe/);
  assert.match(launcher, /SetCurrentProcessExplicitAppUserModelID\("ShM\.LiveDub"\)/);
  assert.match(launcher, /Path\.Combine\(here, "node", "node\.exe"\)/);
  assert.match(launcher, /serve --open --quiet/);
  assertCrlf(readFileSync(join(root, 'runtime', 'start-windows.cmd'), 'utf8'), 'start-windows.cmd');
});

test('the installer icon is a valid multi-size ICO built from the extension icons', () => {
  const ico = readFileSync(join(root, 'installer', 'icons', 'shm-livdub.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const count = ico.readUInt16LE(4);
  assert.equal(count, 7);
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    const size = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    assert.ok(offset + size <= ico.length, 'ICO entry points outside the file');
    assert.deepEqual([...ico.subarray(offset, offset + 4)], [0x89, 0x50, 0x4e, 0x47], 'entry is not a PNG');
  }
  const png = statSync(join(root, 'installer', 'icons', 'shm-livdub.png'));
  assert.ok(png.size > 1000);
});

test('the Linux package scripts are executable, LF-only and complete', () => {
  const scripts = [
    'installer/linux/build-linux.sh',
    'installer/linux/build-deb.sh',
    'installer/linux/install.sh',
    'installer/linux/uninstall.sh',
    'installer/linux/livdub-runtime',
    'runtime/start-linux.sh',
  ];
  for (const path of scripts) {
    const full = join(root, path);
    assert.ok(existsSync(full), `missing ${path}`);
    assert.ok((statSync(full).mode & 0o111) !== 0, `${path} is not executable`);
    const text = readFileSync(full, 'utf8');
    assert.ok(!text.includes('\r'), `${path} must use LF line endings`);
    assert.ok(text.startsWith('#!'), `${path} needs a shebang`);
  }
  const build = readFileSync(join(root, 'installer', 'linux', 'build-linux.sh'), 'utf8');
  assert.match(build, /nodejs\.org\/dist\/\$NODE_VERSION\/node-\$NODE_VERSION-linux-\$ARCH\.tar\.gz/);
  assert.match(build, /--strip-components=2/);
  assert.match(build, /install\.sh/);
  assert.match(build, /uninstall\.sh/);
  assert.match(build, /sha256sum|shasum -a 256/);

  const deb = readFileSync(join(root, 'installer', 'linux', 'build-deb.sh'), 'utf8');
  assert.match(deb, /dpkg-deb --root-owner-group -Zxz --build/);
  assert.match(deb, /Exec=\/opt\/shm-livdub\/livdub-runtime serve --open/);
  assert.match(deb, /\[Desktop Entry\]/);
  assert.match(deb, /DEBIAN\/control/);
  assert.match(deb, /Depends: libc6/);
  assert.match(deb, /postinst/);
  assert.match(deb, /usr\/bin\/livdub-runtime/);

  const install = readFileSync(join(root, 'installer', 'linux', 'install.sh'), 'utf8');
  assert.match(install, /\[Desktop Entry\]/);
  assert.match(install, /Exec=.*livdub-runtime.* serve --open/);
  assert.match(install, /--autostart/);
  assert.match(install, /ln -sf/);

  const uninstall = readFileSync(join(root, 'installer', 'linux', 'uninstall.sh'), 'utf8');
  assert.match(uninstall, /shm-livdub\.desktop/);
  assert.match(uninstall, /Models .* were kept/);
  assert.ok(!uninstall.includes('rm -rf "$HOME/.shm-livdub"'), 'uninstall must keep the models');
});

test('GitHub Actions runs the tests and builds every package', () => {
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ci, /ubuntu-latest/);
  assert.match(ci, /windows-latest/);
  assert.match(ci, /npm run check/);
  assert.match(ci, /npm test/);

  const release = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(release, /tags:/);
  assert.match(release, /npm run zip/);
  assert.match(release, /npm run build:linux/);
  assert.match(release, /installer\\windows\\build-setup\.bat/);
  assert.match(release, /choco install innosetup/);
  assert.match(release, /softprops\/action-gh-release/);
  assert.match(release, /dist\/\*\.exe/);

  const license = readFileSync(join(root, 'LICENSE'), 'utf8');
  assert.match(license, /MIT License/);
  assert.match(license, /Shayan Monavari/);
  assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /dist\//);
});

test('desktop packages are real apps and ffmpeg is bundled', () => {
  const buildDesktop = readFileSync(join(root, 'tools', 'build-desktop.mjs'), 'utf8');
  assert.ok(!buildDesktop.includes('Start-LiveDub.cmd'));
  assert.ok(!buildDesktop.includes('Start-LiveDub.command'));
  assert.match(buildDesktop, /ShM-LiveDub\.app/);
  assert.match(buildDesktop, /ShM-LiveDub\.exe/);
  assert.match(buildDesktop, /install\.sh/);
  const workflow = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(workflow, /Bundle ffmpeg \(Windows\)/);
  assert.match(workflow, /Bundle ffmpeg \(macOS\)/);
  assert.match(workflow, /Bundle ffmpeg \(Linux\)/);
  assert.match(workflow, /runtime\/native-bin\/ffmpeg\.exe/);
  assert.ok(!iss.includes('desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Shortcuts:"; Flags: checkedonce'),
    'desktop shortcut must be offered checked on every install');
  const engines = readFileSync(join(root, 'runtime', 'src', 'engines.js'), 'utf8');
  assert.match(engines, /ffmpeg: \['ffmpeg\.exe', 'ffmpeg'\]/);
  const setup = readFileSync(join(root, 'runtime', 'src', 'setup.js'), 'utf8');
  assert.match(setup, /export async function ensureFfmpeg/);
  const server = readFileSync(join(root, 'runtime', 'src', 'server.js'), 'utf8');
  assert.match(server, /ensureFfmpeg\(\{/);
});
