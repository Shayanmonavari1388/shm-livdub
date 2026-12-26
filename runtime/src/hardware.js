/**
 * Hardware detection.
 *
 * Every value comes from a real operating-system source: the Node os module,
 * /proc, sysctl, nvidia-smi, lspci, wmic/Get-CimInstance, system_profiler, df.
 * When a source is missing the field stays null. Nothing is estimated.
 *
 * The parsers are pure functions so they can be tested with real tool output.
 */
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';

const COMMAND_TIMEOUT_MS = 5000;

/** Run a command and return stdout, or null when it is missing or fails. */
export function runCommand(file, args = [], options = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, ...options },
      (error, stdout) => {
        if (error && !stdout) resolve(null);
        else resolve(String(stdout || ''));
      },
    );
  });
}

/* ----------------------------- parsers ----------------------------- */

/** /proc/cpuinfo -> model name, core count, threads, flags. */
export function parseCpuInfo(text) {
  const rows = String(text || '');
  const result = { model: null, cores: null, threads: null, flags: [], mhz: null };
  const model = /model name\s*:\s*(.+)/i.exec(rows);
  if (model) result.model = model[1].trim();
  const processors = rows.split(/\n\s*\n/).filter((block) => /processor\s*:/.test(block));
  if (processors.length) result.threads = processors.length;
  const cores = /cpu cores\s*:\s*(\d+)/i.exec(rows);
  if (cores) result.cores = Number(cores[1]);
  const flags = /^flags\s*:\s*(.+)$/im.exec(rows);
  if (flags) result.flags = flags[1].trim().split(/\s+/);
  const mhz = /cpu MHz\s*:\s*([\d.]+)/i.exec(rows);
  if (mhz) result.mhz = Math.round(Number(mhz[1]));
  return result;
}

/** nvidia-smi --query-gpu=name,memory.total,memory.free,driver_version,compute_cap --format=csv,noheader,nounits */
export function parseNvidiaSmi(text) {
  const gpus = [];
  for (const line of String(text || '').split('\n')) {
    const cells = line.split(',').map((cell) => cell.trim());
    if (cells.length < 5 || !cells[0] || /^name$/i.test(cells[0])) continue;
    const total = Number(cells[1]);
    const free = Number(cells[2]);
    if (!Number.isFinite(total)) continue;
    gpus.push({
      vendor: 'nvidia',
      name: cells[0],
      vramMb: Math.round(total),
      vramFreeMb: Number.isFinite(free) ? Math.round(free) : null,
      driverVersion: cells[3] || null,
      computeCapability: cells[4] || null,
      backends: ['cuda'],
    });
  }
  return gpus;
}

/** The plain nvidia-smi header carries the CUDA driver API version. */
export function parseCudaVersion(text) {
  const match = /CUDA Version:\s*([\d.]+)/i.exec(String(text || ''));
  return match ? match[1] : null;
}

/** lspci -mm output of VGA/3D controllers. */
export function parseLspci(text) {
  const gpus = [];
  for (const line of String(text || '').split('\n')) {
    // lspci -mm: address "class" "vendor" "device" -r01 "subvendor" "subdevice"
    const match = /^(\S+)\s+"([^"]+)"\s+"([^"]+)"\s+"([^"]+)"/.exec(line.trim());
    if (!match) continue;
    const deviceClass = match[2];
    if (!/VGA compatible controller|3D controller|Display controller/i.test(deviceClass)) continue;
    const vendor = match[3];
    const isNvidia = /nvidia/i.test(vendor);
    // "Corporation" contains "ati": match whole vendor words only.
    const isAmd = /\bamd\b|advanced micro devices|\bati\b|radeon/i.test(vendor);
    gpus.push({
      vendor: isNvidia ? 'nvidia' : isAmd ? 'amd' : /intel/i.test(vendor) ? 'intel' : 'unknown',
      name: `${vendor} ${match[4]}`.trim(),
      vramMb: null,
      vramFreeMb: null,
      driverVersion: null,
      computeCapability: null,
      backends: isNvidia ? ['cuda'] : ['cpu'],
    });
  }
  return gpus;
}

