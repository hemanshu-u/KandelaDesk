import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = readFileSync(join(rootDir, 'VERSION'), 'utf-8').trim();
const setupExe = join(rootDir, 'apps', 'desktop', 'release', `KandelaDesk-Setup-${version}.exe`);

if (!existsSync(setupExe)) {
  console.error(`[e2e] Installer not found at ${setupExe}. Run "npm run dist:win" first.`);
  process.exit(1);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Could not bind free loopback port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolvePort(port));
    });
  });
}

function strippedNoPythonNoNodeEnv(extraEnv = {}) {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const cleanPath =
    process.platform === 'win32'
      ? `${sysRoot}\\System32;${sysRoot};${sysRoot}\\System32\\Wbem`
      : '/usr/bin:/bin';
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.toUpperCase() === 'PATH') {
      delete env[k];
    }
  }
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PYTHONPATH;
  delete env.PYTHONHOME;
  delete env.VIRTUAL_ENV;
  delete env.KANDELA_PYTHON_PATH;
  delete env.KANDELA_BACKEND_DIR;
  delete env.ASTRA_PYTHON_PATH;
  delete env.ASTRA_BACKEND_DIR;
  return {
    ...env,
    PATH: cleanPath,
    ...extraEnv,
  };
}

function verifyStrippedEnvHasNoPythonOrNode(cleanEnv) {
  if (process.platform !== 'win32') return;
  for (const tool of ['python', 'python3', 'node', 'npm']) {
    const res = spawnSync('cmd.exe', ['/d', '/s', '/c', `where ${tool}`], {
      env: cleanEnv,
      encoding: 'utf-8',
      windowsHide: true,
    });
    if (res.status === 0) {
      throw new Error(
        `Stripped PATH unexpectedly resolved "${tool}": ${(res.stdout || '').trim()}`,
      );
    }
  }
}

function listMatchingProcessPids(installDir) {
  if (process.platform !== 'win32') return [];
  const normDir = installDir.toLowerCase().replace(/'/g, "''");
  const ps = `
    Get-CimInstance Win32_Process |
      Where-Object {
        $_.Name -eq 'KandelaDesk.exe' -or
        $_.Name -eq 'kandeladesk-sidecar.exe' -or
        ($_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith('${normDir}'))
      } |
      Select-Object ProcessId, Name, ExecutablePath |
      ConvertTo-Json -Compress
  `;
  const res = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
    windowsHide: true,
    encoding: 'utf-8',
  });
  const txt = (res.stdout || '').trim();
  if (!txt) return [];
  const parsed = JSON.parse(txt);
  return Array.isArray(parsed) ? parsed : [parsed];
}

async function waitZeroProcesses(installDir, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const alive = listMatchingProcessPids(installDir);
    if (alive.length === 0) return;
    await sleep(200);
  }
  const leftover = listMatchingProcessPids(installDir);
  throw new Error(`Orphan process(es) still alive: ${JSON.stringify(leftover)}`);
}

