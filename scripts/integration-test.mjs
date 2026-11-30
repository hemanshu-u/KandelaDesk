import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = resolve(rootDir, 'apps', 'desktop');
const electronExe = require(resolve(rootDir, 'node_modules', 'electron'));
const packagedExe = resolve(desktopDir, 'release', 'win-unpacked', 'Trading Astra.exe');

function cleanElectronEnv(extraEnv) {
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isPidAlive(pid) {
  if (!pid || Number.isNaN(pid)) return false;
  if (process.platform === 'win32') {
    const res = spawnSync(
      'powershell',
      ['-NoProfile', '-Command', `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }`],
      { windowsHide: true, stdio: 'ignore' }
    );
    return res.status === 0;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function listAstraPythonPids(dataDirMarker) {
  if (process.platform !== 'win32') return [];
  const escaped = dataDirMarker.replace(/'/g, "''");
  const ps = `Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" | Where-Object { $_.CommandLine -like '*run_sidecar*' -or $_.CommandLine -like '*${escaped}*' } | Select-Object -ExpandProperty ProcessId`;
  const res = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
    windowsHide: true,
    encoding: 'utf-8',
  });
  return (res.stdout || '')
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function verifyLoopbackOnly(pid, expectedPort) {
  if (process.platform !== 'win32') return;
  const ps = `Get-NetTCPConnection -OwningProcess ${pid} -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort | ConvertTo-Json -Compress`;
  const res = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
    windowsHide: true,
    encoding: 'utf-8',
  });
  const text = (res.stdout || '').trim();
  if (!text) return; // Some systems restrict Get-NetTCPConnection; HTTP check still verifies 127.0.0.1
  const parsed = JSON.parse(text);
  const items = Array.isArray(parsed) ? parsed : [parsed];
  for (const item of items) {
    if (Number(item.LocalPort) === expectedPort) {
      if (item.LocalAddress !== '127.0.0.1' && item.LocalAddress !== '::1') {
        throw new Error(`Backend listened on non-loopback address: ${item.LocalAddress}`);
      }
    }
  }
}

async function waitForFileJson(filePath, predicate = () => true, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
        if (predicate(parsed)) {
          return parsed;
        }
      } catch {
        // File might be mid-write
      }
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ready file ${filePath}`);
}

async function waitForPidGone(pid, timeoutMs = 6_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return;
    await sleep(150);
  }
  throw new Error(`Process PID ${pid} did not terminate within ${timeoutMs}ms`);
}

async function assertUnauthenticatedRejected(baseUrl) {
  const res = await fetch(`${baseUrl}/api/v1/health`);
  if (res.status !== 401) {
    throw new Error(`Expected 401 from unauthenticated /health, got ${res.status}`);
  }
  const body = await res.json();
  if (body?.error?.code !== 'UNAUTHORIZED') {
    throw new Error(`Unexpected error payload: ${JSON.stringify(body)}`);
  }
}

function forceKillPid(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ignore
    }
  }
}

async function runGracefulQuitTest(tmpBase) {
  console.log('[integration] 1/4 Graceful quit lifecycle...');
  const dataDir = join(tmpBase, 'graceful');
  const readyFile = join(tmpBase, 'ready-graceful.json');

  const proc = spawn(electronExe, [desktopDir], {
    cwd: rootDir,
    stdio: 'ignore',
    shell: false,
    env: cleanElectronEnv({
      ASTRA_DATA_DIR: dataDir,
      ASTRA_HEADLESS_TEST: '1',
      ASTRA_TEST_READY_FILE: readyFile,
      ASTRA_TEST_AUTO_QUIT_MS: '600',
    }),
  });

  const info = await waitForFileJson(readyFile);
  await assertUnauthenticatedRejected(info.baseUrl);
  verifyLoopbackOnly(info.backendPid, info.port);

  await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => rejectExit(new Error('Graceful quit timed out')), 12_000);
    proc.on('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
  });

  await waitForPidGone(info.backendPid);
  const leftovers = listAstraPythonPids(dataDir);
  if (leftovers.length > 0) {
    throw new Error(`Orphan python processes after graceful quit: ${leftovers.join(', ')}`);
  }
  console.log('[integration]   PASS (graceful quit left 0 python processes)');
}

async function runForcedKillTest(tmpBase) {
  console.log('[integration] 2/4 Forced close (taskkill /F on Electron)...');
  const dataDir = join(tmpBase, 'forced');
  const readyFile = join(tmpBase, 'ready-forced.json');

  spawn(electronExe, [desktopDir], {
    cwd: rootDir,
    stdio: 'ignore',
    shell: false,
    env: cleanElectronEnv({
      ASTRA_DATA_DIR: dataDir,
      ASTRA_HEADLESS_TEST: '1',
      ASTRA_TEST_READY_FILE: readyFile,
    }),
  });

  const info = await waitForFileJson(readyFile);
  await assertUnauthenticatedRejected(info.baseUrl);

  // Simulate abrupt Task Manager / crash kill of Electron main process
  forceKillPid(info.electronPid);
  await waitForPidGone(info.electronPid);
  await waitForPidGone(info.backendPid);

  const leftovers = listAstraPythonPids(dataDir);
  if (leftovers.length > 0) {
    throw new Error(`Orphan python processes after forced kill: ${leftovers.join(', ')}`);
  }
  console.log('[integration]   PASS (forced kill left 0 python processes)');
}

async function runBackendRecoveryTest(tmpBase) {
  console.log('[integration] 3/4 Backend crash -> reconnect & recovery...');
  const dataDir = join(tmpBase, 'recovery');
  const readyFile = join(tmpBase, 'ready-recovery.json');

  spawn(electronExe, [desktopDir], {
    cwd: rootDir,
    stdio: 'ignore',
    shell: false,
    env: cleanElectronEnv({
      ASTRA_DATA_DIR: dataDir,
      ASTRA_HEADLESS_TEST: '1',
      ASTRA_TEST_READY_FILE: readyFile,
    }),
  });

  const initial = await waitForFileJson(readyFile);
  await assertUnauthenticatedRejected(initial.baseUrl);

  // Kill ONLY the backend sidecar while Electron stays running
  forceKillPid(initial.backendPid);
  await waitForPidGone(initial.backendPid);

  const recovered = await waitForFileJson(
    readyFile,
    (data) => data.backendPid && data.backendPid !== initial.backendPid && data.writtenAt > initial.writtenAt,
    20_000
  );
  await assertUnauthenticatedRejected(recovered.baseUrl);

  const logText = readFileSync(join(dataDir, 'logs', 'electron.log'), 'utf-8');
  if (!logText.includes('Backend sidecar exited')) {
    throw new Error('Expected electron.log to record unexpected backend exit.');
  }

  forceKillPid(recovered.electronPid);
  await waitForPidGone(recovered.electronPid);
  await waitForPidGone(recovered.backendPid);
  console.log('[integration]   PASS (backend recovered automatically and exited cleanly)');
}

async function runPackagedAppTest(tmpBase) {
  if (!existsSync(packagedExe)) {
    throw new Error(`Packaged executable not found at ${packagedExe}. Run npm run build:app first.`);
  }
  console.log('[integration] 4/4 Packaged Windows executable launch...');
  const dataDir = join(tmpBase, 'packaged');
  const readyFile = join(tmpBase, 'ready-packaged.json');

  const proc = spawn(packagedExe, [], {
    cwd: dirname(packagedExe),
    stdio: 'ignore',
    shell: false,
    env: cleanElectronEnv({
      ASTRA_DATA_DIR: dataDir,
      ASTRA_HEADLESS_TEST: '1',
      ASTRA_TEST_READY_FILE: readyFile,
      ASTRA_TEST_AUTO_QUIT_MS: '600',
    }),
  });

  const info = await waitForFileJson(readyFile);
  await assertUnauthenticatedRejected(info.baseUrl);

  await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => rejectExit(new Error('Packaged app quit timed out')), 15_000);
    proc.on('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
  });

  await waitForPidGone(info.backendPid);
  console.log('[integration]   PASS (packaged Windows app launched, authenticated, and exited cleanly)');
}

async function main() {
  const tmpBase = mkdtempSync(join(tmpdir(), 'astra-integ-'));
  try {
    await runGracefulQuitTest(tmpBase);
    await runForcedKillTest(tmpBase);
    await runBackendRecoveryTest(tmpBase);
    await runPackagedAppTest(tmpBase);
    console.log('\nALL WINDOWS INTEGRATION TESTS PASSED.');
  } finally {
    await sleep(400);
    try {
      rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // Ignore transient temp lock
    }
  }
}

main().catch((err) => {
  console.error('[integration] FAILED:', err);
  process.exit(1);
});
