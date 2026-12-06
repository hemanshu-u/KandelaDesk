import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, statSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..');
const backendDir = join(repoRoot, 'backend');
const venvPyInstaller =
  process.platform === 'win32'
    ? join(backendDir, '.venv', 'Scripts', 'pyinstaller.exe')
    : join(backendDir, '.venv', 'bin', 'pyinstaller');

const pyinstallerBin = existsSync(venvPyInstaller) ? venvPyInstaller : 'pyinstaller';
const desktopBuildDir = join(repoRoot, 'apps', 'desktop', 'build');
const outSidecarDir = join(desktopBuildDir, 'sidecar');
const workDir = join(backendDir, 'build', 'pyinstaller-work');

if (existsSync(outSidecarDir)) {
  rmSync(outSidecarDir, { recursive: true, force: true });
}

console.log(`[build-sidecar] Running PyInstaller using ${pyinstallerBin}...`);
const res = spawnSync(
  pyinstallerBin,
  [
    '--clean',
    '-y',
    '--distpath',
    desktopBuildDir,
    '--workpath',
    workDir,
    join(backendDir, 'kandeladesk_sidecar.spec'),
  ],
  {
    cwd: backendDir,
    stdio: 'inherit',
    shell: false,
  },
);

if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

const exeName = process.platform === 'win32' ? 'kandeladesk-sidecar.exe' : 'kandeladesk-sidecar';
const builtExe = join(outSidecarDir, exeName);
if (!existsSync(builtExe)) {
  console.error(`[build-sidecar] ERROR: Expected bundled sidecar binary at ${builtExe}`);
  process.exit(1);
}

function folderSizeBytes(dirPath) {
  let total = 0;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const p = join(dirPath, entry.name);
    if (entry.isDirectory()) total += folderSizeBytes(p);
    else if (entry.isFile()) total += statSync(p).size;
  }
  return total;
}

const bytes = folderSizeBytes(outSidecarDir);
console.log(
  `[build-sidecar] Built ${builtExe} (total sidecar bundle ${(bytes / (1024 * 1024)).toFixed(2)} MiB).`,
);
