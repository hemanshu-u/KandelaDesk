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
const packagedExe = resolve(desktopDir, 'release', 'win-unpacked', 'KandelaDesk.exe');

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

function listKandelaPythonPids(dataDirMarker, excludePids = new Set()) {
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
    .filter((n) => Number.isInteger(n) && n > 0 && !excludePids.has(n));
}

function listPackagedKandelaDeskPids() {
  if (process.platform !== 'win32') return [];
  const ps = `Get-Process -Name 'KandelaDesk' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id`;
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

async function runGracefulQuitTest(tmpBase, baselinePids) {
  console.log('[integration] 1/6 Graceful quit lifecycle...');
  const dataDir = join(tmpBase, 'graceful');
  const readyFile = join(tmpBase, 'ready-graceful.json');

  const proc = spawn(electronExe, [desktopDir], {
    cwd: rootDir,
    stdio: 'ignore',
    shell: false,
    env: cleanElectronEnv({
      KANDELA_DATA_DIR: dataDir,
      KANDELA_HEADLESS_TEST: '1',
      KANDELA_TEST_READY_FILE: readyFile,
      KANDELA_TEST_AUTO_QUIT_MS: '600',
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
  const leftovers = listKandelaPythonPids(dataDir, baselinePids);
  if (leftovers.length > 0) {
    throw new Error(`Orphan python processes after graceful quit: ${leftovers.join(', ')}`);
  }
  console.log('[integration]   PASS (graceful quit left 0 python processes)');
}

async function runForcedKillTest(tmpBase, baselinePids) {
  console.log('[integration] 2/6 Forced close (taskkill /F on Electron)...');
  const dataDir = join(tmpBase, 'forced');
  const readyFile = join(tmpBase, 'ready-forced.json');

  spawn(electronExe, [desktopDir], {
    cwd: rootDir,
    stdio: 'ignore',
    shell: false,
    env: cleanElectronEnv({
      KANDELA_DATA_DIR: dataDir,
      KANDELA_HEADLESS_TEST: '1',
      KANDELA_TEST_READY_FILE: readyFile,
    }),
  });

  const info = await waitForFileJson(readyFile);
  await assertUnauthenticatedRejected(info.baseUrl);

  // Simulate abrupt Task Manager / crash kill of Electron main process
  forceKillPid(info.electronPid);
  await waitForPidGone(info.electronPid);
  await waitForPidGone(info.backendPid);

  const leftovers = listKandelaPythonPids(dataDir, baselinePids);
  if (leftovers.length > 0) {
    throw new Error(`Orphan python processes after forced kill: ${leftovers.join(', ')}`);
  }
  console.log('[integration]   PASS (forced kill left 0 python processes)');
}

async function runBackendRecoveryTest(tmpBase) {
  console.log('[integration] 3/6 Backend crash -> reconnect & recovery...');
  const dataDir = join(tmpBase, 'recovery');
  const readyFile = join(tmpBase, 'ready-recovery.json');

  spawn(electronExe, [desktopDir], {
    cwd: rootDir,
    stdio: 'ignore',
    shell: false,
    env: cleanElectronEnv({
      KANDELA_DATA_DIR: dataDir,
      KANDELA_HEADLESS_TEST: '1',
      KANDELA_TEST_READY_FILE: readyFile,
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
  console.log('[integration] 4/6 Packaged Windows executable launch...');
  const dataDir = join(tmpBase, 'packaged');
  const readyFile = join(tmpBase, 'ready-packaged.json');

  const proc = spawn(packagedExe, [], {
    cwd: dirname(packagedExe),
    stdio: 'ignore',
    shell: false,
    env: cleanElectronEnv({
      KANDELA_DATA_DIR: dataDir,
      KANDELA_HEADLESS_TEST: '1',
      KANDELA_TEST_READY_FILE: readyFile,
      KANDELA_TEST_AUTO_QUIT_MS: '1500',
    }),
  });

  const info = await waitForFileJson(readyFile);
  await assertUnauthenticatedRejected(info.baseUrl);
  const runningExePids = listPackagedKandelaDeskPids();
  if (process.platform === 'win32' && runningExePids.length === 0) {
    throw new Error('Expected running packaged process named KandelaDesk.exe.');
  }

  await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => rejectExit(new Error('Packaged app quit timed out')), 15_000);
    proc.on('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
  });

  await waitForPidGone(info.backendPid);
  const leftoverExe = listPackagedKandelaDeskPids();
  if (process.platform === 'win32' && leftoverExe.length > 0) {
    throw new Error(`Orphan KandelaDesk.exe process remained: ${leftoverExe.join(', ')}`);
  }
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
  const lines = ['time,open,high,low,close,volume'];
  const baseMs = Date.parse('2023-06-15T11:30:00Z');
  for (let i = 0; i < 120; i += 1) {
    const dt = new Date(baseMs + i * 60_000);
    const yyyy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    const hh = String(dt.getUTCHours()).padStart(2, '0');
    const min = String(dt.getUTCMinutes()).padStart(2, '0');
    const px = (1955.0 + i * 0.1).toFixed(2);
    lines.push(`${yyyy}-${mm}-${dd} ${hh}:${min}:00,${px},${(Number(px) + 0.5).toFixed(2)},${(Number(px) - 0.5).toFixed(2)},${(Number(px) + 0.1).toFixed(2)},10`);
  }
  writeFileSync(csvPath, lines.join('\n') + '\n', 'utf-8');

  const startImport = await fetch(`${baseUrl}/api/v1/data/imports`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      files: [
        {
          file_path: csvPath,
          symbol: 'XAUUSD',
          source_name: 'E2E-Seed',
          priority: 200,
          source_timezone: 'UTC',
          bar_timestamp_convention: 'open',
        },
      ],
    }),
  });
  if (!startImport.ok) {
    throw new Error(`/imports failed ${startImport.status}: ${await startImport.text()}`);
  }
  const { job_id: jobId } = await startImport.json();
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const jobRes = await fetch(`${baseUrl}/api/v1/data/imports/${encodeURIComponent(jobId)}`, { headers });
    const job = await jobRes.json();
    if (job?.status === 'completed') return;
    if (job?.status === 'failed') throw new Error(`Import failed: ${job.error}`);
    await sleep(150);
  }
  throw new Error('Timed out importing synthetic XAUUSD CSV for Replay E2E');
}

async function runReplayE2ETest(tmpBase, baselinePids) {
  console.log('[integration] 5/6 Phase 3 End-to-End Replay Flow (XAUUSD)...');
  const pythonBin = join(rootDir, 'backend', '.venv', 'Scripts', 'python.exe');
  const port = await getFreeLoopbackPort();
  const token = randomBytes(16).toString('hex');
  const hasRealXauusd = false;
  const dataDir = join(tmpBase, 'replay-e2e-data');
  const logsDir = join(tmpBase, 'replay-e2e-logs');
  mkdirSync(logsDir, { recursive: true });
  const baseUrl = `http://127.0.0.1:${port}`;
  const headers = { 'X-Kandela-Token': token };

  const proc = spawn(pythonBin, ['-m', 'app.run_sidecar'], {
    cwd: join(rootDir, 'backend'),
    stdio: 'ignore',
    shell: false,
    env: {
      ...process.env,
      KANDELA_HOST: '127.0.0.1',
      KANDELA_PORT: String(port),
      KANDELA_AUTH_TOKEN: token,
      KANDELA_DATA_DIR: dataDir,
      KANDELA_LOG_DIR: logsDir,
      KANDELA_DEV_MODE: '0',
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
    const leftovers = listKandelaPythonPids(logsDir, baselinePids);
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

async function runPhase5SessionE2ETest(tmpBase, baselinePids) {
  console.log('[integration] 6/6 Phase 5 End-to-End Session Lifecycle & Persistence...');
  const pythonBin = join(rootDir, 'backend', '.venv', 'Scripts', 'python.exe');
  const dataDir = join(tmpBase, 'phase5-session-data');
  const logsDir = join(tmpBase, 'phase5-session-logs');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });

  const spawnSidecar = async () => {
    const port = await getFreeLoopbackPort();
    const token = randomBytes(16).toString('hex');
    const baseUrl = `http://127.0.0.1:${port}`;
    const headers = { 'X-Kandela-Token': token };
    const proc = spawn(pythonBin, ['-m', 'app.run_sidecar'], {
      cwd: join(rootDir, 'backend'),
      stdio: 'ignore',
      shell: false,
      env: {
        ...process.env,
        KANDELA_HOST: '127.0.0.1',
        KANDELA_PORT: String(port),
        KANDELA_AUTH_TOKEN: token,
        KANDELA_DATA_DIR: dataDir,
        KANDELA_LOG_DIR: logsDir,
        KANDELA_DEV_MODE: '0',
        PYTHONPATH: join(rootDir, 'backend'),
        PYTHONUNBUFFERED: '1',
      },
    });
    await waitForHttpReady(baseUrl, headers);
    return { proc, baseUrl, headers };
  };

  let s1 = await spawnSidecar();
  let sessionId = '';
  let expectedCursor = '';
  const stepLatenciesMs = [];

  try {
    await seedTempReplayXauusd(s1.baseUrl, s1.headers, tmpBase);

    const createRes = await fetch(`${s1.baseUrl}/api/v1/sessions`, {
      method: 'POST',
      headers: { ...s1.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'E2E London Gold',
        strategy_name: 'ORB E2E',
        symbol: 'XAUUSD',
        date_range_start_utc: '2023-06-15T11:30:00Z',
        date_range_end_utc: '2023-06-15T13:20:00Z',
        replay_start_utc: '2023-06-15T12:00:00Z',
        timeframe: '1m',
        starting_balance: '10000.00',
        currency: 'USD',
        leverage: 100,
        mode: 'hedging',
      }),
    });
    if (!createRes.ok) {
      throw new Error(`Create session failed: ${createRes.status} ${await createRes.text()}`);
    }
    const created = await createRes.json();
    sessionId = created.session.id;

    const openRes = await fetch(`${s1.baseUrl}/api/v1/sessions/${sessionId}/open`, {
      method: 'POST',
      headers: s1.headers,
    });
    if (!openRes.ok) throw new Error(`Open session failed: ${openRes.status}`);
    const opened = await openRes.json();
    const replayId = opened.replay_state.state.replay_id;

    // Place a trade inside session so positions/fills persist across restart
    const orderRes = await fetch(`${s1.baseUrl}/api/v1/trading/orders`, {
      method: 'POST',
      headers: { ...s1.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replay_id: replayId,
        symbol: 'XAUUSD',
        side: 'buy',
        order_type: 'market',
        volume: '0.10',
      }),
    });
    if (!orderRes.ok) {
      throw new Error(`Order placement failed: ${orderRes.status} ${await orderRes.text()}`);
    }

    // Advance 5 steps measuring step responsiveness with active trading session
    for (let i = 0; i < 5; i += 1) {
      const t0 = performance.now();
      const sRes = await fetch(`${s1.baseUrl}/api/v1/replay/step`, {
        method: 'POST',
        headers: { ...s1.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ replay_id: replayId, direction: 'forward', steps: 1 }),
      });
      if (!sRes.ok) throw new Error(`Session step failed: ${sRes.status}`);
      const sBody = await sRes.json();
      expectedCursor = sBody.state.cursor_utc;
      stepLatenciesMs.push(performance.now() - t0);
    }

    // Request graceful shutdown without explicit /save -> verifies shutdown flushes active session
    await fetch(`${s1.baseUrl}/api/v1/system/shutdown`, { method: 'POST', headers: s1.headers });
    await waitForPidGone(s1.proc.pid);
  } finally {
    if (s1?.proc?.pid && isPidAlive(s1.proc.pid)) {
      forceKillPid(s1.proc.pid);
      await waitForPidGone(s1.proc.pid);
    }
  }

  // Relaunch brand-new sidecar against same dataDir and verify resume + end + read-only
  const s2 = await spawnSidecar();
  try {
    const reopenRes = await fetch(`${s2.baseUrl}/api/v1/sessions/${sessionId}/open`, {
      method: 'POST',
      headers: s2.headers,
    });
    if (!reopenRes.ok) throw new Error(`Reopen after restart failed: ${reopenRes.status}`);
    const reopened = await reopenRes.json();
    if (reopened.replay_state.state.cursor_utc !== expectedCursor) {
      throw new Error(
        `Resume cursor mismatch: expected ${expectedCursor}, got ${reopened.replay_state.state.cursor_utc}`,
      );
    }
    if ((reopened.trading_state.open_positions ?? []).length !== 1) {
      throw new Error(
        `Expected 1 open position preserved across restart, got ${(reopened.trading_state.open_positions ?? []).length}`,
      );
    }

    const endRes = await fetch(`${s2.baseUrl}/api/v1/sessions/${sessionId}/end`, {
      method: 'POST',
      headers: { ...s2.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ close_open_positions: true, cancel_pending_orders: true }),
    });
    if (!endRes.ok) throw new Error(`End session failed: ${endRes.status}`);
    const ended = await endRes.json();
    if (ended.session.status !== 'ended') {
      throw new Error(`Expected ended status, got ${ended.session.status}`);
    }

    // Close active & reopen ended session -> verify read-only freeze vs scrub allowed
    const closeRes = await fetch(`${s2.baseUrl}/api/v1/sessions/close-active`, {
      method: 'POST',
      headers: s2.headers,
    });
    if (!closeRes.ok) throw new Error(`/close-active failed: ${closeRes.status}`);
    const roRes = await fetch(`${s2.baseUrl}/api/v1/sessions/${sessionId}/open`, {
      method: 'POST',
      headers: s2.headers,
    });
    const roBody = await roRes.json();
    if (roBody.read_only !== true) {
      throw new Error('Ended session did not open in read_only=true mode');
    }

    const playBlocked = await fetch(`${s2.baseUrl}/api/v1/replay/play`, {
      method: 'POST',
      headers: { ...s2.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replay_id: roBody.replay_state.state.replay_id }),
    });
    if (playBlocked.status !== 409) {
      throw new Error(`Expected 409 on read-only play, got ${playBlocked.status}`);
    }

    const scrubOk = await fetch(`${s2.baseUrl}/api/v1/replay/seek`, {
      method: 'POST',
      headers: { ...s2.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replay_id: roBody.replay_state.state.replay_id,
        target_utc: '2023-06-15T12:02:00Z',
      }),
    });
    if (!scrubOk.ok) {
      throw new Error(`Expected read-only scrub /seek to succeed, got ${scrubOk.status}`);
    }

    await fetch(`${s2.baseUrl}/api/v1/system/shutdown`, { method: 'POST', headers: s2.headers });
    await waitForPidGone(s2.proc.pid);
    const leftovers = listKandelaPythonPids(logsDir, baselinePids);
    if (leftovers.length > 0) {
      throw new Error(`Orphan python processes after Phase 5 E2E: ${leftovers.join(', ')}`);
    }
    const maxStepMs = Math.max(...stepLatenciesMs).toFixed(1);
    console.log(
      `[integration]   PASS (Session create -> trade -> step -> shutdown flush -> relaunch resume -> read-only, max step=${maxStepMs}ms, 0 orphan python)`,
    );
  } finally {
    if (s2?.proc?.pid && isPidAlive(s2.proc.pid)) {
      forceKillPid(s2.proc.pid);
      await waitForPidGone(s2.proc.pid);
    }
  }
}

async function main() {
  const tmpBase = mkdtempSync(join(tmpdir(), 'kandeladesk-integ-'));
  const baselinePids = new Set(listKandelaPythonPids('__none__'));
  try {
    await runGracefulQuitTest(tmpBase, baselinePids);
    await runForcedKillTest(tmpBase, baselinePids);
    await runBackendRecoveryTest(tmpBase);
    await runPackagedAppTest(tmpBase);
    await runReplayE2ETest(tmpBase, baselinePids);
    await runPhase5SessionE2ETest(tmpBase, baselinePids);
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
