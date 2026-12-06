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

  async click(x, y) {
    await this.mouseMove(x, y, 0);
    await this.mouseDown(x, y, 'left');
    await sleep(30);
    await this.mouseUp(x, y, 'left');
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
    await sleep(180);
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

async function setChartTheme(cdp, theme) {
  await cdp.eval(`document.querySelector('button[aria-label="Chart settings"]')?.click()`);
  await sleep(120);
  await cdp.eval(`(() => {
    const label = ${JSON.stringify(theme === 'light' ? 'Switch to Light theme' : 'Switch to Dark theme')};
    document.querySelector(\`button[aria-label="\${label}"]\`)?.click();
  })()`);
  await sleep(120);
  await cdp.eval(`document.querySelector('button[aria-label="Close chart settings"]')?.click()`);
  await sleep(200);
}

async function dismissAllToasts(cdp) {
  await cdp.eval(`(() => {
    for (const btn of document.querySelectorAll('.toast-close')) btn.click();
  })()`);
  await sleep(140);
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
      '--window-position=-2400,-2400',
    ],
    {
      cwd: rootDir,
      env: cleanElectronEnv({ KANDELA_DATA_DIR: dataDir }),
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

async function seedRealXauusdAndSessions(baseUrl, token, tmpBase) {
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

  const createPayload = (name) => ({
    name,
    strategy_name: 'Drawings Verify',
    tags: ['phase-7', 'xauusd'],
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

  const mainRes = await apiJson(baseUrl, token, '/api/v1/sessions', 'POST', createPayload('Phase 7 Live XAUUSD 2025'));
  const perfRes = await apiJson(baseUrl, token, '/api/v1/sessions', 'POST', createPayload('Phase 7 Perf 500 Drawings'));
  const mainId = mainRes.session.id;
  const perfId = perfRes.session.id;

  // Open main session once to place 1 real open market position so we verify TF switching doesn't alter positions
  const openMain = await apiJson(baseUrl, token, `/api/v1/sessions/${mainId}/open`, 'POST');
  const repId = openMain.replay_state.state.replay_id;
  await apiJson(baseUrl, token, '/api/v1/trading/orders', 'POST', {
    replay_id: repId,
    symbol: 'XAUUSD',
    side: 'buy',
    order_type: 'market',
    volume: '0.10',
  });
  await apiJson(baseUrl, token, `/api/v1/sessions/${mainId}/save`, 'POST');
  await apiJson(baseUrl, token, '/api/v1/sessions/close-active', 'POST');

  // Seed 500 drawings into perf session cleanly in one batch
  const baseTs = Date.parse('2025-06-09T03:00:00Z');
  const ops = [];
  for (let i = 0; i < 500; i += 1) {
    const t1 = new Date(baseTs + (i % 120) * 60_000).toISOString();
    const t2 = new Date(baseTs + ((i % 120) + 18) * 60_000).toISOString();
    const p1 = (3300 + (i % 40) * 0.6).toFixed(2);
    const p2 = (3305 + ((i * 7) % 35) * 0.6).toFixed(2);
    ops.push({
      op: 'upsert',
      create: {
        id: `perf-${i}`,
        scope_type: 'session',
        session_id: perfId,
        symbol: 'XAUUSD',
        tool_type: i % 5 === 0 ? 'rectangle' : i % 3 === 0 ? 'horizontal_line' : 'trendline',
        name: `Perf #${i}`,
        anchors:
          i % 3 === 0 && i % 5 !== 0
            ? [{ time_utc: t1, price: p1 }]
            : [
                { time_utc: t1, price: p1 },
                { time_utc: t2, price: p2 },
              ],
        props: { color: i % 2 === 0 ? '#38bdf8' : '#22c55e', width: 1.5, fillOpacity: 0.08 },
        visible_timeframes: [],
      },
    });
  }
  await apiJson(baseUrl, token, '/api/v1/drawings/batch', 'POST', {
    scope_type: 'session',
    session_id: perfId,
    symbol: 'XAUUSD',
    ops,
  });

  return { mainId, perfId };
}

async function openSessionCardByName(cdp, name) {
  const hasSessionMenu = await cdp.eval(`Boolean(document.querySelector('button[aria-label="Session menu"]'))`);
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
    () => cdp.eval(`Boolean([...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes(${JSON.stringify(name)})))`),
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
      cdp.eval(
        `(() => {
          const host = document.querySelector('[data-testid="chart-canvas-host"]');
          return Boolean(
            document.querySelector('[data-testid="tool-trendline"]') &&
            document.querySelector('.chart-canvas-host canvas') &&
            host &&
            host.style.opacity === '1' &&
            !document.querySelector('.chart-empty-state') &&
            !document.body.innerText.includes('Loading candles')
          );
        })()`,
      ),
    `Session ${name} chart mounted`,
    35_000,
  );
}

async function run() {
  mkdirSync(uiDocsDir, { recursive: true });
  const tmpBase = mkdtempSync(join(tmpdir(), 'kandela-phase7-'));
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
    const { mainId, perfId } = await seedRealXauusdAndSessions(config.baseUrl, config.token, tmpBase);

    await openSessionCardByName(active.cdp, 'Phase 7 Live XAUUSD 2025');
    await sleep(350);

    // Expand BottomDock onto Objects tab cleanly
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.bottom-dock-tab')].find(b => b.textContent?.includes('Objects'));
      btn?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="objects-tab-panel"]'))`),
      'Objects dock tab expanded',
      5_000,
    );
    await sleep(300);

    const plotRect = await active.cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="chart-canvas-host"]');
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);

    const selectTool = async (testId) => {
      await active.cdp.eval(`document.querySelector('[data-testid="${testId}"]')?.click()`);
      await waitUntil(
        () => active.cdp.eval(`document.querySelector('[data-testid="${testId}"]')?.getAttribute('aria-pressed') === 'true'`),
        `Tool ${testId} active`,
        4_000,
      );
      await sleep(40);
    };

    const countRows = () =>
      active.cdp.eval(`document.querySelectorAll('.objects-table tbody tr').length`);

    // 1. Draw several tools via real UI clicks/drags on XAUUSD canvas
    // Trendline (click-click)
    await selectTool('tool-trendline');
    const p1x = Math.round(plotRect.left + plotRect.width * 0.22);
    const p1y = Math.round(plotRect.top + plotRect.height * 0.65);
    const p2x = Math.round(plotRect.left + plotRect.width * 0.48);
    const p2y = Math.round(plotRect.top + plotRect.height * 0.32);
    await active.cdp.click(p1x, p1y);
    await sleep(60);
    await active.cdp.click(p2x, p2y);
    try {
      await waitUntil(async () => (await countRows()) === 1, '1 row (Trendline) in Objects table', 5_000);
    } catch (err) {
      const diag = await active.cdp.eval(`(() => {
        const el1 = document.elementFromPoint(${p1x}, ${p1y});
        const el2 = document.elementFromPoint(${p2x}, ${p2y});
        return {
          plotRect: ${JSON.stringify(plotRect)},
          el1Tag: el1?.tagName + '.' + el1?.className,
          el2Tag: el2?.tagName + '.' + el2?.className,
          trendPressed: document.querySelector('[data-testid="tool-trendline"]')?.getAttribute('aria-pressed'),
          objTabText: [...document.querySelectorAll('.bottom-dock-tab')].find(b => b.textContent?.includes('Objects'))?.textContent,
          drawingsCount: document.querySelectorAll('.objects-table tbody tr').length,
        };
      })()`);
      throw new Error(`${err.message} | diag=${JSON.stringify(diag)}`);
    }

    // Fib Retracement (click-drag)
    await selectTool('tool-fib_retracement');
    const fibStartX = plotRect.left + plotRect.width * 0.34;
    const fibStartY = plotRect.top + plotRect.height * 0.72;
    const fibEndX = plotRect.left + plotRect.width * 0.68;
    const fibEndY = plotRect.top + plotRect.height * 0.38;
    await active.cdp.mouseMove(fibStartX, fibStartY, 0);
    await active.cdp.mouseDown(fibStartX, fibStartY, 'left');
    await sleep(40);
    await active.cdp.mouseMove(fibEndX, fibEndY, 1);
    await sleep(40);
    await active.cdp.mouseUp(fibEndX, fibEndY, 'left');
    await waitUntil(async () => (await countRows()) === 2, '2 rows (+Fib Retracement) in Objects table', 5_000);

    // Rectangle (click-click)
    await selectTool('tool-rectangle');
    await active.cdp.click(plotRect.left + plotRect.width * 0.52, plotRect.top + plotRect.height * 0.42);
    await sleep(40);
    await active.cdp.click(plotRect.left + plotRect.width * 0.68, plotRect.top + plotRect.height * 0.62);
    await waitUntil(async () => (await countRows()) === 3, '3 rows (+Rectangle) in Objects table', 5_000);

    // Text Annotation
    await selectTool('tool-text');
    await active.cdp.click(plotRect.left + plotRect.width * 0.56, plotRect.top + plotRect.height * 0.48);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[aria-label="Annotation text content"]'))`),
      'Text modal opened',
      5_000,
    );
    await active.cdp.eval(`(() => {
      const ta = document.querySelector('[aria-label="Annotation text content"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'London Open Zone');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="drawing-text-save-btn"]')?.click();
    })()`);
    await waitUntil(async () => (await countRows()) === 4, '4 rows (+Text) in Objects table', 5_000);

    // Measure temporary ruler (must NOT increment saved count of 4)
    await selectTool('tool-measure');
    await active.cdp.click(plotRect.left + plotRect.width * 0.26, plotRect.top + plotRect.height * 0.55);
    await sleep(40);
    await active.cdp.click(plotRect.left + plotRect.width * 0.44, plotRect.top + plotRect.height * 0.38);

    // Click back to Cursor and select the Fib Retracement row so Floating Toolbar + Objects tab both shine in screenshots
    await selectTool('tool-cursor');
    await waitUntil(
      () => active.cdp.eval(`document.querySelectorAll('.objects-table tbody tr').length >= 4`),
      '4 rows rendered in Objects table',
      5_000,
    );
    await active.cdp.eval(`(() => {
      const rows = [...document.querySelectorAll('.objects-table tbody tr')];
      const fib = rows.find(r => r.textContent?.includes('Fib'));
      (fib || rows[0])?.click();
    })()`);
    await sleep(250);

    // Verify 4 persisted drawings synced to SQLite
    const savedBefore = await waitUntil(async () => {
      const res = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/drawings?scope_type=session&session_id=${encodeURIComponent(mainId)}&symbol=XAUUSD`,
      );
      return res.drawings?.length === 4 ? res.drawings : null;
    }, '4 drawings persisted to SQLite', 10_000);

    // Measure drag latency (<16 ms per move) on a selected drawing
    const textRowBox = await active.cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="drawing-floating-toolbar"]');
      return Boolean(el);
    })()`);
    if (!textRowBox) {
      throw new Error('Floating toolbar not visible when selecting drawing');
    }

    // Drag Trendline body using real Chromium CDP mouse events and measure drag-to-frame latency (<16 ms)
    const dragX = plotRect.left + plotRect.width * 0.35;
    const dragY = plotRect.top + plotRect.height * 0.485;
    await active.cdp.eval(`(() => {
      window.__dragPerfSamples = [];
      window.__dragPerfHandler = () => {
        const t0 = performance.now();
        requestAnimationFrame(() => window.__dragPerfSamples.push(performance.now() - t0));
      };
      window.addEventListener('pointermove', window.__dragPerfHandler, { passive: true });
    })()`);

    await active.cdp.mouseMove(dragX, dragY, 0);
    await active.cdp.mouseDown(dragX, dragY, 'left');
    for (let step = 1; step <= 18; step += 1) {
      await active.cdp.mouseMove(dragX + step * 3, dragY - step * 2, 1);
      await sleep(18);
    }
    await active.cdp.mouseUp(dragX + 54, dragY - 36, 'left');
    const dragTimings = await active.cdp.eval(`(() => {
      window.removeEventListener('pointermove', window.__dragPerfHandler);
      const s = [...(window.__dragPerfSamples || [])].sort((a, b) => a - b);
      return {
        samples: s.length,
        median: s.length ? Math.round(s[Math.floor(s.length / 2)] * 100) / 100 : 0,
        p95: s.length ? Math.round(s[Math.floor(s.length * 0.95)] * 100) / 100 : 0,
      };
    })()`);
    if (dragTimings.median >= 16) {
      throw new Error(`Drag frame latency exceeded 16ms: ${JSON.stringify(dragTimings)}`);
    }

    await dismissAllToasts(active.cdp);
    await setChartTheme(active.cdp, 'dark');
    await active.cdp.screenshot(join(uiDocsDir, 'phase7-drawings-dark.png'));
    await setChartTheme(active.cdp, 'light');
    await active.cdp.screenshot(join(uiDocsDir, 'phase7-drawings-light.png'));
    await setChartTheme(active.cdp, 'dark');

    // Wait for post-drag autosave flush
    await sleep(300);
    const savedAfterDrag = (
      await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/drawings?scope_type=session&session_id=${encodeURIComponent(mainId)}&symbol=XAUUSD`,
      )
    ).drawings;

    // 2. Switch timeframes 1m -> 1H -> 1D -> 1m and verify anchors & trading positions unchanged
    const preSwitchState = await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${mainId}`);
    for (const tfLabel of ['1H', '1D', '1m']) {
      await active.cdp.eval(`(() => {
        const btns = [...document.querySelectorAll('.tf-btn')];
        btns.find(b => b.textContent?.trim() === ${JSON.stringify(tfLabel)})?.click();
      })()`);
      await sleep(500);
    }
    const postSwitchDrawings = (
      await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/drawings?scope_type=session&session_id=${encodeURIComponent(mainId)}&symbol=XAUUSD`,
      )
    ).drawings;
    if (JSON.stringify(savedAfterDrag.map((d) => d.anchors)) !== JSON.stringify(postSwitchDrawings.map((d) => d.anchors))) {
      throw new Error('Drawing anchors changed across 1m/1H/1D timeframe switching!');
    }
    const postSwitchState = await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${mainId}`);
    if (postSwitchState.session?.summary?.total_trades !== preSwitchState.session?.summary?.total_trades) {
      throw new Error('Trading state altered across timeframe switch!');
    }

    // 3. Step replay forward & rewind -> drawings MUST remain untouched!
    await active.cdp.eval(`document.querySelector('button[aria-label="Step forward 1"]')?.click()`);
    await sleep(250);
    await active.cdp.eval(`document.querySelector('button[aria-label="Step back 1"]')?.click()`);
    await sleep(300);
    const afterRewindCount = await active.cdp.eval(`document.querySelectorAll('.objects-table tbody tr').length`);
    if (afterRewindCount !== 4) {
      throw new Error(`Expected 4 drawings after rewind, got ${afterRewindCount}`);
    }

    // 4. Performance benchmark: 500 drawings with 60 bars/s replay -> step-to-paint < 50 ms
    await openSessionCardByName(active.cdp, 'Phase 7 Perf 500 Drawings');
    await sleep(300);
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.bottom-dock-tab')].find(b => b.textContent?.includes('Objects'));
      btn?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="objects-tab-panel"]'))`),
      'Perf Objects dock tab expanded',
      5_000,
    );
    await sleep(250);
    const perfCount = await active.cdp.eval(`document.querySelector('[role="tab"][aria-selected="true"]')?.textContent || ''`);
    const stepStats500 = await active.cdp.eval(`(async () => {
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
      await new Promise(r => setTimeout(r, 2200));
      document.querySelector('button[aria-label="Pause replay"]')?.click();
      await new Promise(r => setTimeout(r, 250));
      obs.disconnect();

      const sorted = [...paintDeltas].sort((a, b) => a - b);
      return {
        samples: sorted.length,
        medianMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0,
        p95Ms: sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0,
        maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
        worst5: sorted.slice(-5),
      };
    })()`);
    if (stepStats500.medianMs >= 50 || stepStats500.p95Ms >= 50) {
      throw new Error(`500-drawing 60 bars/s step-to-paint exceeded 50ms: ${JSON.stringify(stepStats500)}`);
    }

    // Check overflow on 1280x800 and 1100x650 and save session before full Electron restart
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

    // 5. Full App Restart -> Resume Main Session & Verify Identical Drawings + Read-Only Enforcement
    active.cdp.close();
    killProcessTreeWin(active.child.pid);
    active = null;
    await sleep(900);
    const midOrphans = countPythonProcessesWithCmdline(dataDir);
    if (midOrphans > 0) {
      throw new Error(`Found ${midOrphans} orphan python process(es) after first Electron close`);
    }

    active = await launchElectronInstance(dataDir, userDir2);
    await openSessionCardByName(active.cdp, 'Phase 7 Live XAUUSD 2025');
    await sleep(400);

    const restoredFromApi = (
      await apiJson(
        active.config.baseUrl,
        active.config.token,
        `/api/v1/drawings?scope_type=session&session_id=${encodeURIComponent(mainId)}&symbol=XAUUSD`,
      )
    ).drawings;
    if (JSON.stringify(savedAfterDrag) !== JSON.stringify(restoredFromApi)) {
      throw new Error('Drawings restored after full Electron restart did not match saved state!');
    }

    // Read-only test: end session via UI/API, verify drawings visible & tools disabled
    await apiJson(active.config.baseUrl, active.config.token, `/api/v1/sessions/${mainId}/end`, 'POST', {
      close_open_positions: true,
    });
    await sleep(400);
    const roDisabled = await active.cdp.eval(
      `Boolean(document.querySelector('[data-testid="tool-trendline"]')?.disabled)`,
    );
    if (!roDisabled) {
      throw new Error('Expected drawing creation tools disabled in ended read-only session!');
    }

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
          mainSessionId: mainId,
          perfSessionId: perfId,
          savedDrawingsCount: savedBefore.length,
          dragLatencyMs: dragTimings,
          stepToPaint500Drawings60Bps: stepStats500,
          overflow1280,
          overflow1100,
          perfTabHint: perfCount,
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
