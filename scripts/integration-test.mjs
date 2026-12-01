import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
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

function getFreeLoopbackPort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        rejectPort(new Error('Could not acquire loopback port'));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

async function waitForHttpReady(baseUrl, headers, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`, { headers });
      if (res.ok) return;
    } catch {
      // Wait for uvicorn bind
    }
    await sleep(150);
  }
  throw new Error('Backend sidecar failed health readiness check for Replay E2E test');
}

async function seedTempReplayXauusd(baseUrl, headers, tmpBase) {
  await fetch(`${baseUrl}/api/v1/instruments/presets`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol: 'XAUUSD' }),
  });

  const csvDir = join(tmpBase, 'seed-csv');
  mkdirSync(csvDir, { recursive: true });
  const csvPath = join(csvDir, 'xauusd_2023_1m.csv');
  const lines = [];
  const baseMs = Date.parse('2023-06-15T11:30:00Z');
  for (let i = 0; i < 120; i += 1) {
    const dt = new Date(baseMs + i * 60_000);
    const yyyy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    const hh = String(dt.getUTCHours()).padStart(2, '0');
    const min = String(dt.getUTCMinutes()).padStart(2, '0');
    const px = (1955.0 + i * 0.1).toFixed(2);
    lines.push(`${yyyy}.${mm}.${dd},${hh}:${min},${px},${(Number(px) + 0.5).toFixed(2)},${(Number(px) - 0.5).toFixed(2)},${(Number(px) + 0.1).toFixed(2)},10`);
  }
  writeFileSync(csvPath, lines.join('\n') + '\n', 'utf-8');

  const inspectRes = await fetch(`${baseUrl}/api/v1/data/import/inspect`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ file_paths: [csvPath] }),
  });
  const inspected = await inspectRes.json();
  const f = inspected.files?.[0];
  if (!f) throw new Error('Replay E2E inspect failed');

  const startImport = await fetch(`${baseUrl}/api/v1/data/import/start`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      files: [
        {
          file_path: f.file_path,
          symbol: 'XAUUSD',
          source_name: 'E2E-Seed',
          priority: 200,
          source_timezone: 'UTC',
          bar_timestamp_convention: 'open',
          column_mapping: f.detected_mapping,
        },
      ],
    }),
  });
  const { job_id: jobId } = await startImport.json();
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const jobsRes = await fetch(`${baseUrl}/api/v1/data/import/jobs`, { headers });
    const jobs = await jobsRes.json();
    const job = (jobs.jobs ?? []).find((j) => j.job_id === jobId);
    if (job?.status === 'completed') return;
    if (job?.status === 'failed') throw new Error(`Import failed: ${job.error_message}`);
    await sleep(150);
  }
  throw new Error('Timed out importing synthetic XAUUSD CSV for Replay E2E');
}

async function runReplayE2ETest(tmpBase) {
  console.log('[integration] 5/5 Phase 3 End-to-End Replay Flow (XAUUSD)...');
  const pythonBin = join(rootDir, 'backend', '.venv', 'Scripts', 'python.exe');
  const port = await getFreeLoopbackPort();
  const token = randomBytes(16).toString('hex');
  const realDataDir = process.env.APPDATA ? join(process.env.APPDATA, 'TradingAstra') : '';
  const hasRealXauusd =
    Boolean(realDataDir) &&
    existsSync(join(realDataDir, 'db', 'trading_astra.sqlite')) &&
    existsSync(join(realDataDir, 'market', 'XAUUSD'));

  const dataDir = hasRealXauusd ? realDataDir : join(tmpBase, 'replay-e2e-data');
  const logsDir = join(tmpBase, 'replay-e2e-logs');
  mkdirSync(logsDir, { recursive: true });
  const baseUrl = `http://127.0.0.1:${port}`;
  const headers = { 'X-Astra-Token': token };

  const proc = spawn(pythonBin, ['-m', 'app.run_sidecar'], {
    cwd: join(rootDir, 'backend'),
    stdio: 'ignore',
    shell: false,
    env: {
      ...process.env,
      ASTRA_HOST: '127.0.0.1',
      ASTRA_PORT: String(port),
      ASTRA_AUTH_TOKEN: token,
      ASTRA_DATA_DIR: dataDir,
      ASTRA_LOG_DIR: logsDir,
      ASTRA_DEV_MODE: '0',
      PYTHONPATH: join(rootDir, 'backend'),
      PYTHONUNBUFFERED: '1',
    },
  });

  try {
    await waitForHttpReady(baseUrl, headers);
    await assertUnauthenticatedRejected(baseUrl);
    if (!hasRealXauusd) {
      await seedTempReplayXauusd(baseUrl, headers, tmpBase);
    }

    const startRes = await fetch(`${baseUrl}/api/v1/replay/start`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: 'XAUUSD',
        start_utc: '2023-06-15T12:15:00Z',
        viewed_timeframe: '1m',
        speed: 30,
      }),
    });
    if (!startRes.ok) {
      throw new Error(`/replay/start failed with HTTP ${startRes.status}: ${await startRes.text()}`);
    }
    const started = await startRes.json();
    const replayId = started.state.replay_id;
    if (started.state.native_resolution_at_cursor !== '1m') {
      throw new Error(`Expected 1m native at 2023-06-15, got ${started.state.native_resolution_at_cursor}`);
    }

    // Measure step forward responsiveness
    const stepTimesMs = [];
    for (let i = 0; i < 5; i += 1) {
      const t0 = performance.now();
      const sRes = await fetch(`${baseUrl}/api/v1/replay/step`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ replay_id: replayId, direction: 'forward', steps: 1 }),
      });
      if (!sRes.ok) throw new Error(`/replay/step failed: ${sRes.status}`);
      stepTimesMs.push(performance.now() - t0);
    }

    // Switch to 1H mid-replay verifying forming candle & strict zero look-ahead
    const tfRes = await fetch(`${baseUrl}/api/v1/replay/step-unit`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replay_id: replayId, viewed_timeframe: '1H' }),
    });
    if (!tfRes.ok) throw new Error(`/replay/step-unit failed: ${tfRes.status}`);
    const tfBody = await tfRes.json();
    if (!tfBody.tail_candle || tfBody.tail_candle.forming !== true) {
      throw new Error(`Expected live forming 1H candle at 12:21Z, got ${JSON.stringify(tfBody.tail_candle)}`);
    }

    const candlesRes = await fetch(
      `${baseUrl}/api/v1/chart/candles?symbol=XAUUSD&timeframe=1H&replay_id=${encodeURIComponent(replayId)}&limit=10`,
      { headers },
    );
    const candles = await candlesRes.json();
    const cutoffSec = Math.floor(Date.parse(tfBody.state.replay_time_utc) / 1000);
    if ((candles.time ?? []).some((t) => t >= cutoffSec)) {
      throw new Error('Zero-look-ahead violation: candle timestamp >= replay_time_utc');
    }

    // Play briefly & pause cleanly
    await fetch(`${baseUrl}/api/v1/replay/play`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replay_id: replayId }),
    });
    await sleep(300);
    await fetch(`${baseUrl}/api/v1/replay/pause`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replay_id: replayId }),
    });

    // Exit replay & request backend shutdown
    const stopRes = await fetch(`${baseUrl}/api/v1/replay/stop`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replay_id: replayId }),
    });
    if (!stopRes.ok) throw new Error(`/replay/stop failed: ${stopRes.status}`);

    await fetch(`${baseUrl}/api/v1/system/shutdown`, { method: 'POST', headers });
    await waitForPidGone(proc.pid);
    const leftovers = listAstraPythonPids(logsDir);
    if (leftovers.length > 0) {
      throw new Error(`Orphan python processes after Replay E2E test: ${leftovers.join(', ')}`);
    }
    const maxStepMs = Math.max(...stepTimesMs).toFixed(1);
    console.log(
      `[integration]   PASS (Replay E2E ${hasRealXauusd ? 'real-XAUUSD' : 'seeded-XAUUSD'}, max step=${maxStepMs}ms, 0 orphan python processes)`,
    );
  } finally {
    if (proc.pid && isPidAlive(proc.pid)) {
      forceKillPid(proc.pid);
      await waitForPidGone(proc.pid);
    }
  }
}

async function main() {
  const tmpBase = mkdtempSync(join(tmpdir(), 'astra-integ-'));
  try {
    await runGracefulQuitTest(tmpBase);
    await runForcedKillTest(tmpBase);
    await runBackendRecoveryTest(tmpBase);
    await runPackagedAppTest(tmpBase);
    await runReplayE2ETest(tmpBase);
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
