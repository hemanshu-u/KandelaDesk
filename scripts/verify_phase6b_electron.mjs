import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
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
      // Starting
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

async function enableChartOverlaySettingsUi(cdp) {
  await cdp.eval(`document.querySelector('button[aria-label="Chart settings"]')?.click()`);
  await waitUntil(
    () => cdp.eval(`Boolean(document.querySelector('[data-testid="chart-trade-overlay-settings"]'))`),
    'Chart settings Trade Overlays section',
    4_000,
  );
  await cdp.eval(`(() => {
    const sec = document.querySelector('[data-testid="chart-trade-overlay-settings"]');
    if (!sec) return;
    const grp = sec.querySelector('[aria-label="Position label mode"]');
    const bothBtn = [...(grp?.querySelectorAll('button') || [])].find(b => b.textContent?.trim() === 'Both');
    bothBtn?.click();
    for (const row of sec.querySelectorAll('.overlay-check-row')) {
      const text = row.textContent || '';
      const input = row.querySelector('input[type="checkbox"]');
      if (!input) continue;
      if ((text.includes('Pending order markers') || text.includes('Total floating P&L chip')) && !input.checked) {
        input.click();
      }
    }
  })()`);
  await sleep(160);
  await cdp.eval(`document.querySelector('button[aria-label="Close chart settings"]')?.click()`);
  await sleep(180);
}

async function dismissAllToasts(cdp) {
  await cdp.eval(`(() => {
    for (const btn of document.querySelectorAll('.toast-close')) {
      btn.click();
    }
  })()`);
  await sleep(140);
}

async function setChartTheme(cdp, theme) {
  await cdp.eval(`(() => {
    document.querySelector('button[aria-label="Chart settings"]')?.click();
  })()`);
  await sleep(100);
  await cdp.eval(`(() => {
    const label = ${JSON.stringify(theme === 'light' ? 'Switch to Light theme' : 'Switch to Dark theme')};
    const btn = document.querySelector(\`button[aria-label="\${label}"]\`);
    btn?.click();
  })()`);
  await sleep(140);
  await cdp.eval(`(() => {
    document.querySelector('button[aria-label="Close chart settings"]')?.click();
  })()`);
  await sleep(180);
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
    if (st.status === 'failed') {
      throw new Error(`Real CSV import failed: ${st.error}`);
    }
    return st.status === 'completed';
  }, 'real 2025 XAUUSD import', 90_000);

  const created = await apiJson(baseUrl, token, '/api/v1/sessions', 'POST', {
    name: 'Phase 6B Live XAUUSD 2025',
    strategy_name: 'London Breakout',
    tags: ['phase-6b', 'xauusd'],
    symbol: 'XAUUSD',
    date_range_start_utc: '2025-06-02T00:00:00Z',
    date_range_end_utc: '2025-06-27T20:00:00Z',
    replay_start_utc: '2025-06-09T07:00:00Z',
    timeframe: '1m',
    starting_balance: '10000.00',
    currency: 'USD',
    leverage: 100,
    mode: 'hedging',
    spread: { type: 'fixed', amount: '0.25', unit: 'price' },
    commission: { type: 'fixed_per_lot', mode: 'per_lot_per_side', amount: '4.00' },
    margin_call: { enabled: true, level: '1.20' },
    stop_out: { enabled: true, level: '0.50' },
    risk: {
      max_open_positions: 12,
      max_daily_loss: '1500.00',
      daily_loss_basis: 'equity',
      drawdown_mode: 'trailing',
      breach_response: 'block_new_orders',
    },
    challenge: {
      enabled: true,
      profit_target: '2500.00',
      min_trading_days: 2,
    },
  });

  const sid = created.session.id;
  const openRes = await apiJson(baseUrl, token, `/api/v1/sessions/${sid}/open`, 'POST');
  const repId = openRes.replay_state.state.replay_id;

  // Create one historical closed win & one closed loss so markers + connectors show cleanly
  const firstBuy = await apiJson(baseUrl, token, '/api/v1/trading/orders', 'POST', {
    replay_id: repId,
    symbol: 'XAUUSD',
    side: 'buy',
    order_type: 'market',
    volume: '0.10',
    tag: 'm-1',
  });
  await apiJson(baseUrl, token, '/api/v1/replay/step', 'POST', {
    replay_id: repId,
    direction: 'forward',
    steps: 6,
  });
  const firstPosId = firstBuy.state?.open_positions?.[0]?.id;
  if (firstPosId) {
    await apiJson(baseUrl, token, `/api/v1/trading/positions/${firstPosId}/close`, 'POST', {
      replay_id: repId,
    });
  }

  await apiJson(baseUrl, token, '/api/v1/replay/step', 'POST', {
    replay_id: repId,
    direction: 'forward',
    steps: 4,
  });

  await apiJson(baseUrl, token, `/api/v1/sessions/${sid}/save`, 'POST');
  await apiJson(baseUrl, token, '/api/v1/sessions/close-active', 'POST');
  return { sid, repId };
}

