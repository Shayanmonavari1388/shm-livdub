import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCpuInfo,
  parseNvidiaSmi,
  parseCudaVersion,
  parseLspci,
  parseWindowsVideoControllers,
  parseDf,
  parseSystemProfiler,
  pickBackend,
} from '../runtime/src/hardware.js';

const CPUINFO = `processor\t: 0
model name\t: Intel(R) Core(TM) i7-11800H @ 2.30GHz
cpu cores\t: 8
flags\t\t: fpu vme de sse sse2 avx avx2 avx512f
cpu MHz\t\t: 2300.000

processor\t: 1
model name\t: Intel(R) Core(TM) i7-11800H @ 2.30GHz
cpu cores\t: 8
flags\t\t: fpu vme de sse sse2 avx avx2 avx512f
cpu MHz\t\t: 2300.000
`;

test('parses /proc/cpuinfo model, cores, threads and instruction flags', () => {
  const cpu = parseCpuInfo(CPUINFO);
  assert.equal(cpu.model, 'Intel(R) Core(TM) i7-11800H @ 2.30GHz');
  assert.equal(cpu.cores, 8);
  assert.equal(cpu.threads, 2);
  assert.ok(cpu.flags.includes('avx2'));
  assert.equal(cpu.mhz, 2300);
});

test('parses nvidia-smi CSV and the CUDA driver version', () => {
  const gpus = parseNvidiaSmi(
    'NVIDIA GeForce RTX 3050 Laptop GPU, 6144, 5120, 555.42, 8.6\nNVIDIA GeForce GTX 1050, 2048, 1024, 555.42, 6.1\n',
  );
  assert.equal(gpus.length, 2);
  assert.equal(gpus[0].name, 'NVIDIA GeForce RTX 3050 Laptop GPU');
  assert.equal(gpus[0].vramMb, 6144);
  assert.equal(gpus[0].vramFreeMb, 5120);
  assert.equal(gpus[0].computeCapability, '8.6');
  assert.equal(gpus[0].vendor, 'nvidia');
  assert.equal(parseCudaVersion('| NVIDIA-SMI 555.42   Driver Version: 555.42   CUDA Version: 12.4 |'), '12.4');
  assert.equal(parseCudaVersion('no driver'), null);
});

test('parses lspci for an integrated Intel GPU', () => {
  const gpus = parseLspci('00:02.0 "VGA compatible controller" "Intel Corporation" "TigerLake-H GT1 [UHD Graphics]" -r01 "Lenovo" "Device 22c1"');
  assert.equal(gpus.length, 1);
  assert.equal(gpus[0].vendor, 'intel');
  assert.equal(gpus[0].vramMb, null);
  assert.deepEqual(gpus[0].backends, ['cpu']);
});

test('parses Windows video controllers and ignores the 32-bit AdapterRAM overflow', () => {
  const gpus = parseWindowsVideoControllers(
    '"Name","AdapterRAM","DriverVersion"\r\n"NVIDIA GeForce RTX 3060","4294967295","31.0.15.3623"\r\n"Microsoft Basic Display Adapter","0","10.0.1"\r\n',
  );
  assert.equal(gpus.length, 2);
  assert.equal(gpus[0].vramMb, null, 'a 32-bit overflow must not become 4096 GB');
  assert.equal(gpus[0].vendor, 'nvidia');
});

test('parses df output to free bytes', () => {
  const disks = parseDf('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 102400 51200 51200 50% /home\n');
  assert.equal(disks.length, 1);
  assert.equal(disks[0].mount, '/home');
  assert.equal(disks[0].freeBytes, 51200 * 1024);
});

test('parses macOS system_profiler GPU blocks', () => {
  const gpus = parseSystemProfiler('Graphics/Displays:\n\n      Chipset Model: Apple M1 Pro\n      Type: GPU\n      VRAM (Total): 16384 MB\n');
  assert.equal(gpus.length, 1);
  assert.equal(gpus[0].name, 'Apple M1 Pro');
  assert.equal(gpus[0].vramMb, 16384);
  assert.deepEqual(gpus[0].backends, ['metal']);
});

test('backend choice follows the real platform and GPU', () => {
  const nvidia = [{ vendor: 'nvidia', vramMb: 6144 }];
  assert.equal(pickBackend({ platform: 'linux', gpus: nvidia, avx2: true }), 'cuda');
  assert.equal(pickBackend({ platform: 'linux', gpus: [], avx2: true }), 'cpu-avx2');
  assert.equal(pickBackend({ platform: 'win32', gpus: [], avx2: false }), 'directml');
  assert.equal(pickBackend({ platform: 'darwin', gpus: [], avx2: false }), 'metal');
});
