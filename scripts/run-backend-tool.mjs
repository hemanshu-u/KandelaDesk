import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = resolve(rootDir, 'backend');
const venvPython =
  process.platform === 'win32'
    ? resolve(backendDir, '.venv', 'Scripts', 'python.exe')
    : resolve(backendDir, '.venv', 'bin', 'python');

const pythonBin =
  process.env.KANDELA_PYTHON_PATH ||
  process.env.ASTRA_PYTHON_PATH ||
  (existsSync(venvPython) ? venvPython : 'python');
const args = process.argv.slice(2);

const result = spawnSync(pythonBin, args, {
  cwd: backendDir,
  stdio: 'inherit',
  shell: false,
});

if (result.error) {
  console.error(`Failed to run ${pythonBin}:`, result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
