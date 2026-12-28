import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickReleaseAsset,
  platformKey,
  ENGINE_SOURCES,
  ENGINE_URLS,
  PIPER_URLS,
  NEEDED_PROGRAMS,
  voiceIsCompatible,
  setupPlan,
  tinyAsrEngineUrl,
  downloadModelFiles,
  installPlanModels,
  repairInstalled,
  installPrerequisites,
} from '../runtime/src/setup.js';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { getModel } from '../runtime/src/registry.js';
import { fit } from '../runtime/src/recommend.js';

const WEAK = {
  cpu: { model: 'Celeron N4020', cores: 2, threads: 2, avx: false, avx2: false },
  gpus: [],
  memory: { totalMb: 8192, freeMb: 6000 },
  os: { platform: 'win32', name: 'Windows', release: '10', arch: 'x64' },
  suggestions: { backend: 'directml' },
};
const PRO = {
  cpu: { model: 'Ryzen 9 7950X', cores: 16, threads: 32, avx: true, avx2: true },
  gpus: [{ vendor: 'nvidia', name: 'RTX 4070 Ti', vramMb: 12288, vramFreeMb: 11000 }],
  memory: { totalMb: 65536, freeMb: 50000 },
  os: { platform: 'linux', name: 'Linux', release: '6.5', arch: 'x64' },
  suggestions: { backend: 'cuda' },
};

const releases = [
  {
    tag_name: 'b2',
    assets: [
      { name: 'llama-b2-bin-win-cpu-x64.zip', browser_download_url: 'https://x/b2-win.zip' },
      { name: 'llama-b2-bin-ubuntu-x64.tar.gz', browser_download_url: 'https://x/b2-linux.tgz' },
    ],
  },
  {
    tag_name: 'b1',
    assets: [{ name: 'llama-b1-bin-win-cpu-x64.zip', browser_download_url: 'https://x/b1-win.zip' }],
  },
];

test('the newest release with a matching asset wins', () => {
  const picked = pickReleaseAsset(releases, ENGINE_SOURCES.translate, 'win32');
  assert.equal(picked.tag, 'b2');
  assert.equal(picked.url, 'https://x/b2-win.zip');
});

test('the archive is chosen per platform', () => {
  const linux = pickReleaseAsset(releases, ENGINE_SOURCES.translate, 'linux');
  assert.equal(linux.name, 'llama-b2-bin-ubuntu-x64.tar.gz');
});

test('a CUDA build is never picked for a plain Windows machine', () => {
  const cudaOnly = [
    { tag_name: 'b3', assets: [{ name: 'llama-b3-bin-win-cuda-12.4-x64.zip', browser_download_url: 'https://x/cuda.zip' }] },
  ];
  assert.equal(pickReleaseAsset(cudaOnly, ENGINE_SOURCES.translate, 'win32'), null);
});

test('a release without the asset falls back to an older one', () => {
  const list = [
    { tag_name: 'b9', assets: [{ name: 'llama-b9-bin-macos-arm64.tar.gz', browser_download_url: 'https://x/mac.tgz' }] },
    ...releases,
  ];
  assert.equal(pickReleaseAsset(list, ENGINE_SOURCES.translate, 'win32').tag, 'b2');
});

test('an empty or broken release list returns null', () => {
  assert.equal(pickReleaseAsset([], ENGINE_SOURCES.stt, 'win32'), null);
  assert.equal(pickReleaseAsset(null, ENGINE_SOURCES.stt, 'win32'), null);
});

test('the platform key has the three supported values', () => {
  assert.equal(platformKey('win32'), 'win32');
  assert.equal(platformKey('darwin'), 'darwin');
  assert.equal(platformKey('linux'), 'linux');
  assert.equal(platformKey('freebsd'), 'linux');
});

