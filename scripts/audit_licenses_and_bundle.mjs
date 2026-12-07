import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..');
const releaseUnpacked = join(repoRoot, 'apps', 'desktop', 'release', 'win-unpacked');
const resourcesDir = join(releaseUnpacked, 'resources');
const sidecarInternal = join(resourcesDir, 'sidecar', '_internal');
const asarPath = join(resourcesDir, 'app.asar');

let failures = 0;
function check(label, ok, detail = '') {
  const icon = ok ? 'PASS' : 'FAIL';
  console.log(`[audit][${icon}] ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

// 1. Shipped npm runtime dependency tree check (`npm ls --omit=dev`)
const npmOut = execFileSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['ls', '--omit=dev', '--all', '--json'],
  { cwd: repoRoot, encoding: 'utf-8', shell: process.platform === 'win32' },
);
const npmTree = JSON.parse(npmOut);
const prodNpmNames = new Set();
function walkDeps(node) {
  if (!node || !node.dependencies) return;
  for (const [k, v] of Object.entries(node.dependencies)) {
    prodNpmNames.add(k);
    walkDeps(v);
  }
}
walkDeps(npmTree);

check(
  'No dev-only caniuse-lite in production npm deps',
  !prodNpmNames.has('caniuse-lite'),
  `prod packages count=${prodNpmNames.size}`,
);
check(
  'Lightweight Charts runtime dependency present',
  prodNpmNames.has('lightweight-charts'),
);

// Check licenses of all prod npm packages installed in root/workspace node_modules
const ALLOWED_LICENSES = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'GPL-3.0-or-later',
  'MPL-2.0',
  'CC0-1.0',
]);
const nonStandardNpm = [];
for (const pkgName of prodNpmNames) {
  if (pkgName.startsWith('@kandeladesk/')) continue;
  const candidate = join(repoRoot, 'node_modules', pkgName, 'package.json');
  if (!existsSync(candidate)) continue;
  const meta = JSON.parse(readFileSync(candidate, 'utf-8'));
  const lic = typeof meta.license === 'string' ? meta.license : JSON.stringify(meta.license);
  const isOflFontPkg =
    lic === 'OFL-1.1' &&
    (pkgName.startsWith('@fontsource/') || pkgName.startsWith('@fontsource-variable/'));
  if (!ALLOWED_LICENSES.has(lic) && !isOflFontPkg) {
    nonStandardNpm.push(`${pkgName}@${meta.version} (${lic})`);
  }
}
check(
  'All production npm packages use GPLv3-compatible / OFL-1.1 font-asset licenses',
  nonStandardNpm.length === 0,
  nonStandardNpm.length ? nonStandardNpm.join(', ') : `${prodNpmNames.size} checked`,
);

// 2. Python venv check: confirm MetaTrader5 is NOT installed anywhere
const pyBin =
  process.platform === 'win32'
    ? join(repoRoot, 'backend', '.venv', 'Scripts', 'python.exe')
    : join(repoRoot, 'backend', '.venv', 'bin', 'python');
const pipJson = execFileSync(pyBin, ['-m', 'pip', 'list', '--format=json'], {
  cwd: repoRoot,
  encoding: 'utf-8',
});
const pipPkgs = JSON.parse(pipJson);
const pipNames = new Set(pipPkgs.map((p) => p.name.toLowerCase()));
check('MetaTrader5 NOT installed in backend/.venv', !pipNames.has('metatrader5'));

// 3. Packaged release bundle checks (only if win-unpacked was built)
if (existsSync(releaseUnpacked)) {
  check(
    'LICENSE shipped inside installer resources/',
    existsSync(join(resourcesDir, 'LICENSE')),
  );
  check(
    'THIRD_PARTY_LICENSES.md shipped inside installer resources/',
    existsSync(join(resourcesDir, 'THIRD_PARTY_LICENSES.md')),
  );

  const thirdPartyText = readFileSync(join(resourcesDir, 'THIRD_PARTY_LICENSES.md'), 'utf-8');
  check(
    'THIRD_PARTY_LICENSES.md preserves TradingView Lightweight Charts attribution',
    thirdPartyText.includes('TradingView Lightweight Charts') && thirdPartyText.includes('Apache-2.0'),
  );
  check(
    'THIRD_PARTY_LICENSES.md preserves Plus Jakarta Sans & JetBrains Mono OFL-1.1 font attributions',
    thirdPartyText.includes('Plus Jakarta Sans') &&
      thirdPartyText.includes('JetBrains Mono') &&
      thirdPartyText.includes('OFL-1.1'),
  );

  // Inspect app.asar entries via npx asar list
  const asarRes = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['asar', 'list', asarPath],
    { cwd: repoRoot, encoding: 'utf-8', shell: process.platform === 'win32' },
  );
  const asarFiles = asarRes.status === 0 ? asarRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  check(
    'No node_modules, source maps, or caniuse-lite inside app.asar',
    asarFiles.length > 0 &&
      !asarFiles.some((f) => f.includes('node_modules') || f.includes('caniuse-lite') || f.endsWith('.map')),
    `asar files=${asarFiles.length}`,
  );

  // Inspect PyInstaller _internal/ for excluded dev tools, MetaTrader5, or source/data bloat
  const internalEntries = existsSync(sidecarInternal) ? readdirSync(sidecarInternal) : [];
  const forbiddenPython = [
    'pytest',
    '_pytest',
    'mypy',
    'ruff',
    'pygments',
    'httpx',
    'httpcore',
    'pyinstaller',
    'metatrader5',
    'tkinter',
    'setuptools',
  ];
  const foundForbidden = internalEntries.filter((entry) => {
    const low = entry.toLowerCase();
    return forbiddenPython.some(
      (bad) => low === bad || low.startsWith(`${bad}-`) || low.startsWith(`${bad}.`),
    );
  });
  check(
    'Dev tools (pytest/mypy/ruff/pygments/httpx/pyinstaller) & MetaTrader5 excluded from sidecar _internal/',
    foundForbidden.length === 0,
    foundForbidden.length ? `found: ${foundForbidden.join(', ')}` : `clean (${internalEntries.length} top entries)`,
  );

  // Inspect renderer dist & resources for real market data or caniuse-lite leaks
  function walkFiles(dir) {
    const out = [];
    if (!existsSync(dir)) return out;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkFiles(full));
      else if (ent.isFile()) out.push(full);
    }
    return out;
  }
  const allPackagedFiles = walkFiles(releaseUnpacked);
  const dataLeaks = allPackagedFiles.filter((f) => {
    const low = f.toLowerCase();
    return (
      low.endsWith('.parquet') ||
      low.endsWith('.csv') ||
      low.includes('histdata') ||
      low.includes('exness')
    );
  });
  check(
    'Zero market data (.parquet/.csv/HistData/Exness) in packaged build',
    dataLeaks.length === 0,
    dataLeaks.length ? dataLeaks.join(', ') : `0 found across ${allPackagedFiles.length} files`,
  );

  const rendererAssetsDir = join(resourcesDir, 'renderer', 'assets');
  const bundledFonts = existsSync(rendererAssetsDir)
    ? readdirSync(rendererAssetsDir).filter((f) => f.endsWith('.woff2'))
    : [];
  check(
    'Offline SIL OFL .woff2 font assets bundled locally inside renderer/assets/',
    bundledFonts.some((f) => f.includes('plus-jakarta-sans')) &&
      bundledFonts.some((f) => f.includes('jetbrains-mono')),
    `${bundledFonts.length} .woff2 files`,
  );

  // Check installer exe size + sha256 if built
  const version = readFileSync(join(repoRoot, 'VERSION'), 'utf-8').trim();
  const setupExe = join(repoRoot, 'apps', 'desktop', 'release', `KandelaDesk-Setup-${version}.exe`);
  if (existsSync(setupExe)) {
    const mb = (statSync(setupExe).size / (1024 * 1024)).toFixed(2);
    check(
      `Installer ${`KandelaDesk-Setup-${version}.exe`} and .sha256 exist`,
      existsSync(`${setupExe}.sha256`),
      `${mb} MiB`,
    );
  }
}

if (failures > 0) {
  console.error(`\n[audit] FAILED with ${failures} issue(s).`);
  process.exit(1);
}
console.log('\n[audit] ALL LICENSE AND BUNDLE CHECKS PASSED.');
