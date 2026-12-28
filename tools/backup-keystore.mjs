import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keystore = resolve(root, 'android/keystore/shm-livdub.jks');
const destination = process.argv[2];

if (!existsSync(keystore)) {
  console.error('Keystore not found:', keystore);
  console.error('Build the APK once (npm run build:android) to generate it.');
  process.exit(1);
}
if (!destination) {
  console.error('Usage: node tools/backup-keystore.mjs <destination-file-or-folder>');
  console.error('Example: node tools/backup-keystore.mjs /media/usb/shm-livdub.jks');
  process.exit(1);
}

let target = resolve(destination);
try {
  if (existsSync(target) && !target.endsWith('.jks')) target = resolve(target, 'shm-livdub.jks');
} catch {}
mkdirSync(dirname(target), { recursive: true });
copyFileSync(keystore, target);
console.log('Copied keystore to:', target);

const javaHome = process.env.JAVA_HOME;
const keytool = javaHome ? `${javaHome}/bin/keytool` : 'keytool';
try {
  const out = execFileSync(keytool, ['-list', '-v', '-keystore', target, '-alias', 'shmlivdub', '-storepass', 'shmlivdub'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const fp = out.match(/SHA256:\s*([0-9A-F:]+)/i);
  if (fp) console.log('SHA-256 fingerprint:', fp[1]);
} catch (error) {
  console.log('Could not read fingerprint (keytool missing?). Backup file is still valid.');
}
console.log('Keep this file offline and never commit it. Losing it prevents updating the published app.');
