import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    const { writeFileSync } = await import('node:fs');
    writeFileSync(filePath, Buffer.from(res.data, 'base64'));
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

async function setReactInput(cdp, selector, value) {
  await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Input not found: ' + ${JSON.stringify(selector)});
    const prev = el.value;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    if (el._valueTracker) el._valueTracker.setValue(prev);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function apiJson(baseUrl, token, path, method = 'GET', body = undefined) {
  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'X-Kandela-Token': token,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`${method} ${path} failed (${resp.status}): ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function setChartTheme(cdp, targetTheme) {
  const current = await cdp.eval(`document.documentElement.getAttribute('data-theme')`);
  if (current === targetTheme) return;
  const label = targetTheme === 'light' ? 'Switch to Light theme' : 'Switch to Dark theme';
  await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
  await waitUntil(
    () => cdp.eval(`Boolean(document.querySelector('[aria-label="${label}"]'))`),
    label,
    4_000,
  );
  await cdp.eval(`document.querySelector('[aria-label="${label}"]')?.click()`);
  await waitUntil(
    () => cdp.eval(`document.documentElement.getAttribute('data-theme') === ${JSON.stringify(targetTheme)}`),
    `data-theme === ${targetTheme}`,
    4_000,
  );
  await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
  await sleep(180);
}

async function seedRealXauusdAndSession(baseUrl, token, tmpBase) {
  if (!existsSync(realCsv2025)) {
    throw new Error(`Missing real XAUUSD 2025 CSV: ${realCsv2025}`);
  }

  // Extract real June 2025 HistData rows read-only (~30,000 1m bars) so import finishes in seconds
  const juneCsvPath = join(tmpBase, 'xauusd_real_june_2025.csv');
  const rawLines = readFileSync(realCsv2025, 'utf-8').split(/\r?\n/);
  const juneLines = rawLines.filter((line) => line.startsWith('202506'));
  if (juneLines.length < 1000) {
    throw new Error(`Expected >= 1000 real June 2025 rows, got ${juneLines.length}`);
  }
  writeFileSync(juneCsvPath, juneLines.join('\n') + '\n', 'utf-8');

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

  // Create rich session across June 2025 real XAUUSD data
  const created = await apiJson(baseUrl, token, '/api/v1/sessions', 'POST', {
    name: 'Phase 6A Live XAUUSD 2025',
    strategy_name: 'London Breakout',
    tags: ['phase-6a', 'xauusd'],
    symbol: 'XAUUSD',
    date_range_start_utc: '2025-06-02T00:00:00Z',
    date_range_end_utc: '2025-06-27T20:00:00Z',
    replay_start_utc: '2025-06-09T07:00:00Z',
    timeframe: '5m',
    starting_balance: '10000.00',
    currency: 'USD',
    leverage: 100,
    mode: 'hedging',
    spread: { type: 'fixed', amount: '0.25', unit: 'price' },
    commission: { type: 'fixed_per_lot', mode: 'per_lot_per_side', amount: '4.00' },
    margin_call: { enabled: true, level: '1.20' },
    stop_out: { enabled: true, level: '0.50' },
    risk: {
      max_open_positions: 10,
      max_daily_loss: '1200.00',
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

  // Execute 2 historical trades to populate History tab with real closed positions
  const q = await apiJson(baseUrl, token, `/api/v1/trading/quote?replay_id=${encodeURIComponent(repId)}&symbol=XAUUSD`);
  const buyRes = await apiJson(baseUrl, token, '/api/v1/trading/orders', 'POST', {
    replay_id: repId,
    symbol: 'XAUUSD',
    side: 'buy',
    order_type: 'market',
    volume: '0.20',
    tag: 'hist-win',
  });
  await apiJson(baseUrl, token, '/api/v1/replay/step', 'POST', {
    replay_id: repId,
    direction: 'forward',
    steps: 8,
  });
  const firstPos = buyRes.position_ids?.[0] ?? buyRes.state?.open_positions?.slice(-1)[0]?.id;
  if (firstPos) {
    await apiJson(baseUrl, token, `/api/v1/trading/positions/${firstPos}/close`, 'POST', {
      replay_id: repId,
    });
  }

  const sellRes = await apiJson(baseUrl, token, '/api/v1/trading/orders', 'POST', {
    replay_id: repId,
    symbol: 'XAUUSD',
    side: 'sell',
    order_type: 'market',
    volume: '0.15',
    tag: 'hist-2',
  });
  await apiJson(baseUrl, token, '/api/v1/replay/step', 'POST', {
    replay_id: repId,
    direction: 'forward',
    steps: 6,
  });
  const secondPos = sellRes.position_ids?.[0] ?? sellRes.state?.open_positions?.slice(-1)[0]?.id;
  if (secondPos) {
    await apiJson(baseUrl, token, `/api/v1/trading/positions/${secondPos}/close`, 'POST', {
      replay_id: repId,
    });
  }

  // Open 4 live positions + 2 pending limit orders (5th position placed right through UI OrderTicket!)
  const bid = Number(q.bid);
  for (let i = 0; i < 4; i += 1) {
    await apiJson(baseUrl, token, '/api/v1/trading/orders', 'POST', {
      replay_id: repId,
      symbol: 'XAUUSD',
      side: i % 2 === 0 ? 'buy' : 'sell',
      order_type: 'market',
      volume: '0.10',
      tag: `seed-${i + 1}`,
    });
  }
  await apiJson(baseUrl, token, '/api/v1/trading/orders', 'POST', {
    replay_id: repId,
    symbol: 'XAUUSD',
    side: 'buy',
    order_type: 'limit',
    volume: '0.10',
    price: (bid - 15).toFixed(2),
    tag: 'pullback-buy',
  });
  await apiJson(baseUrl, token, '/api/v1/trading/orders', 'POST', {
    replay_id: repId,
    symbol: 'XAUUSD',
    side: 'sell',
    order_type: 'limit',
    volume: '0.10',
    price: (bid + 15).toFixed(2),
    tag: 'fade-sell',
  });

  await apiJson(baseUrl, token, `/api/v1/sessions/${sid}/save`, 'POST');
  await apiJson(baseUrl, token, '/api/v1/sessions/close-active', 'POST');
  return sid;
}

async function run() {
  mkdirSync(uiDocsDir, { recursive: true });
  const beforeDark = join(uiDocsDir, 'phase5-chart-session-dark.png');
  const beforeLight = join(uiDocsDir, 'phase5-chart-session-light.png');
  if (existsSync(beforeDark)) copyFileSync(beforeDark, join(uiDocsDir, 'phase6a-before-dark.png'));
  if (existsSync(beforeLight)) copyFileSync(beforeLight, join(uiDocsDir, 'phase6a-before-light.png'));

  const tmpBase = mkdtempSync(join(tmpdir(), 'kandela-phase6a-'));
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
    const sid = await seedRealXauusdAndSession(config.baseUrl, config.token, tmpBase);

    // Reload Dashboard view cleanly -> open our seeded real XAUUSD 2025 session
    await cdp.eval(`document.querySelector('button[aria-label="System"]')?.click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.body?.innerText?.includes('Phase 6A Live XAUUSD 2025'))`),
      'Dashboard session card visible',
      15_000,
    );

    await cdp.eval(`(() => {
      const card = [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('Phase 6A Live XAUUSD 2025'));
      const btn = [...card.querySelectorAll('button')].find(b => b.textContent?.includes('Open'));
      btn?.click();
    })()`);

    await waitUntil(
      () =>
        cdp.eval(
          `Boolean(document.querySelector('[data-slot="trade-panel"]') && document.querySelector('[data-slot="session-header"]') && document.querySelector('.chart-canvas-host canvas') && !document.body.innerText.includes('Loading candles'))`,
        ),
      'Session workspace + TradePanel mounted',
      35_000,
    );

    // 1. Place 5th order directly via Order Ticket UI (verifying One-Click OFF confirmation modal + preview!)
    await setReactInput(cdp, 'input[aria-label="Lot size"]', '0.15');
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('.ticket-preview-card')?.textContent?.includes('Req. Margin'))`),
      'Order preview populated',
      10_000,
    );
    await cdp.eval(`document.querySelector('button[aria-label="Place Buy Order"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label*="Confirm"]'))`),
      'Confirm order modal appeared',
      6_000,
    );
    await cdp.eval(`(() => {
      const modal = document.querySelector('[role="dialog"][aria-label*="Confirm"]');
      const btn = [...modal.querySelectorAll('button')].find(b => b.textContent?.includes('Confirm'));
      btn?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`document.body.innerText.includes('Positions (5)') || document.querySelectorAll('.mini-pos-row').length >= 5`),
      '5th open position reflected in UI',
      10_000,
    );
    await sleep(300);

    // 2. Check overflow at 1280x800 and 1100x650
    const overflow1280 = await cdp.eval(
      `document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`,
    );
    await cdp.screenshot(join(uiDocsDir, 'phase6a-panel-dark.png'));

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1100,
      height: 650,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(200);
    const overflow1100 = await cdp.eval(
      `document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`,
    );
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(200);

    // Light theme panel screenshot
    await setChartTheme(cdp, 'light');
    await cdp.screenshot(join(uiDocsDir, 'phase6a-panel-light.png'));

    // Back to dark for Dock tab cycle (Dark -> Light on all 4 tabs!)
    await setChartTheme(cdp, 'dark');

    // Open Bottom Dock via View all in mini positions list (or StatusBar Trading Panel button)
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.toLowerCase().includes('view all'))
        || [...document.querySelectorAll('footer button')].find(b => b.textContent?.includes('Trading Panel'));
      btn?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-slot="bottom-dock"]'))`),
      'BottomDock opened',
      5_000,
    );

    const dockTabs = ['positions', 'orders', 'history', 'account'];
    for (const tabKey of dockTabs) {
      const tabLabel = tabKey[0].toUpperCase() + tabKey.slice(1);
      await cdp.eval(`(() => {
        const t = [...document.querySelectorAll('[role="tab"]')].find(el => el.textContent?.startsWith(${JSON.stringify(tabLabel)}));
        t?.click();
      })()`);
      await setChartTheme(cdp, 'dark');
      await sleep(220);
      await cdp.screenshot(join(uiDocsDir, `phase6a-dock-${tabKey}-dark.png`));

      await setChartTheme(cdp, 'light');
      await sleep(220);
      await cdp.screenshot(join(uiDocsDir, `phase6a-dock-${tabKey}-light.png`));
    }
    await setChartTheme(cdp, 'dark');

    // 3. Test Order Cancel in Orders tab & Inline SL Modify in Positions tab
    await cdp.eval(`(() => {
      const t = [...document.querySelectorAll('[role="tab"]')].find(el => el.textContent?.startsWith('Orders'));
      t?.click();
    })()`);
    await sleep(150);
    await cdp.eval(`(() => {
      const btn = document.querySelector('[data-slot="bottom-dock"] tbody button.btn-sell-soft');
      btn?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`document.body.innerText.includes('Orders (1)')`),
      'Pending order cancelled via UI',
      8_000,
    );

    // 4. Modify inline SL in Positions tab + play at 60 bars/s with 5 open positions and measure step-to-paint UI latencies!
    await cdp.eval(`(() => {
      const t = [...document.querySelectorAll('[role="tab"]')].find(el => el.textContent?.startsWith('Positions'));
      t?.click();
    })()`);
    await sleep(150);
    await cdp.eval(`(() => {
      const slEditBtn = document.querySelector('[data-slot="bottom-dock"] button[title*="Edit Stop Loss"]');
      slEditBtn?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-slot="bottom-dock"] input[aria-label^="Edit SL"]'))`),
      'Inline SL edit input opened',
      5_000,
    );
    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-slot="bottom-dock"] input[aria-label^="Edit SL"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '1.00');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(350);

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
      let lastChange = performance.now();
      const obs = new MutationObserver(() => {
        const tObs = performance.now();
        requestAnimationFrame(() => {
          const dt = performance.now() - tObs;
          paintDeltas.push(Math.round(dt * 100) / 100);
        });
        lastChange = tObs;
      });
      if (clock) {
        obs.observe(clock, { childList: true, characterData: true, subtree: true });
      }

      document.querySelector('button[aria-label="Play replay"]')?.click();
      await new Promise(r => setTimeout(r, 2200));
      document.querySelector('button[aria-label="Pause replay"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      obs.disconnect();

      const sorted = [...paintDeltas].sort((a, b) => a - b);
      return {
        samples: sorted.length,
        medianMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0,
        p95Ms: sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0,
        maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
      };
    })()`);

    // 5. Option A Rewind while positions open -> confirm clock & toast / state update cleanly
    const clockBeforeRewind = await cdp.eval(
      `document.querySelector('[data-testid="replay-clock"]')?.textContent ?? ''`,
    );
    await cdp.eval(`document.querySelector('button[aria-label="Step back 1"]')?.click()`);
    await waitUntil(
      async () => {
        const nowText = await cdp.eval(
          `document.querySelector('[data-testid="replay-clock"]')?.textContent ?? ''`,
        );
        return nowText !== '' && nowText !== clockBeforeRewind;
      },
      'Rewind stepped back cleanly',
      10_000,
    );

    // 6. Close & Reopen persistence verification (ticket_prefs last_lot === '0.15')
    await cdp.eval(`document.querySelector('button[aria-label="Session menu"]')?.click()`);
    await sleep(100);
    await cdp.eval(`(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')];
      items.find(i => i.textContent?.includes('Back to Dashboard'))?.click();
    })()`);
    await waitUntil(
      () =>
        cdp.eval(
          `Boolean([...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('Phase 6A Live XAUUSD 2025')))`,
        ),
      'Returned to Dashboard cleanly',
      15_000,
    );

    await cdp.eval(`(() => {
      const card = [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('Phase 6A Live XAUUSD 2025'));
      const btn = [...card.querySelectorAll('button')].find(b => b.textContent?.includes('Open'));
      btn?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`document.querySelector('input[aria-label="Lot size"]')?.value === '0.15'`),
      'Session ticket_prefs restored last_lot = 0.15 after reopen',
      15_000,
    );

    const errors = [...cdp.consoleErrors, ...cdp.pageExceptions];
    if (overflow1280 || overflow1100 || errors.length > 0) {
      throw new Error(
        `Electron UI verification failed: overflow1280=${overflow1280}, overflow1100=${overflow1100}, errors=${JSON.stringify(errors)}`,
      );
    }
    if (stepStats.medianMs >= 50 || stepStats.p95Ms >= 50) {
      throw new Error(`60 bars/s step-to-paint exceeded 50ms budget: ${JSON.stringify(stepStats)}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          sessionId: sid,
          overflow1280,
          overflow1100,
          stepToPaintAt60BarsPerSec: stepStats,
          restoredTicketLot: '0.15',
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