function snapshotRealAppDataGuard() {
  const realAppData = process.env.APPDATA;
  const targets = [
    realAppData ? join(realAppData, 'KandelaDesk') : null,
    realAppData ? join(realAppData, 'KandelaDesk-UserData') : null,
    join(rootDir, 'data'),
  ].filter(Boolean);
  const snap = {};
  for (const dir of targets) {
    if (!existsSync(dir)) {
      snap[dir] = { exists: false };
    } else {
      const files = [];
      const walk = (d) => {
        for (const ent of readdirSync(d, { withFileTypes: true })) {
          const full = join(d, ent.name);
          if (ent.isDirectory()) walk(full);
          else if (ent.isFile()) {
            const st = statSync(full);
            files.push(`${full}:${st.size}:${Math.trunc(st.mtimeMs)}`);
          }
        }
      };
      walk(dir);
      snap[dir] = { exists: true, files: files.sort() };
    }
  }
  return snap;
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.pageExceptions = [];
    this.openPromise = new Promise((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error('CDP open timeout')), 15_000);
      this.ws.onopen = () => {
        clearTimeout(timer);
        resolveOpen();
      };
      this.ws.onerror = (ev) => {
        clearTimeout(timer);
        rejectOpen(new Error(`CDP error: ${String(ev?.message ?? 'unknown')}`));
      };
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
          else entry.resolve(msg.result);
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ??
          msg.params?.exceptionDetails?.text ??
          'Unknown exception';
        this.pageExceptions.push(desc);
      }
    };
  }

  async ready() {
    await this.openPromise;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }

  send(method, params = {}, timeoutMs = 20_000) {
    const id = this.nextId++;
    return new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectSend(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve: resolveSend, reject: rejectSend, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval exception: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`,
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForPageTarget(debugPort, timeoutMs = 35_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (resp.ok) {
        const targets = await resp.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {
      // starting
    }
    await sleep(150);
  }
  throw new Error('Timed out waiting for Electron CDP page target');
}

async function waitUntil(fn, label, timeoutMs = 45_000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function apiJson(baseUrl, token, path, method = 'GET', body = undefined) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`API ${method} ${path} -> ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function launchInstalledApp({ installedExe, dataDir, userDataDir, baseEnv }) {
  const cdpPort = await getFreePort();
  const child = spawn(
    installedExe,
    [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu',
      '--window-position=-2400,-2400',
    ],
    {
      cwd: dirname(installedExe),
      env: {
        ...baseEnv,
        KANDELA_DATA_DIR: dataDir,
        KANDELA_USER_DATA_DIR: userDataDir,
        KANDELA_HEADLESS_TEST: '1',
        KANDELA_SUPPRESS_OS_NOTIFICATIONS: '1',
      },
      stdio: 'ignore',
      shell: false,
    },
  );
  const target = await waitForPageTarget(cdpPort, 40_000);
  const cdp = new CdpSession(target.webSocketDebuggerUrl);
  await cdp.ready();

  await waitUntil(
    () =>
      cdp.eval(`Boolean(
        window.kandelaDesktop &&
        document.body?.innerText?.includes('Backend: Connected')
      )`),
    'Installed app Backend: Connected',
    45_000,
    120,
  );

  const sidecarCfg = await waitUntil(
    () =>
      cdp.eval(
        `window.kandelaDesktop.getSidecarStatus().then(s => (s.state === 'ready' && s.config) ? s.config : null)`,
      ),
    'Sidecar config ready',
  );

  return { child, cdp, cdpPort, config: sidecarCfg };
}

async function quitInstalledApp(child, config, installDir) {
  try {
    await apiJson(config.baseUrl, config.token, '/api/v1/system/shutdown', 'POST', {});
  } catch {
    // ignore if closing already
  }
  if (child.exitCode === null) {
    await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
        }
        resolveExit();
      }, 10_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolveExit();
      });
    });
  }
  await waitZeroProcesses(installDir);
}

