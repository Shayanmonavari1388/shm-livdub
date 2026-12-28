/**
 * Builds the installer icon from the extension icons:
 *   installer/icons/shm-livdub.ico  (Windows, PNG-packed entries)
 *   installer/icons/shm-livdub.png  (Linux desktop entry)
 * Run: node tools/make-ico.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = join(root, 'extension', 'icons');
const outDir = join(root, 'installer', 'icons');
const sizes = [16, 24, 32, 48, 64, 128, 256];

mkdirSync(outDir, { recursive: true });

const images = sizes.map((size) => ({
  size,
  data: readFileSync(join(sourceDir, `icon${size}.png`)),
}));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(images.length, 4);

const entries = [];
let offset = 6 + images.length * 16;
for (const image of images) {
  const entry = Buffer.alloc(16);
  entry.writeUInt8(image.size === 256 ? 0 : image.size, 0);
  entry.writeUInt8(image.size === 256 ? 0 : image.size, 1);
  entry.writeUInt8(0, 2); // palette
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(image.data.length, 8);
  entry.writeUInt32LE(offset, 12);
  entries.push(entry);
  offset += image.data.length;
}

const ico = Buffer.concat([header, ...entries, ...images.map((image) => image.data)]);
writeFileSync(join(outDir, 'shm-livdub.ico'), ico);
copyFileSync(join(sourceDir, 'icon128.png'), join(outDir, 'shm-livdub.png'));
console.log(`wrote installer/icons/shm-livdub.ico (${images.length} sizes, ${ico.length} bytes)`);
console.log('wrote installer/icons/shm-livdub.png');
