import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = resolve(rootDir, 'apps', 'desktop');
const rendererUrl = 'http://127.0.0.1:5173';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForReady(url, files, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const filesReady = files.every((f) => existsSync(f));
    if (filesReady) {
      try {
        const res = await fetch(url);
        if (res.ok) return;
      } catch {
        // Still starting
      }
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for dev server (${url}) and desktop build.`);
}

function killTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } else {
    child.kill('SIGTERM');
  }
}

async function main() {
  console.log('[dev] Building @trading-astra/shared-types...');
  const tscBin = resolve(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const sharedBuild = spawnSync(
    process.execPath,
    [tscBin, '-p', resolve(rootDir, 'packages', 'shared-types', 'tsconfig.json')],
    {
      cwd: rootDir,
      stdio: 'inherit',
      shell: false,
    }
  );
  if (sharedBuild.status !== 0) {
    process.exit(sharedBuild.status ?? 1);
  }

  console.log('[dev] Starting Vite renderer dev server and Electron TS watcher...');
  const viteBin = resolve(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
  const viteProc = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], {
    cwd: resolve(rootDir, 'apps', 'renderer'),
    stdio: 'inherit',
    shell: false,
  });

  const desktopWatchProc = spawn('node', ['build.mjs', '--watch'], {
    cwd: desktopDir,
    stdio: 'inherit',
    shell: false,
  });

  let electronProc = null;
  const cleanup = () => {
    killTree(electronProc);
    killTree(desktopWatchProc);
    killTree(viteProc);
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  try {
    await waitForReady(rendererUrl, [
      resolve(desktopDir, 'dist', 'main.js'),
      resolve(desktopDir, 'dist', 'preload.js'),
    ]);

    const electronExe = require(resolve(rootDir, 'node_modules', 'electron'));
    const childEnv = {
      ...process.env,
      VITE_DEV_SERVER_URL: rendererUrl,
      ASTRA_CONSOLE_LOG: '1',
    };
    delete childEnv.ELECTRON_RUN_AS_NODE;

    console.log('[dev] Launching Electron with backend sidecar...');
    electronProc = spawn(electronExe, [desktopDir], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: false,
      env: childEnv,
    });

    electronProc.on('exit', (code) => {
      cleanup();
      process.exit(code ?? 0);
    });
  } catch (err) {
    console.error('[dev] Startup failed:', err);
    cleanup();
    process.exit(1);
  }
}

main();