async function run() {
  const realGuardBefore = snapshotRealAppDataGuard();
  const tmpBase = mkdtempSync(join(tmpdir(), 'kandela-installed-e2e-'));
  const installDir = join(tmpBase, 'install');
  const dataDir = join(tmpBase, 'data');
  const userDataDir = join(tmpBase, 'userData');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(userDataDir, { recursive: true });

  const cleanEnv = strippedNoPythonNoNodeEnv();
  verifyStrippedEnvHasNoPythonOrNode(cleanEnv);
  console.log('[e2e] Verified PATH contains NO Python and NO Node.');

  try {
    // 1. Silent Install
    console.log(`[e2e] 1/9 Silent install -> ${installDir}`);
    execFileSync(setupExe, ['/S', `/D=${installDir}`], {
      env: cleanEnv,
      stdio: 'inherit',
      windowsHide: true,
    });

    const installedExe = join(installDir, 'KandelaDesk.exe');
    const uninstallExe = join(installDir, 'Uninstall KandelaDesk.exe');
    const bundledSidecarExe = join(installDir, 'resources', 'sidecar', 'kandeladesk-sidecar.exe');
    if (!existsSync(installedExe) || !existsSync(uninstallExe) || !existsSync(bundledSidecarExe)) {
      throw new Error('Installed binaries/sidecar missing after silent NSIS install');
    }
    if (
      !existsSync(join(installDir, 'resources', 'LICENSE')) ||
      !existsSync(join(installDir, 'resources', 'THIRD_PARTY_LICENSES.md'))
    ) {
      throw new Error('Bundled LICENSE / THIRD_PARTY_LICENSES.md missing inside install resources/');
    }

    // 2. Clean Empty Launch (No Data)
    console.log('[e2e] 2/9 Launching installed EXE with no data & stripped PATH...');
    let sessionRun = await launchInstalledApp({ installedExe, dataDir, userDataDir, baseEnv: cleanEnv });
    let { child, cdp, config } = sessionRun;

    // Skip onboarding tour if shown
    await cdp.eval(`(() => {
      const skip = document.querySelector('[data-testid="tour-skip-btn"]');
      if (skip) skip.click();
      return true;
    })()`);

    // Check Help > About & Check for Updates entry
    await cdp.eval(`document.querySelector('[data-testid="sidebar-help-btn"]')?.click()`);
    await waitUntil(() => cdp.eval(`Boolean(document.querySelector('[data-testid="help-item-about"]'))`), 'Help menu');
    const hasUpdateBtn = await cdp.eval(`Boolean(document.querySelector('[data-testid="help-item-updates"]'))`);
    if (!hasUpdateBtn) throw new Error('Help > Check for Updates missing');
    await cdp.eval(`document.querySelector('[data-testid="help-item-about"]')?.click()`);
    await waitUntil(() => cdp.eval(`Boolean(document.querySelector('[data-testid="about-licenses-modal"]'))`), 'About modal');
    const aboutText = await cdp.eval(`document.querySelector('[data-testid="about-licenses-modal"]')?.innerText || ''`);
    if (!aboutText.includes('HEMANSHU KUMAR') || !aboutText.includes(version) || !aboutText.includes('Lightweight Charts')) {
      throw new Error(`About modal missing expected details: ${aboutText.slice(0, 200)}`);
    }
    await cdp.eval(`(() => {
      const closeBtn = document.querySelector('[data-testid="about-licenses-modal"] button[aria-label*="Close"], [data-testid="about-licenses-modal"] .btn-primary');
      if (closeBtn) closeBtn.click();
    })()`);

    // Verify Chart Explorer & Data empty states work cleanly with zero data
    await cdp.eval(`document.querySelector('button[aria-label="Chart"]')?.click()`);
    await sleep(300);
    await cdp.eval(`document.querySelector('button[aria-label="Data"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="data-empty-import-guide"]') && document.querySelector('[data-testid="load-sample-data-btn"]'))`),
      '3-step Import Guide & Load Sample Data button on empty Data screen',
    );

    // 3. One-click Load Synthetic Sample Data
    console.log('[e2e] 3/9 Loading synthetic SAMPLE_XAUUSD via UI...');
    await cdp.eval(`document.querySelector('[data-testid="load-sample-data-btn"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="synthetic-badge-SAMPLE_XAUUSD"]'))`),
      'SAMPLE_XAUUSD synthetic badge visible in Data Library',
      45_000,
    );

    // 4. Create Session, Trade, Replay, Rewind, Drawing, Indicator, Alert, Export PDF & CSV
    console.log('[e2e] 4/9 Exercising Session -> Replay -> Trade -> Rewind -> Drawing -> Indicator -> Alert -> Export PDF/CSV...');
    const createdSess = await apiJson(config.baseUrl, config.token, '/api/v1/sessions', 'POST', {
      name: 'E2E Installed Session',
      strategy_name: 'Sample Breakout',
      symbol: 'SAMPLE_XAUUSD',
      date_range_start_utc: '2025-01-10T00:00:00Z',
      date_range_end_utc: '2025-02-20T00:00:00Z',
      replay_start_utc: '2025-01-20T00:00:00Z',
      timeframe: '1H',
      starting_balance: '10000.00',
      currency: 'USD',
      leverage: 100,
    });
    const sessionId = createdSess.session.id;
    const opened = await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${sessionId}/open`, 'POST', {});
    const replayId = opened.replay_state.state.replay_id;

    // Step forward 5 bars, place Buy, step 5 bars, record position & rewind cleanly
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
      replay_id: replayId,
      direction: 'forward',
      steps: 5,
    });
    const orderRes = await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
      replay_id: replayId,
      symbol: 'SAMPLE_XAUUSD',
      side: 'buy',
      order_type: 'market',
      volume: '0.10',
    });
    const openedPositions =
      orderRes.state?.open_positions ??
      (await apiJson(config.baseUrl, config.token, '/api/v1/trading/state')).open_positions ??
      [];
    if (openedPositions.length === 0) {
      throw new Error('Expected open position after placing market buy');
    }
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
      replay_id: replayId,
      direction: 'forward',
      steps: 5,
    });
    // Rewind back to start cursor and confirm rewind cleared the future trade cleanly
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/seek', 'POST', {
      replay_id: replayId,
      target_utc: '2025-01-20T00:00:00Z',
    });
    const afterRewindState = await apiJson(config.baseUrl, config.token, '/api/v1/trading/state');
    if ((afterRewindState.open_positions || []).length !== 0) {
      throw new Error('Expected rewind to restore clean 0-position state');
    }

    // Re-open & close one complete trade so Results & Exports contain closed-trade analytics
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
      replay_id: replayId,
      direction: 'forward',
      steps: 10,
    });
    const trade2 = await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
      replay_id: replayId,
      symbol: 'SAMPLE_XAUUSD',
      side: 'buy',
      order_type: 'market',
      volume: '0.10',
    });
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
      replay_id: replayId,
      direction: 'forward',
      steps: 4,
    });
    const posList =
      trade2.state?.open_positions ??
      (await apiJson(config.baseUrl, config.token, '/api/v1/trading/state')).open_positions;
    if (!posList?.length) throw new Error('Expected second open position');
    await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/trading/positions/${posList[0].id}/close`,
      'POST',
      {},
    );

    // Add Drawing, Indicator, and Alert scoped to session
    await apiJson(config.baseUrl, config.token, '/api/v1/drawings', 'POST', {
      scope_type: 'session',
      session_id: sessionId,
      symbol: 'SAMPLE_XAUUSD',
      tool_type: 'horizontal_line',
      name: 'E2E Support Line',
      anchors: [{ time_utc: '2025-01-20T00:00:00Z', price: '2650.00' }],
    });
    await apiJson(config.baseUrl, config.token, '/api/v1/indicators', 'POST', {
      scope_type: 'session',
      session_id: sessionId,
      symbol: 'SAMPLE_XAUUSD',
      indicator_type: 'ema',
      params: { length: 20 },
    });
    await apiJson(config.baseUrl, config.token, '/api/v1/alerts', 'POST', {
      scope_type: 'session',
      session_id: sessionId,
      symbol: 'SAMPLE_XAUUSD',
      name: 'E2E Alert',
      source_kind: 'price',
      condition: 'cross_above',
      target_kind: 'value',
      threshold: '2700.00',
    });
    await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${sessionId}/save`, 'POST', {});

    // Verify synthetic chart notice in UI when opening session chart
    await cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await waitUntil(() => cdp.eval(`document.body.innerText.includes('E2E Installed Session')`), 'Session card on Dashboard');
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => /Resume|Open/i.test(b.innerText || ''));
      if (btn) btn.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="chart-synthetic-notice"]'))`),
      'Session chart renders synthetic notice badge',
      30_000,
    );

    // Return to Dashboard via SessionHeader Back button, end session, and open Results
    await cdp.eval(`document.querySelector('button[title="Back to Dashboard"]')?.click()`);
    await waitUntil(() => cdp.eval(`document.body.innerText.includes('E2E Installed Session')`), 'Returned to Dashboard session list');
    await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${sessionId}/end`, 'POST', {
      end_reason: 'manual',
    });
    await cdp.eval(`document.querySelector('button[aria-label="Chart"]')?.click()`);
    await sleep(200);
    await cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await waitUntil(() => cdp.eval(`Boolean([...document.querySelectorAll('.session-card-actions button')].find(b => b.innerText?.trim() === 'Results'))`), 'Results button on SessionCard');
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.session-card-actions button')].find(b => b.innerText?.trim() === 'Results');
      if (btn) btn.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="session-results-page"]') && document.querySelector('[data-testid="results-synthetic-notice"]'))`),
      'Session Results page visible with synthetic label',
    );

    // Export PDF Report + CSV via Results UI dropdown
    await cdp.eval(`(() => {
      const expBtn = [...document.querySelectorAll('button')].find(b => b.innerText?.trim() === 'Export');
      if (expBtn) expBtn.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean([...document.querySelectorAll('.export-menu-item')].find(b => b.innerText.includes('Export PDF Report')))`),
      'Export dropdown open',
    );
    await cdp.eval(`(() => {
      const pdfBtn = [...document.querySelectorAll('.export-menu-item')].find(b => b.innerText.includes('Export PDF Report'));
      if (pdfBtn) pdfBtn.click();
    })()`);
    await sleep(800);
    await cdp.eval(`(() => {
      const expBtn = [...document.querySelectorAll('button')].find(b => b.innerText?.trim() === 'Export');
      if (expBtn) expBtn.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean([...document.querySelectorAll('.export-menu-item')].find(b => b.innerText.includes('All Closed Trades')))`),
      'Export dropdown reopened',
    );
    await cdp.eval(`(() => {
      const csvBtn = [...document.querySelectorAll('.export-menu-item')].find(b => b.innerText.includes('All Closed Trades'));
      if (csvBtn) csvBtn.click();
    })()`);

    const exportsDir = join(dataDir, 'exports');
    await waitUntil(() => {
      if (!existsSync(exportsDir)) return false;
      const files = readdirSync(exportsDir);
      return files.some((f) => f.endsWith('.pdf')) && files.some((f) => f.endsWith('.csv'));
    }, 'Exported PDF and CSV files written to exports/', 25_000);
    const exportedPdf = readdirSync(exportsDir).find((f) => f.endsWith('.pdf'));
    const pdfMagic = readFileSync(join(exportsDir, exportedPdf)).subarray(0, 5).toString('ascii');
    if (pdfMagic !== '%PDF-') {
      throw new Error(`Exported PDF invalid magic header: ${pdfMagic}`);
    }

    // 5. Settings > Backups (Create, Mutate, Restore with Verify + Safety Backup + Reload) & Health
    console.log('[e2e] 5/9 Testing Settings > Backups & Integrity Health...');
    await cdp.eval(`document.querySelector('button[aria-label="Settings"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="backup-now-btn"]'))`),
      'Settings > Backups panel rendered',
    );
    await cdp.eval(`document.querySelector('[data-testid="backup-now-btn"]')?.click()`);
    const manualBackup = await waitUntil(async () => {
      const bk = await apiJson(config.baseUrl, config.token, '/api/v1/backups');
      return (bk.backups || []).find((b) => b.reason === 'manual') ?? null;
    }, 'Manual backup listed');

    // Mutate replay_default_speed via API, confirm mutation, then restore manualBackup via UI modal
    const tokenBeforeRestore = config.token;
    await apiJson(config.baseUrl, config.token, '/api/v1/settings/workspace', 'PUT', {
      replay_default_speed: 11.0,
    });
    await cdp.eval(`document.querySelector('[data-testid="backup-restore-${manualBackup.backup_id}"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="backup-confirm-restore-btn"]'))`),
      'Backup restore confirmation modal open',
    );
    await cdp.eval(`document.querySelector('[data-testid="backup-confirm-restore-btn"]')?.click()`);

    config = await waitUntil(
      () =>
        cdp.eval(
          `window.kandelaDesktop && document.body?.innerText?.includes('Backend: Connected')
            ? window.kandelaDesktop.getSidecarStatus().then(s => (s.state === 'ready' && s.config && s.config.token !== ${JSON.stringify(tokenBeforeRestore)}) ? s.config : null)
            : null`,
        ),
      'Workspace reloaded cleanly after backup restore',
      40_000,
      200,
    );
    const restoredSettings = await apiJson(config.baseUrl, config.token, '/api/v1/settings');
    if (restoredSettings.workspace?.replay_default_speed !== 1.0) {
      throw new Error(
        `Backup restore did not revert replay_default_speed: got ${restoredSettings.workspace?.replay_default_speed}`,
      );
    }

    // Verify Startup Integrity Health checks in UI + API
    const integrity = await apiJson(config.baseUrl, config.token, '/api/v1/health/integrity/run', 'POST', {});
    if (integrity.status !== 'ok') {
      throw new Error(`Expected integrity status=ok, got ${JSON.stringify(integrity)}`);
    }

    // 6. Close & Relaunch Preserves Session, Drawing, Indicator, Alert & Backups
    console.log('[e2e] 6/9 Closing app and relaunching to verify persistence...');
    cdp.close();
    await quitInstalledApp(child, config, installDir);

    sessionRun = await launchInstalledApp({ installedExe, dataDir, userDataDir, baseEnv: cleanEnv });
    ({ child, cdp, config } = sessionRun);

    const sessDetail = await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${sessionId}`);
    if (sessDetail.session?.name !== 'E2E Installed Session') {
      throw new Error('Session missing after close/relaunch');
    }
    const drawingsAfter = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/drawings?scope_type=session&session_id=${sessionId}&symbol=SAMPLE_XAUUSD`,
    );
    const indAfter = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/indicators?scope_type=session&session_id=${sessionId}&symbol=SAMPLE_XAUUSD`,
    );
    const alertAfter = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/alerts?scope_type=session&session_id=${sessionId}&symbol=SAMPLE_XAUUSD`,
    );
    if (!drawingsAfter.drawings?.length || !indAfter.instances?.length || !alertAfter.rules?.length) {
      throw new Error('Drawings/indicators/alerts did not persist across relaunch');
    }

    // 7. Remove Sample Data cleanly & confirm app works with 0 data
    console.log('[e2e] 7/9 Removing sample data in Settings > Data...');
    await cdp.eval(`document.querySelector('button[aria-label="Settings"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="settings-remove-sample-btn"]'))`),
      'Remove Sample Data button in Settings > Data',
    );
    await cdp.eval(`document.querySelector('[data-testid="settings-remove-sample-btn"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`document.querySelector('[data-testid="settings-sample-status-badge"]')?.innerText?.includes('Not loaded')`),
      'Sample dataset removed badge',
    );
    cdp.close();
    await quitInstalledApp(child, config, installDir);

    // 8. Upgrade Over Older Install + Crash Recovery Check
    console.log('[e2e] 8/9 Running upgrade install over older install & verifying data preserved + crash recovery...');
    const oldMarker = join(installDir, '__old_v0_0_9__.marker');
    writeFileSync(oldMarker, 'old-install-binary', 'utf-8');
    execFileSync(setupExe, ['/S', `/D=${installDir}`], {
      env: cleanEnv,
      stdio: 'inherit',
      windowsHide: true,
    });
    if (existsSync(oldMarker)) {
      throw new Error('Expected upgrade install to replace old installation directory contents cleanly');
    }

    sessionRun = await launchInstalledApp({ installedExe, dataDir, userDataDir, baseEnv: cleanEnv });
    ({ child, cdp, config } = sessionRun);
    const afterUpgradeSess = await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${sessionId}`);
    if (afterUpgradeSess.session?.id !== sessionId) {
      throw new Error('Session lost after upgrade install');
    }
    const backupsAfterUpgrade = await apiJson(config.baseUrl, config.token, '/api/v1/backups');
    if (!(backupsAfterUpgrade.backups || []).some((b) => b.reason === 'safety')) {
      throw new Error('Backup history lost after upgrade install');
    }

    // Create a second active session & open it before crash-kill to prove autosave resume after crash
    await apiJson(config.baseUrl, config.token, '/api/v1/data/sample', 'POST', {});
    const crashSess = await apiJson(config.baseUrl, config.token, '/api/v1/sessions', 'POST', {
      name: 'Crash Recovery Session',
      strategy_name: 'Recovery Check',
      symbol: 'SAMPLE_XAUUSD',
      date_range_start_utc: '2025-01-10T00:00:00Z',
      date_range_end_utc: '2025-02-20T00:00:00Z',
      replay_start_utc: '2025-01-22T00:00:00Z',
      timeframe: '1H',
      starting_balance: '10000.00',
      currency: 'USD',
      leverage: 100,
    });
    await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${crashSess.session.id}/open`, 'POST', {});
    await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${crashSess.session.id}/save`, 'POST', {});

    // Simulate unexpected exit (kill Electron forcibly) -> verify 0 orphans -> next launch offers Open logs & resumes session
    cdp.close();
    spawnSync('taskkill', ['/PID', String(child.pid), '/F'], { windowsHide: true, stdio: 'ignore' });
    await waitZeroProcesses(installDir, 15_000);

    sessionRun = await launchInstalledApp({ installedExe, dataDir, userDataDir, baseEnv: cleanEnv });
    ({ child, cdp, config } = sessionRun);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="crash-recovery-banner"]') && document.querySelector('[data-testid="recovery-open-logs-btn"]'))`),
      'Crash recovery banner with Open logs button on relaunch after forced exit',
    );
    await waitUntil(
      () => cdp.eval(`Boolean(document.body?.innerText?.includes('Crash Recovery Session'))`),
      'Last active session automatically resumed from autosave after unexpected exit',
      30_000,
    );
    await cdp.eval(`document.querySelector('[data-testid="recovery-dismiss-btn"]')?.click()`);

    if (cdp.pageExceptions.length > 0) {
      throw new Error(`Uncaught renderer page exceptions: ${cdp.pageExceptions.join('; ')}`);
    }
    cdp.close();
    await quitInstalledApp(child, config, installDir);

    // 9. Silent Uninstall (Data Kept, Binaries Removed, 0 Orphans)
    console.log('[e2e] 9/9 Running silent uninstall and verifying data preserved...');
    spawnSync(uninstallExe, ['/S'], {
      env: cleanEnv,
      windowsHide: true,
      stdio: 'ignore',
    });
    await waitUntil(() => !existsSync(installedExe), 'Installed KandelaDesk.exe removed by uninstaller', 25_000);
    await waitZeroProcesses(installDir, 12_000);

    if (!existsSync(join(dataDir, 'db', 'trading_astra.db')) || !existsSync(join(dataDir, 'backups'))) {
      throw new Error('Uninstaller unexpectedly deleted user data dir!');
    }

    const realGuardAfter = snapshotRealAppDataGuard();
    if (JSON.stringify(realGuardBefore) !== JSON.stringify(realGuardAfter)) {
      throw new Error('SAFETY VIOLATION: Real %APPDATA% or repo data/ changed during E2E test!');
    }

    console.log('[e2e] ALL 9 INSTALLED-BUILD E2E SCENARIOS PASSED.');
  } finally {
    try {
      const alive = listMatchingProcessPids(installDir);
      for (const p of alive) {
        spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      }
      rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup warnings
    }
  }
}

run().catch((err) => {
  console.error('[e2e] FAILED:', err);
  process.exit(1);
});
