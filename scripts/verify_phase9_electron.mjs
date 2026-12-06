import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const electronExe = require(resolve(rootDir, 'node_modules', 'electron'));
const desktopMain = resolve(rootDir, 'apps', 'desktop', 'dist', 'main.js');
const uiDocsDir = resolve(rootDir, 'docs', 'ui');
const realCsv2025 = resolve(
  rootDir,
  'data',
  'HISTDATA_COM_ASCII_XAUUSD_M12025',
  'DAT_ASCII_XAUUSD_M1_2025.csv',
);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Could not bind free port'));
        return;
      }
      const port = addr.port;
      srv.close(() => resolvePort(port));
    });
    srv.on('error', reject);
  });
}

function cleanElectronEnv(extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function killProcessTreeWin(pid) {
  if (!pid || process.platform !== 'win32') return;
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
    windowsHide: true,
    stdio: 'ignore',
  });
}

function countPythonProcessesWithCmdline(needle) {
  if (process.platform !== 'win32') return 0;
  const out = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `@(Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='python3.exe'" | Where-Object { $_.CommandLine -like '*${needle.replace(/'/g, "''")}*' }).Count`,
    ],
    { encoding: 'utf-8', windowsHide: true },
  );
  const parsed = Number.parseInt((out.stdout || '').trim(), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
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
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result);
          }
        }
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(text);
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
      width: 1280,
      height: 800,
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

  async screenshot(filePath) {
    await this.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const res = await this.send('Page.captureScreenshot', { format: 'png' }, 20_000);
    writeFileSync(filePath, Buffer.from(res.data, 'base64'));
  }

  async mouseMove(x, y, buttons = 0) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: buttons ? 'left' : 'none',
      buttons,
    });
  }

  async mouseDown(x, y, button = 'left') {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button,
      buttons: button === 'right' ? 2 : 1,
      clickCount: 1,
    });
  }

  async mouseUp(x, y, button = 'left') {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button,
      buttons: 0,
      clickCount: 1,
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForPageTarget(debugPort, timeoutMs = 30_000) {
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
    await sleep(250);
  }
  throw new Error('Timed out waiting for Electron CDP page target');
}