/** PowerShell Get-CimInstance Win32_VideoController output (CSV). */
export function parseWindowsVideoControllers(text) {
  const gpus = [];
  for (const line of String(text || '').split('\n')) {
    const cells = line.split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''));
    if (cells.length < 2 || !cells[0] || /^name$/i.test(cells[0])) continue;
    // AdapterRAM is a signed 32-bit value in WMI: above 2 GB it overflows.
    const ram = Number(cells[1]);
    const isNvidia = /nvidia/i.test(cells[0]);
    gpus.push({
      vendor: isNvidia ? 'nvidia' : /amd|radeon/i.test(cells[0]) ? 'amd' : /intel/i.test(cells[0]) ? 'intel' : 'unknown',
      name: cells[0],
      vramMb: Number.isFinite(ram) && ram > 0 && ram < 4294967295 ? Math.round(ram / (1024 * 1024)) : null,
      vramFreeMb: null,
      driverVersion: cells[2] || null,
      computeCapability: null,
      backends: isNvidia ? ['cuda'] : ['cpu'],
    });
  }
  return gpus;
}

/** `df -kP` output -> mount points with free space in bytes. */
export function parseDf(text) {
  const disks = [];
  for (const line of String(text || '').split('\n')) {
    const cells = line.trim().split(/\s+/);
    if (cells.length < 6) continue;
    const availableKb = Number(cells[3]);
    if (!Number.isFinite(availableKb)) continue;
    disks.push({ mount: cells[5], freeBytes: availableKb * 1024 });
  }
  return disks;
}

/** `system_profiler SPDisplaysDataType` -> GPU names and VRAM. */
export function parseSystemProfiler(text) {
  const gpus = [];
  const blocks = String(text || '').split(/\n\s*\n/);
  for (const block of blocks) {
    const chip = /Chipset Model:\s*(.+)/.exec(block);
    if (!chip) continue;
    const vram = /VRAM \(Total\):\s*(\d+)\s*MB/i.exec(block) || /VRAM \(Dynamic, Max\):\s*(\d+)\s*MB/i.exec(block);
    const vendor = /Vendor:\s*(.+)/.exec(block);
    gpus.push({
      vendor: /nvidia/i.test(chip[1]) ? 'nvidia' : /amd|ati/i.test(chip[1]) ? 'amd' : /intel/i.test(chip[1]) ? 'intel' : 'unknown',
      name: chip[1].trim(),
      vramMb: vram ? Number(vram[1]) : null,
      vramFreeMb: null,
      driverVersion: null,
      computeCapability: null,
      backends: ['metal'],
      vendorId: vendor ? vendor[1].trim() : null,
    });
  }
  return gpus;
}

/** Pick the backend the runtime will use for this machine. */
export function pickBackend({ platform, gpus = [], avx2 = false }) {
  if (platform === 'darwin') return 'metal';
  const nvidia = gpus.find((gpu) => gpu.vendor === 'nvidia' && gpu.vramMb);
  if (nvidia) return 'cuda';
  if (platform === 'win32') return 'directml';
  return avx2 ? 'cpu-avx2' : 'cpu';
}

/* ---------------------------- detection ---------------------------- */

async function detectCpu() {
  const cpus = os.cpus();
  const info = {
    model: cpus.length ? cpus[0].model.trim() : null,
    cores: os.availableParallelism ? os.availableParallelism() : cpus.length,
    threads: cpus.length,
    mhz: cpus.length ? cpus[0].speed : null,
    arch: os.arch(),
    flags: [],
    avx: false,
    avx2: false,
    source: 'os.cpus',
  };

  if (process.platform === 'linux') {
    try {
      const text = await fs.readFile('/proc/cpuinfo', 'utf8');
      const parsed = parseCpuInfo(text);
      if (parsed.model) info.model = parsed.model;
      if (parsed.cores) info.cores = parsed.cores;
      if (parsed.threads) info.threads = parsed.threads;
      info.flags = parsed.flags;
      info.source = '/proc/cpuinfo';
    } catch {
      // keep the os.cpus values
    }
  } else if (process.platform === 'darwin') {
    const features = await runCommand('sysctl', ['-n', 'machdep.cpu.features']);
    if (features) {
      info.flags = features.trim().split(/\s+/).filter(Boolean);
      info.source = 'sysctl';
    }
  }

  const lower = info.flags.map((flag) => flag.toLowerCase());
  info.avx = lower.includes('avx');
  info.avx2 = lower.includes('avx2');
  if (!info.flags.length) info.source = 'os.cpus (no instruction flags reported)';
  return info;
}

