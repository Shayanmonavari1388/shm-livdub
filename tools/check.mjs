/**
 * Static check: parse every JS file as an ES module with `node --check`,
 * validate JSON files, and confirm that relative imports resolve.
 */
import { readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { restoreIcons } from './restore-icons.mjs';

restoreIcons();
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;

function fail(message) {
  failures += 1;
  console.error(`✕ ${message}`);
}

// Generated folders are skipped: build output can hold temporary package
// trees and symlinks that are not part of the source.
const SKIP_WALK = new Set(['node_modules', 'dist', 'build', '.git']);
function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_WALK.has(entry)) continue;
    const full = join(dir, entry);
    const info = lstatSync(full);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) walk(full, files);
    else files.push(full);
  }
  return files;
}

const jsFiles = [
  ...walk(join(root, 'extension')),
  ...walk(join(root, 'tests')),
  ...walk(join(root, 'tools')),
].filter((file) => file.endsWith('.js') || file.endsWith('.mjs'));

for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    const detail = String(error.stderr || error.message)
      .split('\n')
      .filter((line) => line.trim())
      .slice(0, 4)
      .join(' | ');
    fail(`${file}: ${detail}`);
  }
}
console.log(`✓ ${jsFiles.length} JavaScript files parsed as modules`);

const jsonFiles = walk(root).filter(
  (file) => file.endsWith('.json') && !file.includes('node_modules'),
);
for (const file of jsonFiles) {
  try {
    JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${file}: ${error.message}`);
  }
}
console.log(`✓ ${jsonFiles.length} JSON files parsed`);

for (const file of jsFiles.filter((f) => f.startsWith(join(root, 'extension')))) {
  const source = readFileSync(file, 'utf8');
  const specifiers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  for (const specifier of specifiers) {
    if (!specifier.startsWith('.')) continue;
    if (!existsSync(resolve(dirname(file), specifier))) {
      fail(`${file}: unresolved import ${specifier}`);
    }
  }
}
console.log('✓ relative imports resolved');

if (failures) {
  console.error(`\n${failures} problem(s) found`);
  process.exit(1);
}
console.log('\nAll static checks passed');