test('every engine source and piper build exists for Windows and Linux', () => {
  for (const stage of ['stt', 'translate']) {
    assert.ok(ENGINE_SOURCES[stage].win32, `${stage} has no Windows asset pattern`);
    assert.ok(ENGINE_SOURCES[stage].repo.includes('/'), `${stage} repo is not owner/name`);
    // Pinned direct downloads: no GitHub API call at install time.
    assert.match(ENGINE_URLS[stage].win32, /^https:\/\/github\.com\/.+\/releases\/download\//);
  }
  // whisper.cpp publishes ready binaries for Windows only; Linux/macOS use
  // the bundled TinyASR engine instead of a download that cannot exist.
  assert.equal(ENGINE_URLS.stt.linux, undefined);
  assert.match(ENGINE_URLS.translate.linux, /llama-b\d+-bin-ubuntu-x64\.tar\.gz$/);
  assert.match(ENGINE_URLS.translate.darwin, /llama-b\d+-bin-macos-arm64\.tar\.gz$/);
  for (const platform of ['win32', 'linux', 'darwin']) {
    assert.match(PIPER_URLS[platform], /^https:\/\/github\.com\/rhasspy\/piper\/releases\//);
  }
});

test('a piper voice with multi-codepoint phonemes is refused', () => {
  // fa_IR-amir-medium has "aɪ" in its map and crashes piper 1.2 at speak time.
  assert.equal(voiceIsCompatible({ phoneme_id_map: { a: [1], 'aɪ': [2] } }), false);
  assert.equal(voiceIsCompatible({ phoneme_id_map: { a: [1], 'ʃ': [2] } }), true);
  assert.equal(voiceIsCompatible({}), true);
  assert.equal(voiceIsCompatible(null), true);
});

test('setup resolves the automatic profile and only installable models', () => {
  for (const hardware of [WEAK, PRO]) {
    const plan = setupPlan(hardware, { targetLang: 'fa', sourceLang: 'en' });
    assert.equal(plan.requestedProfile, 'auto');
    for (const stage of ['stt', 'translate', 'tts']) {
      if (!plan[stage]) continue;
      const model = getModel(plan[stage].model.id);
      assert.ok(model, `${stage} model is not in the catalogue`);
      assert.equal(model.installable, true, `${stage} model cannot be downloaded`);
      assert.equal(fit(model, hardware).ok, true, `${stage} model does not fit`);
    }
  }
});

test('whisper.cpp is looked up by both of its program names', () => {
  assert.ok(NEEDED_PROGRAMS.stt.includes('whisper-cli.exe'));
  assert.ok(NEEDED_PROGRAMS.stt.includes('main.exe'));
  assert.ok(NEEDED_PROGRAMS.translate.includes('llama-cli.exe'));
  assert.ok(NEEDED_PROGRAMS.tts.includes('piper.exe'));
});


test('the TinyASR engine asset is chosen per operating system', () => {
  assert.match(tinyAsrEngineUrl('win32', 'x64'), /tinyasr-cli-win32-x64\.exe$/);
  assert.match(tinyAsrEngineUrl('linux', 'x64'), /tinyasr-cli-linux-x64$/);
  assert.match(tinyAsrEngineUrl('darwin', 'arm64'), /tinyasr-cli-darwin-arm64$/);
  assert.ok(NEEDED_PROGRAMS.stt.includes('tinyasr-cli.exe'));
});

test('setup unpacks the gzipped TinyASR model and VAD files', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-tinyasr-setup-'));
  try {
    const model = getModel('tinyasr-en-fa');
    const download = async ({ url, dest }) => {
      await fs.mkdir(join(dest, '..'), { recursive: true });
      await fs.writeFile(dest, gzipSync(url.includes('silero') ? 'vad-bytes' : 'model-bytes'));
      return { ok: true };
    };
    const target = await downloadModelFiles({ dir, model, download, remoteSizeImpl: async () => null });
    assert.equal(await fs.readFile(target, 'utf8'), 'model-bytes');
    assert.equal(
      await fs.readFile(join(dir, 'tinyasr-en-fa', 'silero_vad.onnx'), 'utf8'),
      'vad-bytes',
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});


test('an installed model on disk is recognised and never downloaded again', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-installed-skip-'));
  try {
    const model = getModel('tinyasr-en-fa');
    await fs.mkdir(join(dir, model.id), { recursive: true });
    await fs.writeFile(join(dir, model.id, model.runtimeFile), 'model-bytes');
    await fs.writeFile(join(dir, model.id, 'silero_vad.onnx'), 'vad-bytes');
    // No installed.json at all: the files alone must prove installation.
    const repaired = await repairInstalled(dir);
    assert.ok(repaired[model.id], 'repairInstalled must register the on-disk model');
    let downloads = 0;
    const download = async () => { downloads += 1; throw new Error('must-not-download'); };
    const settled = await installPlanModels({ dir, ids: [model.id], download });
    assert.deepEqual(settled.results.skipped, [model.id]);
    assert.equal(downloads, 0);
    const target = await downloadModelFiles({ dir, model, download, remoteSizeImpl: async () => null });
    assert.equal(await fs.readFile(target, 'utf8'), 'model-bytes');
    assert.equal(downloads, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test('prerequisites-only install never downloads a model', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-prereq-'));
  try {
    const urls = [];
    const download = async ({ url, dest }) => {
      urls.push(url);
      await fs.mkdir(join(dest, '..'), { recursive: true });
      await fs.writeFile(dest, 'program-bytes');
      return { ok: true };
    };
    const result = await installPrerequisites({ dir, hardware: WEAK, download });
    assert.equal(result.prerequisitesOnly, true);
    assert.ok(urls.every((url) => !/huggingface|qwen|ggml-[a-z0-9-]+\.bin/i.test(url)), `model URL downloaded: ${urls}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