async function detectGpus() {
  let gpus = [];
  const smi = await runCommand('nvidia-smi', [
    '--query-gpu=name,memory.total,memory.free,driver_version,compute_cap',
    '--format=csv,noheader,nounits',
  ]);
  if (smi) gpus = parseNvidiaSmi(smi);

  if (!gpus.length && process.platform === 'linux') {
    const lspci = await runCommand('lspci', ['-mm']);
    if (lspci) gpus = parseLspci(lspci);
  }
  if (!gpus.length && process.platform === 'win32') {
    const wmic = await runCommand('powershell', [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Csv -NoTypeInformation',
    ]);
    if (wmic) gpus = parseWindowsVideoControllers(wmic);
  }
  if (!gpus.length && process.platform === 'darwin') {
    const profiler = await runCommand('system_profiler', ['SPDisplaysDataType']);
    if (profiler) gpus = parseSystemProfiler(profiler);
  }

  let cudaVersion = null;
  if (gpus.some((gpu) => gpu.vendor === 'nvidia')) {
    cudaVersion = parseCudaVersion(await runCommand('nvidia-smi', []));
    for (const gpu of gpus) gpu.cudaVersion = cudaVersion;
  }
  return gpus;
}

async function detectDisks() {
  if (process.platform === 'win32') {
    const out = await runCommand('powershell', [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,FreeSpace | ConvertTo-Csv -NoTypeInformation',
    ]);
    const disks = [];
    for (const line of String(out || '').split('\n')) {
      const cells = line.split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''));
      const free = Number(cells[1]);
      if (cells[0] && /^[A-Z]:$/.test(cells[0]) && Number.isFinite(free)) {
        disks.push({ mount: cells[0], freeBytes: free });
      }
    }
    return disks;
  }
  const df = await runCommand('df', ['-kP']);
  const disks = df ? parseDf(df) : [];
  const seen = new Set();
  return disks.filter((disk) => {
    if (seen.has(disk.mount)) return false;
    seen.add(disk.mount);
    return true;
  });
}

function detectOs() {
  const release = os.release();
  return {
    platform: process.platform,
    name:
      process.platform === 'win32'
        ? 'Windows'
        : process.platform === 'darwin'
          ? 'macOS'
          : 'Linux',
    release,
    arch: os.arch(),
    node: process.version,
    totalMemBytes: os.totalmem(),
    freeMemBytes: os.freemem(),
  };
}

/** Real hardware report. Nothing here is guessed. */
export async function detectHardware({ modelsDir = null } = {}) {
  const [cpu, gpus, disks] = await Promise.all([detectCpu(), detectGpus(), detectDisks()]);
  const osInfo = detectOs();
  const backend = pickBackend({ platform: process.platform, gpus, avx2: cpu.avx2 });

  const suggestions = disks
    .slice()
    .sort((a, b) => b.freeBytes - a.freeBytes)
    .map((disk) => disk.mount);

  return {
    detectedAt: new Date().toISOString(),
    cpu,
    gpus,
    memory: {
      totalMb: Math.round(osInfo.totalMemBytes / (1024 * 1024)),
      freeMb: Math.round(osInfo.freeMemBytes / (1024 * 1024)),
    },
    os: osInfo,
    disks,
    suggestions: {
      backend,
      installDir: modelsDir || null,
      largestFreeMount: suggestions[0] || null,
    },
  };
}
