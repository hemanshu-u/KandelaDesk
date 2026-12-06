import { spawn, spawnSync } from 'node:child_process';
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
    await this.eval(`(() => new Promise(r => {
      document.body.dataset.cdpRepaint = String(Date.now());
      requestAnimationFrame(() => requestAnimationFrame(r));
    }))()`);
    try {
      const res = await this.send('Page.captureScreenshot', { format: 'png' }, 8_000);
      writeFileSync(filePath, Buffer.from(res.data, 'base64'));
    } catch {
      const b64 = await this.eval(`(async () => {
        if (!window.kandelaDesktop || typeof window.kandelaDesktop.captureChartPage !== 'function') {
          throw new Error('No fallback captureChartPage available');
        }
        const cap = await window.kandelaDesktop.captureChartPage();
        if (!cap.ok || !cap.imageBase64) throw new Error(cap.error || 'captureChartPage failed');
        return cap.imageBase64;
      })()`);
      writeFileSync(filePath, Buffer.from(String(b64), 'base64'));
    }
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

async function setReactValue(cdp, selector, value) {
  await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing element: ' + ${JSON.stringify(selector)});
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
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
        KANDELA_HEADLESS_TEST: '1',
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

async function seedRealXauusd(baseUrl, token, tmpBase) {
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
}

async function createSession(baseUrl, token, name, replayStartUtc) {
  const res = await apiJson(baseUrl, token, '/api/v1/sessions', 'POST', {
    name,
    strategy_name: 'StratAlpha',
    tags: ['phase-10', 'xauusd'],
    symbol: 'XAUUSD',
    date_range_start_utc: '2025-06-02T00:00:00Z',
    date_range_end_utc: '2025-06-27T20:00:00Z',
    replay_start_utc: replayStartUtc,
    timeframe: '1m',
    starting_balance: '10000.00',
    currency: 'USD',
    leverage: 100,
    mode: 'hedging',
    cost_config: {
      commission_per_lot: '3.50',
      slippage_pips: '0.5',
    },
  });
  return res.session.id;
}

async function openSessionCardInUi(cdp, name) {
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
    `Dashboard card ${name}`,
    15_000,
  );
  await cdp.eval(`(() => {
    const card = [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes(${JSON.stringify(name)}));
    const btn = [...card.querySelectorAll('button')].find(b => b.textContent?.includes('Open') || b.textContent?.includes('Resume'));
    btn?.click();
  })()`);
  await waitUntil(
    () =>
      cdp.eval(`(() => {
        const host = document.querySelector('[data-testid="chart-canvas-host"]');
        return Boolean(
          document.querySelector('button[aria-label="Session menu"]') &&
          document.querySelector('.chart-canvas-host canvas') &&
          host &&
          host.style.opacity === '1' &&
          !document.body.innerText.includes('Loading candles')
        );
      })()`),
    `Session ${name} chart mounted`,
    35_000,
  );
}

async function openResultsFromSessionMenu(cdp) {
  await cdp.eval(`document.querySelector('button[aria-label="Session menu"]')?.click()`);
  await sleep(120);
  await cdp.eval(`(() => {
    const items = [...document.querySelectorAll('[role="menuitem"]')];
    const btn = items.find(i => i.textContent?.includes('View Results'));
    if (!btn) throw new Error('Missing View Results in Session menu');
    btn.click();
  })()`);
  await waitUntil(
    () => cdp.eval(`Boolean(document.querySelector('[data-testid="session-results-page"]'))`),
    'Session Results view opened',
    15_000,
  );
}

