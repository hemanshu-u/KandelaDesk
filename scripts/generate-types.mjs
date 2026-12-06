import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = resolve(rootDir, 'backend');
const sharedTypesDir = resolve(rootDir, 'packages', 'shared-types');
const generatedDir = resolve(sharedTypesDir, 'src', 'generated');
const openApiPath = resolve(sharedTypesDir, 'openapi.json');
const tsOutputPath = resolve(generatedDir, 'api-schema.ts');

const venvPython =
  process.platform === 'win32'
    ? resolve(backendDir, '.venv', 'Scripts', 'python.exe')
    : resolve(backendDir, '.venv', 'bin', 'python');
const pythonBin =
  process.env.KANDELA_PYTHON_PATH ||
  process.env.ASTRA_PYTHON_PATH ||
  (existsSync(venvPython) ? venvPython : 'python');

mkdirSync(generatedDir, { recursive: true });

console.log('[generate:types] Exporting OpenAPI schema from FastAPI backend...');
const pyRes = spawnSync(pythonBin, ['-m', 'app.core.schema_export', openApiPath], {
  cwd: backendDir,
  stdio: 'inherit',
  shell: false,
});
if (pyRes.status !== 0) {
  process.exit(pyRes.status ?? 1);
}

console.log('[generate:types] Generating TypeScript definitions with openapi-typescript...');
const openapiCliJs = resolve(rootDir, 'node_modules', 'openapi-typescript', 'bin', 'cli.js');
const genRes = spawnSync(process.execPath, [openapiCliJs, openApiPath, '-o', tsOutputPath], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: false,
});
if (genRes.status !== 0) {
  process.exit(genRes.status ?? 1);
}

// Prefix generated banner for clarity
if (!existsSync(tsOutputPath)) {
  writeFileSync(tsOutputPath, '// Failed to generate api-schema.ts\n', 'utf-8');
  process.exit(1);
}

console.log('[generate:types] Building @kandeladesk/shared-types...');
const tscCliJs = resolve(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
const buildRes = spawnSync(
  process.execPath,
  [tscCliJs, '-p', resolve(sharedTypesDir, 'tsconfig.json')],
  {
    cwd: rootDir,
    stdio: 'inherit',
    shell: false,
  }
);
process.exit(buildRes.status ?? 1);