async function run() {
  mkdirSync(uiDocsDir, { recursive: true });
  const prevDark = join(uiDocsDir, 'phase6a-panel-dark.png');
  const prevLight = join(uiDocsDir, 'phase6a-panel-light.png');
  if (existsSync(prevDark)) copyFileSync(prevDark, join(uiDocsDir, 'phase6b-before-dark.png'));
  if (existsSync(prevLight)) copyFileSync(prevLight, join(uiDocsDir, 'phase6b-before-light.png'));

  const tmpBase = mkdtempSync(join(tmpdir(), 'kandela-phase6b-'));
  const dataDir = join(tmpBase, 'appdata');
  mkdirSync(dataDir, { recursive: true });
  const cdpPort = await getFreePort();
  let child = null;
  let cdp = null;

  try {
    const userDataDir = join(tmpBase, 'electron-user');
    mkdirSync(userDataDir, { recursive: true });
    child = spawn(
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
    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.ready();

    await waitUntil(
      () => cdp.eval(`Boolean(document.body?.innerText?.includes('Backend: Connected'))`),
      'Electron backend connected',
      35_000,
    );

    const config = await cdp.eval(
      `window.kandelaDesktop ? window.kandelaDesktop.getSidecarStatus().then(s => s.config) : null`,
    );
    const { sid, repId } = await seedRealXauusdAndSession(config.baseUrl, config.token, tmpBase);

    await cdp.eval(`document.querySelector('button[aria-label="System"]')?.click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.body?.innerText?.includes('Phase 6B Live XAUUSD 2025'))`),
      'Dashboard 6B session card visible',
      15_000,
    );

    await cdp.eval(`(() => {
      const card = [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('Phase 6B Live XAUUSD 2025'));
      const btn = [...card.querySelectorAll('button')].find(b => b.textContent?.includes('Open'));
      btn?.click();
    })()`);

    await waitUntil(
      () =>
        cdp.eval(
          `Boolean(document.querySelector('[data-testid="quick-trade-bar"]') && document.querySelector('.chart-canvas-host canvas') && !document.body.innerText.includes('Loading candles'))`,
        ),
      'Session workspace + QuickTradeOverlay mounted',
      35_000,
    );

    await enableChartOverlaySettingsUi(cdp);

    // 1. Place Market BUY from chart Quick Trade button (verifying confirmation dialog OFF->confirm flow)
    await cdp.eval(`document.querySelector('[data-testid="quick-buy-btn"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label*="Confirm"]'))`),
      'Quick Buy confirmation modal appeared',
      8_000,
    );
    await cdp.eval(`(() => {
      const modal = document.querySelector('[role="dialog"][aria-label*="Confirm"]');
      const btn = [...modal.querySelectorAll('button')].find(b => b.textContent?.includes('Confirm'));
      btn?.click();
    })()`);

    const stateAfterBuy = await waitUntil(async () => {
      const st = await apiJson(config.baseUrl, config.token, `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`);
      return st.open_positions?.length === 1 ? st : null;
    }, 'Position 1 created via Chart Quick BUY', 10_000);

    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="total-floating-pnl-chip"]'))`),
      'Total Floating P&L chip visible after enabling in Chart Settings',
      6_000,
    );
    const fillToastCount = await cdp.eval(
      `[...document.querySelectorAll('.toast-card')].filter(el => (el.textContent || '').includes('Order Filled')).length`,
    );
    if (fillToastCount > 1) {
      throw new Error(`Expected single deduped Order Filled toast, got ${fillToastCount}`);
    }

    const q = await apiJson(config.baseUrl, config.token, `/api/v1/trading/quote?replay_id=${encodeURIComponent(repId)}`);
    const bidNum = Number(q.bid);

    const plotRect = await cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="chart-canvas-host"]');
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);

    // 1b. Unprotected position shows [TP] [SL] handles beside Entry tag; drag SL & TP straight out!
    await setChartTheme(cdp, 'dark');
    await sleep(300);
    await dismissAllToasts(cdp);
    await cdp.screenshot(join(uiDocsDir, 'phase6b-entry-bracket-handles-dark.png'));

    const scanX = Math.round(plotRect.left + plotRect.width * 0.45);
    let entryLineY = null;
    for (let offsetY = Math.round(plotRect.height * 0.10); offsetY < plotRect.height - 20; offsetY += 3) {
      const sy = Math.round(plotRect.top + offsetY);
      await cdp.mouseMove(scanX, sy, 0);
      const cur = await cdp.eval(`document.querySelector('.chart-canvas-wrap')?.style.cursor || ''`);
      if (cur === 'pointer') {
        entryLineY = sy;
        break;
      }
    }
    if (entryLineY === null) {
      throw new Error('Could not locate unprotected Entry line to scan [TP]/[SL] handles');
    }

    const bracketXs = [];
    for (
      let hx = Math.round(plotRect.left + plotRect.width - 340);
      hx <= Math.round(plotRect.left + plotRect.width - 80);
      hx += 6
    ) {
      await cdp.mouseMove(hx, entryLineY, 0);
      const cur = await cdp.eval(`document.querySelector('.chart-canvas-wrap')?.style.cursor || ''`);
      if (cur === 'ns-resize') {
        bracketXs.push(hx);
      }
    }
    if (bracketXs.length < 2) {
      throw new Error(`Expected [TP] and [SL] ns-resize hits at Entry row, got ${JSON.stringify(bracketXs)}`);
    }
    const tpChipX = bracketXs[0];
    const slChipX = bracketXs[bracketXs.length - 1];

    // Drag [SL] down from Entry pill
    await cdp.mouseMove(slChipX, entryLineY, 0);
    await cdp.mouseDown(slChipX, entryLineY, 'left');
    for (let step = 1; step <= 12; step += 1) {
      await cdp.mouseMove(slChipX, entryLineY + step * 3, 1);
      await sleep(16);
    }
    await cdp.mouseUp(slChipX, entryLineY + 36, 'left');
    const afterSlPull = await waitUntil(async () => {
      const st = await apiJson(config.baseUrl, config.token, `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`);
      return st.open_positions?.[0]?.sl ? st : null;
    }, 'SL created directly by dragging [SL] handle on Entry tag', 10_000);

    // Re-scan remaining [TP] handle (shifts right once [SL] disappears from Entry pill) and drag [TP] up!
    await sleep(160);
    const tpBracketXs = [];
    for (
      let hx = Math.round(plotRect.left + plotRect.width - 340);
      hx <= Math.round(plotRect.left + plotRect.width - 80);
      hx += 6
    ) {
      await cdp.mouseMove(hx, entryLineY, 0);
      const cur = await cdp.eval(`document.querySelector('.chart-canvas-wrap')?.style.cursor || ''`);
      if (cur === 'ns-resize') {
        tpBracketXs.push(hx);
      }
    }
    if (tpBracketXs.length === 0) {
      throw new Error('Could not locate remaining [TP] handle beside Entry pill after SL was set');
    }
    const tpNowX = tpBracketXs[Math.floor(tpBracketXs.length / 2)];
    await cdp.mouseMove(tpNowX, entryLineY, 0);
    await cdp.mouseDown(tpNowX, entryLineY, 'left');
    for (let step = 1; step <= 14; step += 1) {
      await cdp.mouseMove(tpNowX, entryLineY - step * 3, 1);
      await sleep(16);
    }
    await cdp.mouseUp(tpNowX, entryLineY - 42, 'left');
    const afterTpPull = await waitUntil(async () => {
      const st = await apiJson(config.baseUrl, config.token, `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`);
      return st.open_positions?.[0]?.tp ? st : null;
    }, 'TP created directly by dragging [TP] handle on Entry tag', 10_000);
    const slInit = afterSlPull.open_positions[0].sl;
    await sleep(300);
    if (!afterTpPull.open_positions[0].tp) {
      throw new Error('Expected TP to persist after dragging [TP] handle');
    }

    await setChartTheme(cdp, 'dark');
    await cdp.screenshot(join(uiDocsDir, 'phase6b-lines-tags-dark.png'));
    await setChartTheme(cdp, 'light');
    await cdp.screenshot(join(uiDocsDir, 'phase6b-lines-tags-light.png'));
    await setChartTheme(cdp, 'dark');

    // 2. Scan chart canvas vertically to locate draggable SL line (`cursor: ns-resize`) and perform REAL mouse drag + timing
    let dragStartY = null;
    for (let offsetY = Math.round(plotRect.height * 0.12); offsetY < plotRect.height - 14; offsetY += 3) {
      const sy = Math.round(plotRect.top + offsetY);
      await cdp.mouseMove(scanX, sy, 0);
      const cur = await cdp.eval(`document.querySelector('.chart-canvas-wrap')?.style.cursor || ''`);
      if (cur === 'ns-resize') {
        dragStartY = sy;
      }
    }
    if (dragStartY === null) {
      throw new Error('Could not locate draggable SL/TP line via real canvas mouse sweep');
    }

    await cdp.eval(`(() => {
      window.__dragPerfSamples = [];
      window.__dragPerfHandler = () => {
        const t0 = performance.now();
        requestAnimationFrame(() => window.__dragPerfSamples.push(performance.now() - t0));
      };
      window.addEventListener('pointermove', window.__dragPerfHandler, { passive: true });
    })()`);

    await cdp.mouseMove(scanX, dragStartY, 0);
    await cdp.mouseDown(scanX, dragStartY, 'left');

    let currentY = dragStartY;
    for (let i = 0; i < 25; i += 1) {
      currentY += 1;
      await cdp.mouseMove(scanX, currentY, 1);
      await sleep(18);
    }
    const dragStats = await cdp.eval(`(() => {
      window.removeEventListener('pointermove', window.__dragPerfHandler);
      const s = [...(window.__dragPerfSamples || [])].sort((a, b) => a - b);
      return {
        samples: s.length,
        medianMs: s.length ? Math.round(s[Math.floor(s.length / 2)] * 100) / 100 : 0,
        p95Ms: s.length ? Math.round(s[Math.floor(s.length * 0.95)] * 100) / 100 : 0,
      };
    })()`);
    const dragMedianMs = dragStats.medianMs;
    const dragP95Ms = dragStats.p95Ms;

    const badgeVisible = await cdp.eval(`Boolean(document.querySelector('[data-testid="chart-drag-badge"]'))`);
    if (!badgeVisible) {
      throw new Error('Expected live drag badge [data-testid="chart-drag-badge"] during mouse drag');
    }
    await sleep(180);
    await cdp.screenshot(join(uiDocsDir, 'phase6b-drag-badge-dark.png'));
    await cdp.mouseUp(scanX, currentY, 'left');

    const stateAfterDrag = await waitUntil(async () => {
      const st = await apiJson(config.baseUrl, config.token, `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`);
      const p = st.open_positions?.[0];
      return p && p.sl !== slInit ? st : null;
    }, 'SL drag drop persisted via PATCH /positions/{id}', 10_000);
    const draggedSl = stateAfterDrag.open_positions[0].sl;

    // Wrong-side drag check: drag SL well above ask -> red invalid badge + release leaves draggedSl intact
    await cdp.mouseMove(scanX, currentY, 0);
    await cdp.mouseDown(scanX, currentY, 'left');
    await cdp.mouseMove(scanX, Math.round(plotRect.top + 16), 1);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="chart-drag-badge"].is-invalid'))`),
      'Wrong-side drag displays red invalid state badge',
      6_000,
    );
    await cdp.mouseUp(scanX, Math.round(plotRect.top + 16), 'left');
    await sleep(250);
    const afterInvalidDrop = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`,
    );
    if (afterInvalidDrop.open_positions[0].sl !== draggedSl) {
      throw new Error('Wrong-side SL drop unexpectedly mutated backend SL!');
    }

    // 3. Test Right-Click Context Menu -> Place BUY LIMIT below market -> verify pending order created
    const lowerMenuY = Math.round(plotRect.top + plotRect.height - 40);
    await cdp.mouseDown(scanX, lowerMenuY, 'right');
    await cdp.mouseUp(scanX, lowerMenuY, 'right');
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="chart-order-context-menu"]'))`),
      'Right-click ChartOrderContextMenu appeared',
      6_000,
    );
    await cdp.eval(`document.querySelector('[data-testid="ctx-order-buy_limit"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label*="Confirm"]'))`),
      'Context menu Buy Limit confirm appeared',
      6_000,
    );
    await cdp.eval(`(() => {
      const modal = document.querySelector('[role="dialog"][aria-label*="Confirm"]');
      const btn = [...modal.querySelectorAll('button')].find(b => b.textContent?.includes('Confirm'));
      btn?.click();
    })()`);
    await waitUntil(async () => {
      const st = await apiJson(config.baseUrl, config.token, `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`);
      return (st.pending_orders?.length ?? 0) >= 1;
    }, 'Pending Limit Order placed via chart context menu', 10_000);
    await waitUntil(
      () => cdp.eval(`!document.querySelector('[role="dialog"][aria-label*="Confirm"]')`),
      'Context menu confirm modal closed',
      6_000,
    );

    // 4. Test Long Position Planning Tool in LeftToolRail -> Place Order -> Screenshot Dark & Light
    await cdp.eval(`document.querySelector('[data-testid="tool-long-position"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`document.querySelector('[data-testid="tool-long-position"]')?.getAttribute('aria-pressed') === 'true'`),
      'Long Position Tool armed in LeftToolRail',
      4_000,
    );
    const toolClickY = Math.round(plotRect.top + plotRect.height * 0.58);
    await cdp.mouseMove(scanX, toolClickY, 0);
    await cdp.mouseDown(scanX, toolClickY, 'left');
    await cdp.mouseUp(scanX, toolClickY, 'left');
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="position-tool-bar"]'))`),
      'Long Position Tool box placed on chart',
      8_000,
    );
    await dismissAllToasts(cdp);
    await cdp.screenshot(join(uiDocsDir, 'phase6b-position-tool-dark.png'));
    await setChartTheme(cdp, 'light');
    await cdp.screenshot(join(uiDocsDir, 'phase6b-position-tool-light.png'));
    await setChartTheme(cdp, 'dark');

    await cdp.eval(`document.querySelector('[data-testid="position-tool-place-btn"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label*="Confirm"]'))`),
      'Position Tool confirm modal appeared',
      6_000,
    );
    await cdp.eval(`(() => {
      const modal = document.querySelector('[role="dialog"][aria-label*="Confirm"]');
      const btn = [...modal.querySelectorAll('button')].find(b => b.textContent?.includes('Confirm'));
      btn?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`!document.querySelector('[data-testid="position-tool-bar"]')`),
      'Position Tool cleared after order placed',
      8_000,
    );

    // 5. Markers & Quick buttons screenshots (Dark & Light)
    await dismissAllToasts(cdp);
    await cdp.screenshot(join(uiDocsDir, 'phase6b-markers-dark.png'));
    await setChartTheme(cdp, 'light');
    await cdp.screenshot(join(uiDocsDir, 'phase6b-markers-light.png'));
    await setChartTheme(cdp, 'dark');

    // 6. Seed up to 5 open positions & 5 pending orders and measure 60 bars/s step-to-paint latency (<50 ms)
    const curState = await apiJson(config.baseUrl, config.token, `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`);
    const openNeeded = Math.max(0, 5 - (curState.open_positions?.length ?? 0));
    for (let i = 0; i < openNeeded; i += 1) {
      await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
        replay_id: repId,
        symbol: 'XAUUSD',
        side: i % 2 === 0 ? 'buy' : 'sell',
        order_type: 'market',
        volume: '0.05',
      });
    }
    const curState2 = await apiJson(config.baseUrl, config.token, `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`);
    const ordNeeded = Math.max(0, 5 - (curState2.pending_orders?.length ?? 0));
    for (let i = 0; i < ordNeeded; i += 1) {
      await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
        replay_id: repId,
        symbol: 'XAUUSD',
        side: 'buy',
        order_type: 'limit',
        volume: '0.05',
        price: (bidNum - 12 - i * 1.5).toFixed(2),
      });
    }
    await sleep(300);

    const stepStats = await cdp.eval(`(async () => {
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
      if (clock) {
        obs.observe(clock, { childList: true, characterData: true, subtree: true });
      }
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
      };
    })()`);

    // 7. Rewind strictly before all trades (including seeded 07:00Z open) -> verify 0 ghost positions / pending / closed
    await cdp.eval(`document.querySelector('button[aria-label="Step back 1"]')?.click()`);
    await sleep(180);
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/seek', 'POST', {
      replay_id: repId,
      target_utc: '2025-06-09T06:55:00Z',
    });
    await waitUntil(async () => {
      const st = await apiJson(config.baseUrl, config.token, `/api/v1/trading/state?replay_id=${encodeURIComponent(repId)}`);
      const hist = await apiJson(config.baseUrl, config.token, `/api/v1/trading/history?replay_id=${encodeURIComponent(repId)}`);
      return (
        st.open_positions?.length === 0 &&
        st.pending_orders?.length === 0 &&
        (hist.closed_positions?.length ?? 0) === 0
      );
    }, 'Rewind cleared all post-cursor trades & markers cleanly', 10_000);
    await waitUntil(
      () =>
        cdp.eval(
          `[...document.querySelectorAll('.toast-card')].some(el => (el.textContent || '').includes('Timeline Rewound'))`,
        ),
      'UI showed Timeline Rewound toast after rewind',
      6_000,
    );

    // 8. Check horizontal overflow at 1280x800 & 1100x650 and Dashboard -> Reopen
    const overflow1280 = await cdp.eval(
      `document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`,
    );
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1100,
      height: 650,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(180);
    const overflow1100 = await cdp.eval(
      `document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`,
    );

    const errors = [...cdp.consoleErrors, ...cdp.pageExceptions];
    if (overflow1280 || overflow1100 || errors.length > 0) {
      throw new Error(
        `Electron 6B checks failed: overflow1280=${overflow1280}, overflow1100=${overflow1100}, errors=${JSON.stringify(errors)}`,
      );
    }
    if (stepStats.medianMs >= 50 || stepStats.p95Ms >= 50) {
      throw new Error(`60 bars/s step-to-paint exceeded 50ms budget: ${JSON.stringify(stepStats)}`);
    }
    if (dragMedianMs >= 16) {
      throw new Error(`Drag move median latency exceeded 16ms budget: ${dragMedianMs}ms`);
    }

    // 9. Back to Dashboard -> Reopen session clean persistence check
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.eval(`document.querySelector('button[aria-label="Session menu"]')?.click()`);
    await sleep(120);
    await cdp.eval(`(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')];
      items.find(i => i.textContent?.includes('Back to Dashboard'))?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean([...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('Phase 6B Live XAUUSD 2025')))`),
      'Returned to Dashboard cleanly',
      15_000,
    );
    await cdp.eval(`(() => {
      const card = [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('Phase 6B Live XAUUSD 2025'));
      const btn = [...card.querySelectorAll('button')].find(b => b.textContent?.includes('Open'));
      btn?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-testid="quick-trade-bar"]'))`),
      'Session reopened cleanly with QuickTradeOverlay',
      15_000,
    );

    console.log(
      JSON.stringify(
        {
          ok: true,
          sessionId: sid,
          draggedSl: { from: slInit, to: draggedSl },
          dragLatencyMs: { median: Math.round(dragMedianMs * 100) / 100, p95: Math.round(dragP95Ms * 100) / 100 },
          stepToPaintAt60BarsPerSec5x5: stepStats,
          overflow1280,
          overflow1100,
          errors,
        },
        null,
        2,
      ),
    );
  } finally {
    cdp?.close();
    if (child?.pid) {
      killProcessTreeWin(child.pid);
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
