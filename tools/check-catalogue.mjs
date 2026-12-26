/**
 * Live check of the model catalogue.
 *
 * For each installable entry it asks the host for the real size and, for Piper
 * voices, reads the phoneme map that piper 1.2 needs. Use it after adding a
 * model: a wrong URL or an incompatible voice shows up here, not at install.
 *
 *   node tools/check-catalogue.mjs
 */
import { MODELS } from '../runtime/src/registry.js';
import { voiceIsCompatible } from '../runtime/src/setup.js';

async function head(url) {
  for (const method of ['HEAD', 'GET']) {
    try {
      const response = await fetch(url, {
        method,
        redirect: 'follow',
        headers: method === 'GET' ? { Range: 'bytes=0-0' } : {},
      });
      const range = response.headers.get('content-range') || '';
      const fromRange = /bytes\s+\d+-\d+\/(\d+)/.exec(range);
      const length = fromRange ? Number(fromRange[1]) : Number(response.headers.get('content-length') || 0);
      if (response.ok || response.status === 206) {
        return { status: response.status, bytes: length || null };
      }
    } catch (error) {
      return { status: 0, error: error.message };
    }
  }
  return { status: 0, error: 'unreachable' };
}

const rows = [];
for (const model of MODELS.filter((item) => item.installable)) {
  const size = await head(model.url);
  const row = {
    id: model.id,
    stage: model.stage,
    status: size.status,
    listedMb: model.downloadMb,
    realMb: size.bytes ? Math.round(size.bytes / 1024 / 1024) : null,
    error: size.error || null,
  };
  if (model.configUrl) {
    try {
      const response = await fetch(model.configUrl, { redirect: 'follow' });
      const config = await response.json();
      row.voiceCompatible = voiceIsCompatible(config);
    } catch (error) {
      row.voiceCompatible = `error: ${error.message}`;
    }
  }
  rows.push(row);
}
const failed = rows.filter((row) => row.status !== 200 && row.status !== 206);
const badVoices = rows.filter((row) => row.voiceCompatible === false);
for (const row of rows) {
  console.log(
    `${String(row.status).padEnd(4)} ${row.id.padEnd(32)} listed ${String(row.listedMb).padStart(5)} MB real ${
      row.realMb === null ? '?' : String(row.realMb).padStart(5)
    } MB${row.voiceCompatible === undefined ? '' : ` voice-ok=${row.voiceCompatible}`}${row.error ? ` ${row.error}` : ''}`,
  );
}
console.log(`\n${rows.length} installable models, ${failed.length} unreachable, ${badVoices.length} bad voices`);
process.exitCode = failed.length || badVoices.length ? 1 : 0;