async function waitUntil(fn, label, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await sleep(160);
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
    const err = new Error(`API ${method} ${path} -> ${res.status}: ${text}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : {};
}

async function setChartTheme(cdp, theme) {
  await cdp.eval(`document.querySelector('button[aria-label="Chart settings"]')?.click()`);
  await sleep(120);
  await cdp.eval(`(() => {
    const label = ${JSON.stringify(theme === 'light' ? 'Switch to Light theme' : 'Switch to Dark theme')};
    document.querySelector(\`button[aria-label="\${label}"]\`)?.click();
  })()`);
  await sleep(120);
  await cdp.eval(`document.querySelector('button[aria-label="Close chart settings"]')?.click()`);
  await sleep(220);
}

async function setReactInput(cdp, selector, value) {
  await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing input: ' + ${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function setReactSelect(cdp, selector, value) {
  await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing select: ' + ${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function launchElectronInstance(dataDir, userDataDir) {
  const cdpPort = await getFreePort();
  const child = spawn(
    electronExe,
    [
      desktopMain,
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--window-position=-2400,-2400',
    ],
    {
      cwd: rootDir,
      env: cleanElectronEnv({
        KANDELA_DATA_DIR: dataDir,
        KANDELA_SUPPRESS_OS_NOTIFICATIONS: '1',
      }),
      stdio: 'ignore',
    },
  );
  const pageTarget = await waitForPageTarget(cdpPort, 30_000);
  const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await cdp.ready();
  await waitUntil(
    () => cdp.eval(`Boolean(document.body?.innerText?.includes('Backend: Connected'))`),
    'Electron backend connected',
    35_000,
  );
  const config = await cdp.eval(
    `window.kandelaDesktop ? window.kandelaDesktop.getSidecarStatus().then(s => s.config) : null`,
  );
  return { child, cdp, config };
}

async function seedRealXauusdAndSession(baseUrl, token, tmpBase) {
  if (!existsSync(realCsv2025)) {
    throw new Error(`Real CSV missing at ${realCsv2025}`);
  }
  const juneCsvPath = join(tmpBase, 'xauusd_real_june_2025.csv');
  const rawLines = readFileSync(realCsv2025, 'utf-8').split(/\r?\n/);
  const juneLines = rawLines.filter((line) => line.startsWith('202506'));
  if (juneLines.length < 1000) {
    throw new Error(`Expected >= 1000 real June 2025 rows, got ${juneLines.length}`);
  }
  writeFileSync(juneCsvPath, `${juneLines.join('\n')}\n`, 'utf-8');

  await apiJson(baseUrl, token, '/api/v1/instruments/presets', 'POST', { symbol: 'XAUUSD' });
  const startImport = await apiJson(baseUrl, token, '/api/v1/data/imports', 'POST', {
    files: [
      {
        file_path: juneCsvPath,
        symbol: 'XAUUSD',
        source_name: 'HistData2025_June_ReadOnly',
        priority: 200,
        source_timezone: 'EST5EDT_EU',
        delimiter: ';',
        has_header: false,
        timestamp_format: 'histdata_compact',
        bar_timestamp_convention: 'open',
      },
    ],
  });
  await waitUntil(async () => {
    const st = await apiJson(
      baseUrl,
      token,
      `/api/v1/data/imports/${encodeURIComponent(startImport.job_id)}`,
    );
    if (st.status === 'failed') throw new Error(`Import failed: ${st.error}`);
    return st.status === 'completed';
  }, 'real 2025 XAUUSD import', 90_000);

  const res = await apiJson(baseUrl, token, '/api/v1/sessions', 'POST', {
    name: 'Phase 9 Alerts XAUUSD 2025',
    strategy_name: 'Alerts Breakout & RSI',
    tags: ['phase-9', 'alerts', 'xauusd'],
    symbol: 'XAUUSD',
    date_range_start_utc: '2025-06-02T00:00:00Z',
    date_range_end_utc: '2025-06-27T20:00:00Z',
    replay_start_utc: '2025-06-09T07:00:00Z',
    timeframe: '1m',
    starting_balance: '10000.00',
    currency: 'USD',
    leverage: 100,
    mode: 'hedging',
  });
  return res.session.id;
}

async function openSessionCardByName(cdp, name) {
  const hasSessionMenu = await cdp.eval(
    `Boolean(document.querySelector('button[aria-label="Session menu"]'))`,
  );
  if (hasSessionMenu) {
    await cdp.eval(`document.querySelector('button[aria-label="Session menu"]')?.click()`);
    await sleep(120);
    await cdp.eval(`(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')];
      items.find(i => i.textContent?.includes('Back to Dashboard'))?.click();
    })()`);
  } else {
    await cdp.eval(`document.querySelector('button[aria-label="System"]')?.click()`);
    await sleep(120);
    await cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
  }
  await waitUntil(
    () =>
      cdp.eval(
        `Boolean([...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes(${JSON.stringify(name)})))`,
      ),
    `Dashboard session card ${name}`,
    15_000,
  );
  await cdp.eval(`(() => {
    const card = [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes(${JSON.stringify(name)}));
    const btn = [...card.querySelectorAll('button')].find(b => b.textContent?.includes('Open'));
    btn?.click();
  })()`);
  await waitUntil(
    () =>
      cdp.eval(`(() => {
        const host = document.querySelector('[data-testid="chart-canvas-host"]');
        return Boolean(
          document.querySelector('button[aria-label="Alerts"]') &&
          document.querySelector('.chart-canvas-host canvas') &&
          host &&
          host.style.opacity === '1' &&
          !document.querySelector('.chart-empty-state') &&
          !document.body.innerText.includes('Loading candles')
        );
      })()`),
    `Session ${name} chart mounted`,
    35_000,
  );
}

async function run() {
  mkdirSync(uiDocsDir, { recursive: true });
  const tmpBase = mkdtempSync(join(tmpdir(), 'kandela-phase9-'));
  const dataDir = join(tmpBase, 'appdata');
  const userDir1 = join(tmpBase, 'electron-user-1');
  const userDir2 = join(tmpBase, 'electron-user-2');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(userDir1, { recursive: true });
  mkdirSync(userDir2, { recursive: true });

  let active = null;

  try {
    active = await launchElectronInstance(dataDir, userDir1);
    const { config } = active;
    const sessionId = await seedRealXauusdAndSession(config.baseUrl, config.token, tmpBase);

    await openSessionCardByName(active.cdp, 'Phase 9 Alerts XAUUSD 2025');
    await sleep(450);

    // 1. Add RSI indicator via UI so we test BOTH Price & RSI indicator alerts
    await active.cdp.eval(`document.querySelector('button[aria-label="Indicators"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label="Indicators"]'))`),
      'Indicators modal open',
      6_000,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Add Relative Strength Index"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`document.querySelectorAll('.indicator-active-row').length >= 2`),
      'RSI added',
      8_000,
    );
    await active.cdp.eval(`document.querySelector('[role="dialog"][aria-label="Indicators"] button[aria-label="Close"]')?.click()`);
    await sleep(250);

    // Inspect current active session replay cursor & upcoming real June 2025 bars around 2025-06-09T07:00:00Z
    const activeSess = await apiJson(config.baseUrl, config.token, '/api/v1/sessions/active');
    const replayId = activeSess.replay_id;
    const curReplay = replayId
      ? await apiJson(
          config.baseUrl,
          config.token,
          `/api/v1/replay/state?replay_id=${encodeURIComponent(replayId)}`,
        )
      : null;
    const replayStartIso = curReplay?.state?.replay_time_utc;
    if (!replayId || !replayStartIso) {
      throw new Error(
        `Expected active session replay state, got activeSess=${JSON.stringify(activeSess)} curReplay=${JSON.stringify(curReplay)}`,
      );
    }
    const fromSec = Math.floor(Date.parse('2025-06-09T06:55:00Z') / 1000);
    const toSec = Math.floor(Date.parse('2025-06-09T07:20:00Z') / 1000);
    const candleData = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/chart/candles?symbol=XAUUSD&timeframe=1m&from=${fromSec}&to=${toSec}&limit=40`,
    );
    const startSec = Math.floor(Date.parse(replayStartIso) / 1000);
    const firstFutureIdx = candleData.time.findIndex((t) => t >= startSec);
    if (firstFutureIdx < 1 || firstFutureIdx + 5 >= candleData.time.length) {
      throw new Error(`Could not find upcoming bars around ${replayStartIso}`);
    }
    const prevClose = Number(candleData.close[firstFutureIdx - 1]);
    // Pick a threshold that definitely crosses within the next 6 real bars
    const futureCloses = candleData.close.slice(firstFutureIdx, firstFutureIdx + 8).map(Number);
    const maxFuture = Math.max(...futureCloses);
    const minFuture = Math.min(...futureCloses);
    const goUp = maxFuture - prevClose >= prevClose - minFuture;
    const realCond = goUp ? 'cross_above' : 'cross_below';
    const rawLevel = goUp
      ? prevClose + (maxFuture - prevClose) * 0.45
      : prevClose - (prevClose - minFuture) * 0.45;
    const breakoutThreshold = rawLevel.toFixed(2);

    // 2. Right-click main chart pane -> "Set Alert @ <price>" -> create Drag Price Alert
    const paneRect = await active.cdp.eval(`(() => {
      const host = document.querySelector('[data-testid="chart-canvas-host"]');
      const tr = host?.querySelector('table tr');
      const r = (tr || host)?.getBoundingClientRect();
      return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
    })()`);
    if (!paneRect) throw new Error('Missing chart pane rect');
    const dragX = Math.round(paneRect.left + paneRect.width * 0.42);
    const dragYStart = Math.round(paneRect.top + Math.min(200, paneRect.height * 0.36));

    await active.cdp.mouseDown(dragX, dragYStart, 'right');
    await active.cdp.mouseUp(dragX, dragYStart, 'right');
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="ctx-order-set_alert"]'))`),
      'Right-click Set Alert menu item visible',
      5_000,
    );
    await active.cdp.eval(`document.querySelector('[data-testid="ctx-order-set_alert"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label="Alerts"]'))`),
      'AlertsModal opened from context menu',
      5_000,
    );
    await setReactInput(active.cdp, 'input[aria-label="Alert name"]', 'Drag Reprice Alert');
    await active.cdp.eval(`(() => {
      const modal = document.querySelector('[role="dialog"][aria-label="Alerts"]');
      const submit = [...modal.querySelectorAll('button[type="submit"]')][0];
      submit?.click();
    })()`);
    await waitUntil(async () => {
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      return list.rules.some((r) => r.name === 'Drag Reprice Alert');
    }, 'Drag Reprice Alert created via context menu', 8_000);
    await active.cdp.eval(`document.querySelector('[role="dialog"][aria-label="Alerts"] button[aria-label="Close"]')?.click()`);
    await sleep(300);

    const beforeDrag = (
      await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      )
    ).rules.find((r) => r.name === 'Drag Reprice Alert');

    // Drag alert line vertically from dragYStart down by 36px -> verify PUT persists new threshold
    await active.cdp.mouseMove(dragX, dragYStart, 0);
    await sleep(60);
    await active.cdp.mouseDown(dragX, dragYStart, 'left');
    await sleep(40);
    await active.cdp.mouseMove(dragX, dragYStart + 18, 1);
    await sleep(40);
    await active.cdp.mouseMove(dragX, dragYStart + 36, 1);
    await sleep(40);
    await active.cdp.mouseUp(dragX, dragYStart + 36, 'left');

    const afterDrag = await waitUntil(async () => {
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      const found = list.rules.find((r) => r.id === beforeDrag.id);
      return found && found.threshold !== beforeDrag.threshold ? found : null;
    }, 'Canvas vertical alert drag updated threshold', 8_000);

    // 2b. Hover chart plot to verify right-axis (+) quick-add button creates alert in 1 click with NO modal
    const quickHoverY = Math.max(Math.round(paneRect.top + 36), dragYStart - 44);
    await active.cdp.mouseMove(dragX, quickHoverY, 0);
    const plusBtnRect = await waitUntil(
      () =>
        active.cdp.eval(`(() => {
          const btn = document.querySelector('[data-testid="chart-quick-alert-plus"]');
          if (!btn) return null;
          const r = btn.getBoundingClientRect();
          return r.width > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height, label: btn.getAttribute('aria-label') } : null;
        })()`),
      'Crosshair right-axis (+) quick-alert button appeared',
      5_000,
    );
    const plusClickX = Math.round(plusBtnRect.left + plusBtnRect.width / 2);
    const plusClickY = Math.round(plusBtnRect.top + plusBtnRect.height / 2);
    await active.cdp.mouseMove(plusClickX, plusClickY, 0);
    await sleep(50);
    await active.cdp.mouseDown(plusClickX, plusClickY, 'left');
    await active.cdp.mouseUp(plusClickX, plusClickY, 'left');

    const quickCreatedRule = await waitUntil(async () => {
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      return list.rules.find((r) => r.id !== beforeDrag.id) ?? null;
    }, 'Instant alert created from (+) click with zero modal', 8_000);
    const modalOpenedOnQuickClick = await active.cdp.eval(
      `Boolean(document.querySelector('[role="dialog"][aria-label="Alerts"]'))`,
    );
    if (modalOpenedOnQuickClick) {
      throw new Error('Quick (+) click unexpectedly opened Alerts modal!');
    }
    await sleep(220);

    // 2c. Click the inline (x) cut button right inside the quick-alert pill -> 1-click delete without modal
    const closeBtnX = Math.round(plusBtnRect.left - 13);
    const closeBtnY = Math.round(quickHoverY);
    await active.cdp.mouseMove(closeBtnX, closeBtnY, 0);
    await sleep(60);
    await active.cdp.mouseDown(closeBtnX, closeBtnY, 'left');
    await active.cdp.mouseUp(closeBtnX, closeBtnY, 'left');
    await waitUntil(async () => {
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      return !list.rules.some((r) => r.id === quickCreatedRule.id);
    }, '1-click canvas pill (x) deleted alert rule', 8_000);
    await sleep(180);

    // 3. Create Breakout Price Alert (via toolbar button) & RSI Indicator Alert
    await active.cdp.eval(`document.querySelector('button[aria-label="Alerts"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label="Alerts"]'))`),
      'AlertsModal open from toolbar',
      5_000,
    );
    await active.cdp.eval(`(() => {
      const tab = [...document.querySelectorAll('[role="dialog"][aria-label="Alerts"] [role="tab"]')].find(t => t.textContent?.includes('Create'));
      tab?.click();
    })()`);
    await sleep(100);
    await setReactSelect(active.cdp, 'select[aria-label="Alert condition"]', realCond);
    await setReactInput(active.cdp, 'input[aria-label="Alert threshold value"]', breakoutThreshold);
    await setReactInput(active.cdp, 'input[aria-label="Alert name"]', 'XAU Breakout Alert');
    await setReactInput(active.cdp, 'input[aria-label="Alert notification message"]', 'Real June 2025 breakout');
    await active.cdp.eval(`document.querySelector('[role="dialog"][aria-label="Alerts"] button[type="submit"]')?.click()`);
    await waitUntil(async () => {
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      return list.rules.some((r) => r.name === 'XAU Breakout Alert');
    }, 'XAU Breakout Alert created', 8_000);

    // Also create RSI indicator alert
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('[role="dialog"][aria-label="Alerts"] button')].find(b => b.textContent?.includes('New Alert'));
      btn?.click();
    })()`);
    await sleep(120);
    await setReactSelect(active.cdp, 'select[aria-label="Alert source type"]', 'indicator');
    await sleep(80);
    await active.cdp.eval(`(() => {
      const sel = document.querySelector('select[aria-label="Source indicator"]');
      if (sel) {
        const opt = [...sel.options].find(o => o.textContent?.includes('RSI'));
        if (opt) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
          setter.call(sel, opt.value);
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    })()`);
    await sleep(80);
    await setReactSelect(active.cdp, 'select[aria-label="Alert condition"]', 'greater_than');
    await setReactInput(active.cdp, 'input[aria-label="Alert threshold value"]', '1');
    await setReactSelect(active.cdp, 'select[aria-label="Trigger frequency"]', 'once_per_bar');
    await setReactInput(active.cdp, 'input[aria-label="Alert name"]', 'RSI Active Alert');
    await active.cdp.eval(`document.querySelector('[role="dialog"][aria-label="Alerts"] button[type="submit"]')?.click()`);
    await waitUntil(async () => {
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      return list.rules.some((r) => r.name === 'RSI Active Alert');
    }, 'RSI Active Alert created', 8_000);
    await active.cdp.eval(`document.querySelector('[role="dialog"][aria-label="Alerts"] button[aria-label="Close"]')?.click()`);
    await sleep(250);

    // 4. Open BottomDock Alerts tab & Step forward until XAU Breakout Alert + RSI Alert trigger
    await active.cdp.eval(`(() => {
      const expand = document.querySelector('button[aria-label="Expand bottom dock"]');
      if (expand) {
        const alertCollapsed = [...document.querySelectorAll('[data-slot="bottom-dock"] .bottom-dock-tab')].find(b => b.textContent?.includes('Alerts'));
        if (alertCollapsed) {
          alertCollapsed.click();
        } else {
          expand.click();
        }
      }
    })()`);
    await waitUntil(
      () =>
        active.cdp.eval(`Boolean([...document.querySelectorAll('[data-slot="bottom-dock"] [role="tab"]')].find(t => t.textContent?.includes('Alerts')))`),
      'BottomDock Alerts tab rendered',
      5_000,
    );
    await active.cdp.eval(`(() => {
      const tab = [...document.querySelectorAll('[data-slot="bottom-dock"] [role="tab"]')].find(t => t.textContent?.includes('Alerts'));
      tab?.click();
    })()`);
    await sleep(200);

    let firedList = null;
    let stepsForwarded = 0;
    let lastReplayState = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/replay/state?replay_id=${encodeURIComponent(replayId)}`,
    );
    for (let step = 0; step < 10; step += 1) {
      const prevSeq = lastReplayState?.state?.seq ?? 0;
      const btnInfo = await active.cdp.eval(`(() => {
        const b = document.querySelector('button[aria-label="Step forward 1"]');
        if (!b) return { missing: true };
        b.click();
        return { missing: false, disabled: b.disabled };
      })()`);
      if (btnInfo.missing || btnInfo.disabled) {
        throw new Error(`Step forward button unusable: ${JSON.stringify(btnInfo)}`);
      }
      stepsForwarded += 1;
      await waitUntil(async () => {
        const st = await apiJson(
          config.baseUrl,
          config.token,
          `/api/v1/replay/state?replay_id=${encodeURIComponent(replayId)}`,
        );
        if ((st?.state?.seq ?? 0) > prevSeq) {
          lastReplayState = st;
          return true;
        }
        return false;
      }, `Step forward #${stepsForwarded} seq advance`, 5_000);
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      if (
        list.events.some((e) => e.rule_name === 'XAU Breakout Alert') &&
        list.events.some((e) => e.rule_name === 'RSI Active Alert')
      ) {
        firedList = list;
        break;
      }
    }
    if (!firedList) {
      const diag = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      throw new Error(
        `Expected both alerts within 10 bars. prevClose=${prevClose} cond=${realCond} thr=${breakoutThreshold} futureCloses=${JSON.stringify(futureCloses)} replay=${JSON.stringify(lastReplayState?.state)} rules=${JSON.stringify(diag.rules.map((r) => ({ name: r.name, source: r.source_kind, ind: r.source_indicator_id, out: r.source_output_key, cond: r.condition, thr: r.threshold, enabled: r.enabled, cnt: r.triggered_count })))} events=${JSON.stringify(diag.events)}`,
      );
    }

    // Verify Alert toast, unread dot on toolbar, and dock Log entries
    await waitUntil(
      () =>
        active.cdp.eval(`Boolean(
          document.querySelector('.alert-toolbar-unread-dot') &&
          document.body.innerText.includes('Alert:')
        )`),
      'Alert toast & unread badge rendered',
      6_000,
    );
    await active.cdp.eval(`(() => {
      const logBtn = [...document.querySelectorAll('[data-slot="bottom-dock"] button')].find(b => b.textContent?.includes('Log ('));
      logBtn?.click();
    })()`);
    await sleep(220);

    // Capture Dark and Light screenshots showing chart alert line, RSI sub-pane, toast, and BottomDock Alerts Log
    await setChartTheme(active.cdp, 'dark');
    await active.cdp.screenshot(join(uiDocsDir, 'phase9-alerts-dark.png'));
    await setChartTheme(active.cdp, 'light');
    await active.cdp.screenshot(join(uiDocsDir, 'phase9-alerts-light.png'));
    await setChartTheme(active.cdp, 'dark');

    // Acknowledge log events cleanly
    await active.cdp.eval(`(() => {
      const markBtn = [...document.querySelectorAll('[data-slot="bottom-dock"] button')].find(b => b.textContent?.includes('Mark Read'));
      markBtn?.click();
    })()`);
    await waitUntil(async () => {
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      return list.unacknowledged_count === 0;
    }, 'Mark Read cleared unacknowledged count', 6_000);

    // 5. Option A Rewind Re-arm check: rewind past trigger bar -> confirm event pruned & once_only rule re-armed
    for (let b = 0; b < stepsForwarded + 1; b += 1) {
      await active.cdp.eval(`document.querySelector('button[aria-label="Step back 1"]')?.click()`);
      await sleep(180);
    }
    const afterRewind = await waitUntil(async () => {
      const list = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      );
      const breakout = list.rules.find((r) => r.name === 'XAU Breakout Alert');
      return list.events.length === 0 && breakout?.enabled === true && breakout?.triggered_count === 0
        ? list
        : null;
    }, 'Rewind pruned alert events and re-armed XAU Breakout Alert', 10_000);

    // Switch RSI Active Alert to a realistic RSI cross_above 65 (once_only) before 60 bars/s benchmark
    // so playback exercises armed Price + RSI indicator evaluation cleanly without 200/s spam triggers
    const rsiRule = afterRewind.rules.find((r) => r.name === 'RSI Active Alert');
    if (rsiRule) {
      await apiJson(config.baseUrl, config.token, `/api/v1/alerts/${encodeURIComponent(rsiRule.id)}`, 'PATCH', {
        condition: 'cross_above',
        threshold: '65',
        trigger_mode: 'once_only',
        enabled: true,
        clear_expiration: false,
      });
    }
    await sleep(300);

    // 6. 60 bars/s Replay Streaming benchmark (< 50 ms step-to-paint with Alerts + RSI active)
    const benchDiagBefore = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/replay/state?replay_id=${encodeURIComponent(replayId)}`,
    );
    const alertsDiagBefore = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
    );
    const stepStats60Bps = await active.cdp.eval(`(async () => {
      const sel = document.querySelector('select[aria-label="Replay speed"]');
      if (sel) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, '60');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise(r => setTimeout(r, 150));

      const clock = document.querySelector('[data-testid="replay-clock"]');
      const paintDeltas = [];
      const obs = new MutationObserver(() => {
        const tObs = performance.now();
        requestAnimationFrame(() => {
          paintDeltas.push(Math.round((performance.now() - tObs) * 100) / 100);
        });
      });
      if (clock) obs.observe(clock, { childList: true, characterData: true, subtree: true });

      document.querySelector('button[aria-label="Play replay"]')?.click();
      await new Promise(r => setTimeout(r, 2400));
      document.querySelector('button[aria-label="Pause replay"]')?.click();
      await new Promise(r => setTimeout(r, 250));
      obs.disconnect();

      const sorted = [...paintDeltas].sort((a, b) => a - b);
      return {
        samples: sorted.length,
        paintDeltas,
        medianMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0,
        p95Ms: sorted.length ? Math.round(sorted[Math.floor(sorted.length * 0.95)] * 100) / 100 : 0,
        maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
      };
    })()`);
    const benchDiagAfter = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/replay/state?replay_id=${encodeURIComponent(replayId)}`,
    );
    const alertsDiagAfter = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
    );
    if (stepStats60Bps.medianMs >= 50 || stepStats60Bps.p95Ms >= 50) {
      throw new Error(`Alerts 60 bars/s step-to-paint exceeded 50ms: ${JSON.stringify(stepStats60Bps)}`);
    }

    const savedBeforeRestart = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
    );

    const overflow1280 = await active.cdp.eval(
      `document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`,
    );
    await active.cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1100,
      height: 650,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(160);
    const overflow1100 = await active.cdp.eval(
      `document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`,
    );
    const errorsRun1 = [...active.cdp.consoleErrors, ...active.cdp.pageExceptions];

    // 7. Full App Restart -> verify alerts & events restored + ended session locks mutations
    active.cdp.close();
    killProcessTreeWin(active.child.pid);
    active = null;
    await sleep(900);
    const midOrphans = countPythonProcessesWithCmdline(dataDir);
    if (midOrphans > 0) {
      throw new Error(`Found ${midOrphans} orphan python process(es) after first close`);
    }

    active = await launchElectronInstance(dataDir, userDir2);
    await openSessionCardByName(active.cdp, 'Phase 9 Alerts XAUUSD 2025');
    await sleep(400);

    const restored = await apiJson(
      active.config.baseUrl,
      active.config.token,
      `/api/v1/alerts?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
    );
    if (
      restored.rules.length !== savedBeforeRestart.rules.length ||
      restored.events.length !== savedBeforeRestart.events.length
    ) {
      throw new Error(
        `Restart mismatch: before=${savedBeforeRestart.rules.length}/${savedBeforeRestart.events.length}, after=${restored.rules.length}/${restored.events.length}`,
      );
    }

    // End session & verify 409 session_read_only + disabled UI controls
    await apiJson(active.config.baseUrl, active.config.token, `/api/v1/sessions/${sessionId}/end`, 'POST', {
      close_open_positions: true,
    });
    await sleep(450);

    let got409 = false;
    try {
      await apiJson(active.config.baseUrl, active.config.token, '/api/v1/alerts', 'POST', {
        scope_type: 'session',
        session_id: sessionId,
        symbol: 'XAUUSD',
        condition: 'cross_above',
        threshold: '2350.00',
      });
    } catch (err) {
      if (err.status === 409) got409 = true;
    }
    if (!got409) {
      throw new Error('Expected 409 session_read_only creating alert on ended session');
    }

    await active.cdp.eval(`document.querySelector('button[aria-label="Alerts"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.body.innerText.includes('Session is ended and read-only'))`),
      'Ended session read-only alert banner shown',
      6_000,
    );

    const errorsRun2 = [...active.cdp.consoleErrors, ...active.cdp.pageExceptions];
    if (overflow1280 || overflow1100 || errorsRun1.length > 0 || errorsRun2.length > 0) {
      throw new Error(
        `UI validation failed: overflow=${overflow1280}/${overflow1100}, err1=${JSON.stringify(errorsRun1)}, err2=${JSON.stringify(errorsRun2)}`,
      );
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          sessionId,
          dragReprice: { before: beforeDrag.threshold, after: afterDrag.threshold },
          quickPlusAlert: {
            label: plusBtnRect.label,
            createdThreshold: quickCreatedRule.threshold,
            condition: quickCreatedRule.condition,
          },
          breakoutAlert: { condition: realCond, threshold: breakoutThreshold },
          initialTriggeredEvents: firedList.events.length,
          rewindReArmedRules: afterRewind.rules.length,
          stepToPaint60Bps: {
            seqBefore: benchDiagBefore?.state?.seq,
            seqAfter: benchDiagAfter?.state?.seq,
            timeBefore: benchDiagBefore?.state?.replay_time_utc,
            timeAfter: benchDiagAfter?.state?.replay_time_utc,
            eventsBefore: alertsDiagBefore?.events?.length,
            eventsAfter: alertsDiagAfter?.events?.length,
            samples: stepStats60Bps.samples,
            medianMs: stepStats60Bps.medianMs,
            p95Ms: stepStats60Bps.p95Ms,
            maxMs: stepStats60Bps.maxMs,
          },
          restoredAfterRestart: {
            rules: restored.rules.length,
            events: restored.events.length,
          },
          endedSession409: got409,
          overflow1280,
          overflow1100,
          errors: [...errorsRun1, ...errorsRun2],
        },
        null,
        2,
      ),
    );
  } finally {
    active?.cdp?.close();
    if (active?.child?.pid) {
      killProcessTreeWin(active.child.pid);
    }
    await sleep(800);
    const orphanCount = countPythonProcessesWithCmdline(dataDir);
    if (orphanCount > 0) {
      console.error(`Warning: detected ${orphanCount} lingering python process(es)`);
      process.exitCode = 1;
    } else {
      console.log('Zero lingering python backend processes confirmed.');
    }
    try {
      rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // ignore temp lock
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
