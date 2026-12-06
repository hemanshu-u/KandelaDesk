import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..');
const version = readFileSync(join(repoRoot, 'VERSION'), 'utf-8').trim();
const releaseDir = join(repoRoot, 'apps', 'desktop', 'release');
const setupName = `KandelaDesk-Setup-${version}.exe`;
const setupPath = join(releaseDir, setupName);

if (!existsSync(setupPath)) {
  console.error(`[checksums] Installer not found at ${setupPath}`);
  process.exit(1);
}

const hash = createHash('sha256').update(readFileSync(setupPath)).digest('hex');
const sizeBytes = statSync(setupPath).size;
const shaPath = `${setupPath}.sha256`;
writeFileSync(shaPath, `${hash} *${basename(setupPath)}\n`, 'utf-8');

const summaryPath = join(releaseDir, 'SHA256SUMS.txt');
writeFileSync(summaryPath, `${hash}  ${basename(setupPath)}\n`, 'utf-8');

console.log(
  `[checksums] ${setupName}: ${(sizeBytes / (1024 * 1024)).toFixed(2)} MiB (${sizeBytes} bytes)`,
);
console.log(`[checksums] SHA-256: ${hash}`);
console.log(`[checksums] Wrote ${shaPath} and ${summaryPath}`);