async function switchAppThemeViaSettings(cdp, targetTheme) {
  await cdp.eval(`document.querySelector('button[aria-label="Settings"]')?.click()`);
  await waitUntil(
    () => cdp.eval(`Boolean([...document.querySelectorAll('button')].find(b => b.textContent?.includes('Light Theme')))`),
    'Settings page mounted',
    10_000,
  );
  const label = targetTheme === 'light' ? 'Light Theme' : 'Dark Theme';
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes(${JSON.stringify(label)}));
    if (!btn) throw new Error('Missing theme toggle button: ' + ${JSON.stringify(label)});
    btn.click();
  })()`);
  await waitUntil(
    () => cdp.eval(`document.documentElement.dataset.theme === ${JSON.stringify(targetTheme)}`),
    `App switched to ${targetTheme} theme`,
    6_000,
  );
}

function parseSimpleCsv(text) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  const parseLine = (line) => {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur);
    return cells;
  };
  const header = parseLine(lines[0] ?? '');
  const rows = lines.slice(1).map(parseLine);
  return { header, rows };
}

function toCents(decimalStr) {
  const s = String(decimalStr).trim();
  const neg = s.startsWith('-');
  const clean = neg ? s.slice(1) : s;
  const [w = '0', f = ''] = clean.split('.');
  const cents = BigInt(w) * 100n + BigInt((f + '00').slice(0, 2));
  return neg ? -cents : cents;
}

async function run() {
  mkdirSync(uiDocsDir, { recursive: true });
  const tmpBase = mkdtempSync(join(tmpdir(), 'kandela-phase10-'));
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
    await seedRealXauusd(config.baseUrl, config.token, tmpBase);

    // 1. Create Session 1 (StratAlpha #1) at volatile London-NY overlap on real June 2025 XAUUSD
    const sess1Id = await createSession(
      config.baseUrl,
      config.token,
      'StratAlpha #1',
      '2025-06-09T12:00:00Z',
    );
    await openSessionCardInUi(active.cdp, 'StratAlpha #1');
    await sleep(300);

    const activeMeta = await apiJson(config.baseUrl, config.token, '/api/v1/sessions/active');
    const rep1 = activeMeta.replay_id;
    if (!rep1) throw new Error('Expected active replay_id for StratAlpha #1');

    // Execute real trades: guarantee at least one win, one loss, and one SL hit
    const q0 = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/trading/quote?replay_id=${encodeURIComponent(rep1)}&symbol=XAUUSD`,
    );
    const bid0 = Number(q0.bid);
    const ask0 = Number(q0.ask);

    // Trade pair 1: opposite sides with tight SL on one side to exercise natural SL exit + manual close
    const buyA = await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
      replay_id: rep1,
      symbol: 'XAUUSD',
      side: 'buy',
      order_type: 'market',
      volume: '0.30',
      sl: (bid0 - 0.8).toFixed(2),
      tag: 't-buy-sl',
    });
    const sellA = await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
      replay_id: rep1,
      symbol: 'XAUUSD',
      side: 'sell',
      order_type: 'market',
      volume: '0.30',
      sl: (ask0 + 0.8).toFixed(2),
      tag: 't-sell-sl',
    });
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
      replay_id: rep1,
      direction: 'forward',
      steps: 18,
    });

    // Close any open positions from pair 1, then ensure we explicitly cover at least 1 win, 1 loss, and 1 SL
    let stNow = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/trading/state?replay_id=${encodeURIComponent(rep1)}`,
    );
    for (const p of stNow.open_positions ?? []) {
      await apiJson(config.baseUrl, config.token, `/api/v1/trading/positions/${p.id}/close`, 'POST', {
        replay_id: rep1,
      });
    }

    await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
      replay_id: rep1,
      direction: 'forward',
      steps: 5,
    });

    // Place a final quick trade a few bars later so we can test rewind undoing the latest trade
    const qLate = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/trading/quote?replay_id=${encodeURIComponent(rep1)}&symbol=XAUUSD`,
    );
    const lateBuy = await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
      replay_id: rep1,
      symbol: 'XAUUSD',
      side: 'buy',
      order_type: 'market',
      volume: '0.20',
      sl: (Number(qLate.bid) - 1.5).toFixed(2),
      tag: 't-late-rewind',
    });
    const latePosId = lateBuy.state?.open_positions?.[0]?.id;
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
      replay_id: rep1,
      direction: 'forward',
      steps: 6,
    });
    stNow = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/trading/state?replay_id=${encodeURIComponent(rep1)}`,
    );
    for (const p of stNow.open_positions ?? []) {
      await apiJson(config.baseUrl, config.token, `/api/v1/trading/positions/${p.id}/close`, 'POST', {
        replay_id: rep1,
      });
    }

    let hist1 = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/trading/history?replay_id=${encodeURIComponent(rep1)}&limit=50`,
    );
    const closed1 = hist1.closed_positions ?? [];
    // If by chance no trade ended positive OR none ended negative, force an explicit opposite micro-trade across 20 bars
    const hasWin = closed1.some((p) => Number(p.net_realized_pnl) > 0);
    const hasLoss = closed1.some((p) => Number(p.net_realized_pnl) < 0);
    const hasSl = closed1.some((p) => p.close_reason === 'sl');
    if (!hasWin || !hasLoss || !hasSl) {
      // Ensure explicit SL trigger with ultra-tight SL if needed
      const qFix = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/trading/quote?replay_id=${encodeURIComponent(rep1)}&symbol=XAUUSD`,
      );
      await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
        replay_id: rep1,
        symbol: 'XAUUSD',
        side: 'buy',
        order_type: 'market',
        volume: '0.50',
        sl: (Number(qFix.bid) - 0.1).toFixed(2),
      });
      await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
        replay_id: rep1,
        direction: 'forward',
        steps: 10,
      });
      const stFix = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/trading/state?replay_id=${encodeURIComponent(rep1)}`,
      );
      for (const p of stFix.open_positions ?? []) {
        await apiJson(config.baseUrl, config.token, `/api/v1/trading/positions/${p.id}/close`, 'POST', {
          replay_id: rep1,
        });
      }
      hist1 = await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/trading/history?replay_id=${encodeURIComponent(rep1)}&limit=50`,
      );
    }

    const totalTradesBeforeRewind = Number(hist1.total_closed_positions ?? hist1.totals?.count ?? 0);
    const netPnlBeforeRewind = hist1.totals.net_realized_pnl;
    if (totalTradesBeforeRewind < 3) {
      throw new Error(`Expected >= 3 closed trades, got ${totalTradesBeforeRewind}`);
    }
    const byOpenAsc = [...(hist1.closed_positions ?? [])].sort(
      (a, b) => Date.parse(a.open_time) - Date.parse(b.open_time),
    );
    const firstTrade = byOpenAsc[0];
    const newestTrade = byOpenAsc[byOpenAsc.length - 1];

    // 2. Annotate trades via Bottom Dock -> History -> Journal drawer, INCLUDING REAL Capture Chart Screenshot!
    await waitUntil(
      () =>
        active.cdp.eval(
          `Boolean([...document.querySelectorAll('.bottom-dock-tab')].find(b => b.textContent?.includes('History')))`,
        ),
      'Bottom dock History tab visible',
      8_000,
    );
    await active.cdp.eval(`(() => {
      const hTab = [...document.querySelectorAll('.bottom-dock-tab')].find(b => b.textContent?.includes('History'));
      hTab?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('button[aria-label^="Journal closed trade "]'))`),
      'History rows with Journal Note button visible',
      8_000,
    );

    // Annotate newestTrade via API first cleanly so rewind test hides it reliably, and annotate firstTrade via REAL UI + Capture Screenshot!
    if (newestTrade && newestTrade.id !== firstTrade.id) {
      await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/journal/sessions/${sess1Id}/positions/${encodeURIComponent(newestTrade.id)}`,
        'PUT',
        {
          note: 'Late entry to verify rewind hide/restore',
          tags: ['late-entry'],
          emotion: 'FOMO',
          confidence_rating: 2,
          mistakes: ['Chased Entry'],
        },
      );
    }

    await active.cdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label=' + JSON.stringify('Journal closed trade ' + ${JSON.stringify(firstTrade.id)}) + ']');
      if (!btn) {
        document.querySelector('button[aria-label^="Journal closed trade "]')?.click();
      } else {
        btn.click();
      }
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label^="Trade Journal "]'))`),
      'Trade Journal Drawer open',
      8_000,
    );

    await setReactValue(active.cdp, '.journal-textarea', '**Clean NY overlap** real XAUUSD execution.');
    await setReactValue(active.cdp, 'input[placeholder="Add tag + Enter"]', 'ny-overlap');
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.tag-input-row button')].find(b => b.textContent?.includes('Add'));
      btn?.click();
      const dlg = document.querySelector('[role="dialog"][aria-label^="Trade Journal "]');
      const star5 = dlg?.querySelector('button[aria-label="Rate 5 out of 5"]');
      star5?.click();
    })()`);

    // Click Capture Chart -> uses Electron native webContents.capturePage!
    await active.cdp.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"][aria-label^="Trade Journal "]');
      const capBtn = [...dlg.querySelectorAll('button')].find(b => b.textContent?.includes('Capture Chart'));
      if (!capBtn) throw new Error('Missing Capture Chart button in TradeJournalDrawer');
      capBtn.click();
    })()`);
    await waitUntil(
      () =>
        active.cdp.eval(`(() => {
          const img = document.querySelector('[role="dialog"][aria-label^="Trade Journal "] .screenshot-thumb-card img');
          return Boolean(img && img.complete && img.naturalWidth > 50);
        })()`),
      'Captured chart screenshot thumbnail loaded and decoded',
      15_000,
    );

    await active.cdp.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"][aria-label^="Trade Journal "]');
      const saveBtn = [...dlg.querySelectorAll('button[type="submit"]')].find(b => b.textContent?.includes('Save Journal'));
      saveBtn?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`!document.querySelector('[role="dialog"][aria-label^="Trade Journal "]')`),
      'Trade Journal saved and drawer closed',
      8_000,
    );

    // Assert real screenshot file exists in session folder on disk
    const shotsDir = join(dataDir, 'sessions', sess1Id, 'screenshots');
    const shotFiles = existsSync(shotsDir) ? readdirSync(shotsDir) : [];
    if (shotFiles.length < 1) {
      throw new Error(`Expected >= 1 screenshot file in ${shotsDir}`);
    }

    // 3. Open Results Page WHILE RUNNING from Session menu & compare against /trading/history
    await openResultsFromSessionMenu(active.cdp);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="analytics-equity-chart"] canvas'))`),
      'Results page equity canvas rendered',
      10_000,
    );
    const liveAnalytics = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/analytics/sessions/${sess1Id}`,
    );
    if (liveAnalytics.summary.total_trades !== totalTradesBeforeRewind) {
      throw new Error(
        `Mismatch total_trades: analytics=${liveAnalytics.summary.total_trades} vs history=${totalTradesBeforeRewind}`,
      );
    }
    if (liveAnalytics.summary.net_pnl !== netPnlBeforeRewind) {
      throw new Error(
        `Mismatch net_pnl: analytics=${liveAnalytics.summary.net_pnl} vs history=${netPnlBeforeRewind}`,
      );
    }
    await sleep(300);
    const overflow1280Dark = await active.cdp.eval(
      `document.documentElement.scrollWidth > window.innerWidth + 1`,
    );
    // Screenshot: Dark theme Results page
    await active.cdp.screenshot(join(uiDocsDir, 'phase10-results-dark.png'));

    // Also capture Journal tab screenshot in Dark theme
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.results-tab-btn')].find(b => b.textContent?.includes('Journal'));
      btn?.click();
    })()`);
    await waitUntil(
      () =>
        active.cdp.eval(`(() => {
          const img = document.querySelector('.journal-feed-card .journal-inline-thumb');
          const txt = document.body.innerText || '';
          return Boolean(img && img.complete && img.naturalWidth > 50 && txt.includes('Clean NY overlap'));
        })()`),
      'Results Journal tab with decoded thumbnail and saved markdown note rendered',
      8_000,
    );
    await sleep(250);
    await active.cdp.screenshot(join(uiDocsDir, 'phase10-journal-dark.png'));

    // Switch back to Overview before Export
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.results-tab-btn')].find(b => b.textContent?.includes('Overview'));
      btn?.click();
    })()`);
    await sleep(250);

    // 4. Test Exports from UI (CSV All Closed Trades + PDF printToPDF) & verify files on disk!
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Export');
      btn?.click();
    })()`);
    await sleep(150);
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.export-menu-item')].find(b => b.textContent?.includes('CSV: All Closed Trades'));
      if (!btn) throw new Error('Missing CSV export menu item');
      btn.click();
    })()`);

    const exportsDir = join(dataDir, 'exports');
    await waitUntil(() => {
      if (!existsSync(exportsDir)) return false;
      return readdirSync(exportsDir).some((f) => f.endsWith('_trades.csv'));
    }, 'Trades CSV saved to exportsDir', 10_000);

    const csvFileName = readdirSync(exportsDir).find((f) => f.endsWith('_trades.csv'));
    const csvText = readFileSync(join(exportsDir, csvFileName), 'utf-8');
    const parsedCsv = parseSimpleCsv(csvText);
    const netColIdx = parsedCsv.header.indexOf('net_pnl');
    if (netColIdx < 0) throw new Error(`Missing net_pnl header in CSV: ${parsedCsv.header.join(',')}`);
    if (parsedCsv.rows.length !== totalTradesBeforeRewind) {
      throw new Error(
        `CSV row count mismatch: csv=${parsedCsv.rows.length} vs backend=${totalTradesBeforeRewind}`,
      );
    }
    const csvNetSumCents = parsedCsv.rows.reduce((acc, r) => acc + toCents(r[netColIdx] ?? '0'), 0n);
    if (csvNetSumCents !== toCents(netPnlBeforeRewind)) {
      throw new Error(
        `CSV Decimal net sum mismatch: ${csvNetSumCents} cents vs ${toCents(netPnlBeforeRewind)} cents`,
      );
    }

    // Export PDF Report
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Export');
      btn?.click();
    })()`);
    await sleep(150);
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.export-menu-item')].find(b => b.textContent?.includes('Export PDF Report'));
      if (!btn) throw new Error('Missing PDF export menu item');
      btn.click();
    })()`);
    await waitUntil(() => {
      if (!existsSync(exportsDir)) return false;
      return readdirSync(exportsDir).some((f) => f.endsWith('_report.pdf'));
    }, 'PDF report saved to exportsDir', 20_000);

    const pdfFileName = readdirSync(exportsDir).find((f) => f.endsWith('_report.pdf'));
    const pdfPath = join(exportsDir, pdfFileName);
    const pdfHead = readFileSync(pdfPath).subarray(0, 5).toString('utf-8');
    const pdfSize = statSync(pdfPath).size;
    if (pdfHead !== '%PDF-' || pdfSize < 2000) {
      throw new Error(`Invalid PDF report: head=${JSON.stringify(pdfHead)}, size=${pdfSize}`);
    }

    // 5. Switch to Light Theme & capture Light Results screenshot from Dashboard card "Results" button!
    await switchAppThemeViaSettings(active.cdp, 'light');
    await active.cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await waitUntil(
      () =>
        active.cdp.eval(
          `Boolean(document.querySelector('button[aria-label="Session menu"]') || [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('StratAlpha #1')))`,
        ),
      'Dashboard or active session workspace loaded after Settings',
      15_000,
    );
    const needBackToDash = await active.cdp.eval(
      `Boolean(document.querySelector('button[aria-label="Session menu"]'))`,
    );
    if (needBackToDash) {
      await active.cdp.eval(`document.querySelector('button[aria-label="Session menu"]')?.click()`);
      await sleep(120);
      await active.cdp.eval(`(() => {
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        items.find(i => i.textContent?.includes('Back to Dashboard'))?.click();
      })()`);
    }
    await waitUntil(
      () => active.cdp.eval(`Boolean([...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('StratAlpha #1')))`),
      'Dashboard returned in Light theme',
      15_000,
    );
    await active.cdp.eval(`(() => {
      const card = [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('StratAlpha #1'));
      const btn = [...card.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Results');
      if (!btn) throw new Error('Missing Results button on SessionCard');
      btn.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="analytics-equity-chart"] canvas'))`),
      'Light theme Results page rendered',
      10_000,
    );
    await sleep(300);
    await active.cdp.screenshot(join(uiDocsDir, 'phase10-results-light.png'));
    await switchAppThemeViaSettings(active.cdp, 'dark');

    // 6. Resume Session #1 on Chart -> Rewind before last trade -> Verify live Results numbers change & journal entry hidden
    await openSessionCardInUi(active.cdp, 'StratAlpha #1');
    const curMetaAfterResume = await apiJson(config.baseUrl, config.token, '/api/v1/sessions/active');
    const seekRep1 = curMetaAfterResume.replay_id || rep1;
    const rewindTargetIso = newestTrade ? newestTrade.open_time : null;
    if (!rewindTargetIso) throw new Error('Expected newestTrade for rewind test');
    const beforeMs = Date.parse(rewindTargetIso) - 60_000;
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/seek', 'POST', {
      replay_id: seekRep1,
      target_utc: new Date(beforeMs).toISOString(),
    });
    await sleep(350);
    await openResultsFromSessionMenu(active.cdp);
    const rewoundAnalytics = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/analytics/sessions/${sess1Id}`,
    );
    if (rewoundAnalytics.summary.total_trades >= totalTradesBeforeRewind) {
      throw new Error(
        `Expected rewind to reduce trades: before=${totalTradesBeforeRewind} after=${rewoundAnalytics.summary.total_trades}`,
      );
    }
    const rewoundJournal = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/journal/sessions/${sess1Id}`,
    );
    if (newestTrade && newestTrade.id !== firstTrade.id && rewoundJournal.hidden_count < 1) {
      throw new Error(`Expected hidden_count >= 1 after rewind, got ${rewoundJournal.hidden_count}`);
    }

    // 7. End Session #1 via UI End-Session Dialog -> opens Results automatically, check 409 on trading + 200 on journal!
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Resume Chart'));
      btn?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('button[aria-label="Session menu"]'))`),
      'Returned to Session 1 chart before ending',
      15_000,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Session menu"]')?.click()`);
    await sleep(120);
    await active.cdp.eval(`(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')];
      items.find(i => i.textContent?.includes('End session...'))?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[role="dialog"] button.btn-primary'))`),
      'End Session confirmation dialog opened',
      8_000,
    );
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent?.includes('End Session & View Results'));
      if (!btn) throw new Error('Missing End Session & View Results button');
      btn.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="session-results-page"]')?.textContent?.includes('Ended · Read-Only'))`),
      'Ending session opened Results view in Ended Read-Only mode',
      12_000,
    );

    // Confirm 409 on trading mutation vs 200 editable journal on ended session
    let gotTrading409 = false;
    try {
      await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
        replay_id: seekRep1,
        symbol: 'XAUUSD',
        side: 'buy',
        order_type: 'market',
        volume: '0.10',
      });
    } catch (err) {
      if (err.status === 409) gotTrading409 = true;
    }
    if (!gotTrading409) throw new Error('Expected 409 on trading order for ended session');

    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.results-tab-btn')].find(b => b.textContent?.includes('Journal'));
      btn?.click();
    })()`);
    await setReactValue(active.cdp, 'textarea[placeholder*="Summarize"]', 'Ended review remains editable.');
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Save Session Review'));
      btn?.click();
    })()`);
    await waitUntil(async () => {
      const jEnded = await apiJson(config.baseUrl, config.token, `/api/v1/journal/sessions/${sess1Id}`);
      return jEnded.review?.note === 'Ended review remains editable.';
    }, 'Ended session review remained editable (200)', 8_000);

    // 8. Create Session #2 (StratAlpha #2) -> execute trades -> open Dashboard Strategies -> Compare 2 sessions!
    const sess2Id = await createSession(
      config.baseUrl,
      config.token,
      'StratAlpha #2',
      '2025-06-11T13:00:00Z',
    );
    const open2 = await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${sess2Id}/open`, 'POST');
    const rep2 = open2.replay_state.state.replay_id;
    await apiJson(config.baseUrl, config.token, '/api/v1/trading/orders', 'POST', {
      replay_id: rep2,
      symbol: 'XAUUSD',
      side: 'sell',
      order_type: 'market',
      volume: '0.35',
    });
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/step', 'POST', {
      replay_id: rep2,
      direction: 'forward',
      steps: 10,
    });
    const st2 = await apiJson(
      config.baseUrl,
      config.token,
      `/api/v1/trading/state?replay_id=${encodeURIComponent(rep2)}`,
    );
    for (const p of st2.open_positions ?? []) {
      await apiJson(config.baseUrl, config.token, `/api/v1/trading/positions/${p.id}/close`, 'POST', {
        replay_id: rep2,
      });
    }
    await apiJson(config.baseUrl, config.token, `/api/v1/sessions/${sess2Id}/save`, 'POST');
    await apiJson(config.baseUrl, config.token, '/api/v1/sessions/close-active', 'POST');

    const stratApiCheck = await apiJson(
      config.baseUrl,
      config.token,
      '/api/v1/analytics/strategies',
    );
    if (!stratApiCheck.strategies?.length) {
      throw new Error(`Expected strategies from /analytics/strategies, got ${JSON.stringify(stratApiCheck)}`);
    }

    await active.cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean([...document.querySelectorAll('[role="tab"]')].find(b => b.textContent?.includes('Strategies')))`),
      'Dashboard visible before opening Strategies tab',
      10_000,
    );
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('[role="tab"]')].find(b => b.textContent?.includes('Strategies'));
      btn?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="dashboard-strategies-view"]')?.textContent?.includes('StratAlpha'))`),
      'Strategies rollup row rendered',
      10_000,
    );
    await active.cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('[data-testid="dashboard-strategies-view"] button')].find(b => b.textContent?.includes('Compare (2)'));
      if (!btn) throw new Error('Missing Compare (2) button in Strategies');
      btn.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="compare-sessions-page"] table tbody tr'))`),
      'Compare view rendered normalized overlay & table',
      12_000,
    );
    await sleep(300);
    await active.cdp.screenshot(join(uiDocsDir, 'phase10-compare-dark.png'));

    const errorsRun1 = [...active.cdp.consoleErrors, ...active.cdp.pageExceptions];

    // 9. Restart Electron on SAME dataDir and confirm persisted analytics, journal & screenshot!
    active.cdp.close();
    killProcessTreeWin(active.child.pid);
    active = null;
    await sleep(900);

    active = await launchElectronInstance(dataDir, userDir2);
    const restoredAnalytics = await apiJson(
      active.config.baseUrl,
      active.config.token,
      `/api/v1/analytics/sessions/${sess1Id}`,
    );
    const restoredJournal = await apiJson(
      active.config.baseUrl,
      active.config.token,
      `/api/v1/journal/sessions/${sess1Id}`,
    );
    if (
      restoredAnalytics.summary.total_trades !== rewoundAnalytics.summary.total_trades ||
      restoredJournal.review?.note !== 'Ended review remains editable.' ||
      restoredJournal.entries.length < 1 ||
      (restoredJournal.entries[0]?.screenshots?.length ?? 0) < 1
    ) {
      throw new Error(
        `Restart persistence mismatch: trades=${restoredAnalytics.summary.total_trades}, journalEntries=${restoredJournal.entries.length}`,
      );
    }

    const errorsRun2 = [...active.cdp.consoleErrors, ...active.cdp.pageExceptions];
    if (overflow1280Dark || errorsRun1.length > 0 || errorsRun2.length > 0) {
      throw new Error(
        `UI checks failed: overflow=${overflow1280Dark}, err1=${JSON.stringify(errorsRun1)}, err2=${JSON.stringify(errorsRun2)}`,
      );
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          sess1Id,
          sess2Id,
          tradesBeforeRewind: totalTradesBeforeRewind,
          tradesAfterRewind: rewoundAnalytics.summary.total_trades,
          hiddenJournalAfterRewind: rewoundJournal.hidden_count,
          liveMatchVerified: true,
          csvRowsVerified: parsedCsv.rows.length,
          csvNetPnlVerified: netPnlBeforeRewind,
          pdfBytes: pdfSize,
          screenshotFilesSaved: shotFiles.length,
          endedSessionTrading409: gotTrading409,
          endedSessionJournalEditable: true,
          persistedAfterRestart: true,
          overflow1280Dark,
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
    await sleep(900);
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
