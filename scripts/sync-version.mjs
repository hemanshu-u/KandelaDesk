import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = readFileSync(resolve(rootDir, 'VERSION'), 'utf-8').trim();

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`Invalid VERSION value: "${version}". Expected semver like 0.1.0.`);
}

const jsonFiles = [
  'package.json',
  'apps/desktop/package.json',
  'apps/renderer/package.json',
  'packages/shared-types/package.json',
];

for (const relPath of jsonFiles) {
  const fullPath = resolve(rootDir, relPath);
  const raw = readFileSync(fullPath, 'utf-8');
  const parsed = JSON.parse(raw);
  parsed.version = version;
  if (parsed.dependencies && typeof parsed.dependencies['@kandeladesk/shared-types'] === 'string') {
    parsed.dependencies['@kandeladesk/shared-types'] = version;
  }
  writeFileSync(fullPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8');
}

const pyprojectPath = resolve(rootDir, 'backend', 'pyproject.toml');
const pyprojectRaw = readFileSync(pyprojectPath, 'utf-8');
const pyprojectNext = pyprojectRaw.replace(
  /^version\s*=\s*"[^"]*"/m,
  `version = "${version}"`,
);
if (pyprojectNext === pyprojectRaw && !pyprojectRaw.includes(`version = "${version}"`)) {
  throw new Error('Could not update version in backend/pyproject.toml');
}
writeFileSync(pyprojectPath, pyprojectNext, 'utf-8');

const pyVerPath = resolve(rootDir, 'backend', 'app', 'core', '_version.py');
writeFileSync(
  pyVerPath,
  `"""Generated fallback version constant synchronized from root \`VERSION\`."""\n\nAPP_VERSION = "${version}"\n`,
  'utf-8',
);

const brandingPath = resolve(rootDir, 'packages', 'shared-types', 'src', 'branding.ts');
const brandingRaw = readFileSync(brandingPath, 'utf-8');
const brandingNext = brandingRaw.replace(
  /export const BRAND_VERSION = '[^']*';/,
  `export const BRAND_VERSION = '${version}';`,
);
writeFileSync(brandingPath, brandingNext, 'utf-8');

console.log(`[sync-version] Synchronized version ${version} across all manifests.`);
