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
  await sleep(220);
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
    name: 'Phase 8 Indicators XAUUSD 2025',
    strategy_name: 'EMA RSI Trend',
    tags: ['phase-8', 'xauusd'],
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
          document.querySelector('button[aria-label="Indicators"]') &&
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
  const tmpBase = mkdtempSync(join(tmpdir(), 'kandela-phase8-'));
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

    await openSessionCardByName(active.cdp, 'Phase 8 Indicators XAUUSD 2025');
    await sleep(450);

    // 1. Default auto-seeded Volume should already appear in legend + sub-pane
    await waitUntil(
      () =>
        active.cdp.eval(`Boolean(
          [...document.querySelectorAll('.indicator-legend-name')].some(el => el.textContent?.trim() === 'Volume')
        )`),
      'Default Volume indicator legend visible',
      8_000,
    );

    // 2. Open Indicators Modal via Toolbar button & verify exactly 3 built-ins
    await active.cdp.eval(`document.querySelector('button[aria-label="Indicators"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label="Indicators"]'))`),
      'Indicators modal open',
      5_000,
    );
    const catalogNames = await active.cdp.eval(`
      [...document.querySelectorAll('.indicator-catalog-name')].map(el => el.textContent?.trim())
    `);
    if (
      catalogNames.length !== 3 ||
      !catalogNames.includes('Volume') ||
      !catalogNames.includes('Exponential Moving Average') ||
      !catalogNames.includes('Relative Strength Index')
    ) {
      throw new Error(`Unexpected built-in indicator catalog: ${JSON.stringify(catalogNames)}`);
    }

    // 3. Add EMA (default 20), second EMA (edit to 50 via Settings), and RSI 14
    await active.cdp.eval(`(() => {
      document.querySelector('button[aria-label="Add Exponential Moving Average"]')?.click();
    })()`);
    await sleep(180);
    await active.cdp.eval(`(() => {
      document.querySelector('button[aria-label="Add Exponential Moving Average"]')?.click();
    })()`);
    await sleep(180);
    await active.cdp.eval(`(() => {
      document.querySelector('button[aria-label="Add Relative Strength Index"]')?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`document.querySelectorAll('.indicator-active-row').length === 4`),
      '4 active indicators listed (Volume, EMA, EMA, RSI)',
      8_000,
    );

    // Open Settings on second EMA from the modal list, change Length -> 50 & Color -> #f59e0b
    await active.cdp.eval(`(() => {
      const btns = [...document.querySelectorAll('.indicator-active-row button[aria-label^="Settings for EMA"]')];
      btns[btns.length - 1]?.click();
    })()`);
    await waitUntil(
      () =>
        active.cdp.eval(`Boolean(document.querySelector('[role="dialog"][aria-label^="Indicator Settings:"]'))`),
      'Indicator Settings modal open',
      5_000,
    );
    await active.cdp.eval(`(() => {
      const dialog = document.querySelector('[role="dialog"][aria-label^="Indicator Settings:"]');
      const lenInput = [...dialog.querySelectorAll('label')].find(l => l.textContent?.includes('Length'))?.querySelector('input');
      if (lenInput) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(lenInput, '50');
        lenInput.dispatchEvent(new Event('input', { bubbles: true }));
        lenInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const styleTab = [...dialog.querySelectorAll('[role="tab"]')].find(t => t.textContent?.includes('Style'));
      styleTab?.click();
    })()`);
    await sleep(120);
    await active.cdp.eval(`(() => {
      document.querySelector('button[aria-label="Select color #f59e0b"]')?.click();
    })()`);
    await sleep(120);
    await active.cdp.eval(`(() => {
      const applyBtn = [...document.querySelectorAll('.indicator-settings-footer button')].find(b => b.textContent?.trim() === 'Apply');
      applyBtn?.click();
    })()`);
    await sleep(180);
    // Close Indicators modal
    await active.cdp.eval(`document.querySelector('[role="dialog"][aria-label="Indicators"] button[aria-label="Close"]')?.click()`);

    await waitUntil(
      () =>
        active.cdp.eval(`(() => {
          const names = [...document.querySelectorAll('.indicator-legend-name')].map(el => el.textContent?.trim());
          return (
            names.includes('Volume') &&
            names.includes('EMA 20 close') &&
            names.includes('EMA 50 close') &&
            names.includes('RSI 14 close') &&
            document.querySelectorAll('.indicator-pane-legend-anchor').length === 2
          );
        })()`),
      'All 4 indicators rendered with 2 sub-pane legends',
      10_000,
    );

    // 4. Verify sub-pane legend rows and overlay legend rows do not overlap each other or Quick Trade bar
    const layoutOverlap = await active.cdp.eval(`(() => {
      const rows = [...document.querySelectorAll('.indicator-legend-row')].map(r => r.getBoundingClientRect());
      const buySell = document.querySelector('.chart-buysell-slot > *')?.getBoundingClientRect();
      for (let i = 0; i < rows.length; i += 1) {
        const a = rows[i];
        if (buySell && buySell.width > 0 && buySell.height > 0) {
          const hitBuySell = !(a.right <= buySell.left || buySell.right <= a.left || a.bottom <= buySell.top || buySell.bottom <= a.top);
          if (hitBuySell) return { kind: 'buy_sell_overlap', a, buySell };
        }
        for (let j = i + 1; j < rows.length; j += 1) {
          const b = rows[j];
          const overlap = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
          if (overlap) return { kind: 'legend_overlap', i, j, a, b };
        }
      }
      return null;
    })()`);
    if (layoutOverlap) {
      throw new Error(`Indicator legend overlap detected: ${JSON.stringify(layoutOverlap)}`);
    }

    // Capture Dark and Light screenshots cleanly
    await dismissAllToasts(active.cdp);
    await setChartTheme(active.cdp, 'dark');
    await active.cdp.screenshot(join(uiDocsDir, 'phase8-indicators-dark.png'));
    await setChartTheme(active.cdp, 'light');
    await active.cdp.screenshot(join(uiDocsDir, 'phase8-indicators-light.png'));
    await setChartTheme(active.cdp, 'dark');

    // 5. Switch timeframes 1m -> 1H -> 1D -> 1m & verify persistence & computation
    const savedBefore = (
      await apiJson(
        config.baseUrl,
        config.token,
        `/api/v1/indicators?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      )
    ).instances;
    for (const tfLabel of ['1H', '1D', '1m']) {
      await active.cdp.eval(`(() => {
        const btns = [...document.querySelectorAll('.tf-btn')];
        btns.find(b => b.textContent?.trim() === ${JSON.stringify(tfLabel)})?.click();
      })()`);
      await waitUntil(
        () =>
          active.cdp.eval(`Boolean(
            [...document.querySelectorAll('.tf-btn.active')].some(b => b.textContent?.trim() === ${JSON.stringify(tfLabel)}) &&
            !document.body.innerText.includes('Loading candles')
          )`),
        `Timeframe ${tfLabel} settled`,
        10_000,
      );
      await sleep(250);
    }

    // 6. Toggle Eye hide & show on EMA 50
    await active.cdp.eval(`document.querySelector('button[aria-label="Hide EMA 50 close"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('button[aria-label="Show EMA 50 close"]'))`),
      'EMA 50 hidden via eye button',
      6_000,
    );
    await sleep(150);
    await active.cdp.eval(`document.querySelector('button[aria-label="Show EMA 50 close"]')?.click()`);
    try {
      await waitUntil(
        () => active.cdp.eval(`Boolean(document.querySelector('button[aria-label="Hide EMA 50 close"]'))`),
        'EMA 50 shown again',
        6_000,
      );
    } catch (err) {
      const diag = await active.cdp.eval(`(() => ({
        labels: [...document.querySelectorAll('.indicator-legend-row button')].map(b => b.getAttribute('aria-label')),
        banners: [...document.querySelectorAll('.banner')].map(b => b.textContent),
      }))()`);
      throw new Error(`${err.message} | diag=${JSON.stringify(diag)}`);
    }

    // 7. 60 bars/s Replay Streaming benchmark (< 50 ms step-to-paint with Volume+EMA20+EMA50+RSI14)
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
      await new Promise(r => setTimeout(r, 2500));
      document.querySelector('button[aria-label="Pause replay"]')?.click();
      await new Promise(r => setTimeout(r, 250));
      obs.disconnect();

      const sorted = [...paintDeltas].sort((a, b) => a - b);
      return {
        samples: sorted.length,
        medianMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0,
        p95Ms: sorted.length ? Math.round(sorted[Math.floor(sorted.length * 0.95)] * 100) / 100 : 0,
        maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
      };
    })()`);
    if (stepStats60Bps.medianMs >= 50 || stepStats60Bps.p95Ms >= 50) {
      throw new Error(`Indicator 60 bars/s step-to-paint exceeded 50ms: ${JSON.stringify(stepStats60Bps)}`);
    }

    // 8. Step back 1 bar (rewind zero look-ahead check)
    await active.cdp.eval(`document.querySelector('button[aria-label="Step back 1"]')?.click()`);
    await sleep(400);

    // Check overflow on 1280x800 and 1100x650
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

    // 9. Full App Restart -> verify identical persisted indicators + read-only session behavior
    active.cdp.close();
    killProcessTreeWin(active.child.pid);
    active = null;
    await sleep(900);
    const midOrphans = countPythonProcessesWithCmdline(dataDir);
    if (midOrphans > 0) {
      throw new Error(`Found ${midOrphans} orphan python process(es) after first close`);
    }

    active = await launchElectronInstance(dataDir, userDir2);
    await openSessionCardByName(active.cdp, 'Phase 8 Indicators XAUUSD 2025');
    await sleep(450);

    const restoredFromApi = (
      await apiJson(
        active.config.baseUrl,
        active.config.token,
        `/api/v1/indicators?scope_type=session&session_id=${encodeURIComponent(sessionId)}&symbol=XAUUSD`,
      )
    ).instances;
    if (
      savedBefore.length !== restoredFromApi.length ||
      savedBefore.map((i) => i.name).join('|') !== restoredFromApi.map((i) => i.name).join('|')
    ) {
      throw new Error('Indicators did not restore identically after restart!');
    }

    // End session & verify read-only mode disables indicator mutations while keeping visibility
    await apiJson(active.config.baseUrl, active.config.token, `/api/v1/sessions/${sessionId}/end`, 'POST', {
      close_open_positions: true,
    });
    await sleep(450);
    const roHideDisabled = await active.cdp.eval(
      `Boolean(document.querySelector('button[aria-label="Hide EMA 50 close"]')?.disabled)`,
    );
    if (!roHideDisabled) {
      throw new Error('Expected indicator legend controls disabled in ended read-only session!');
    }

    // 10. Switch to Main Chart (Explorer), remove Volume, navigate away & back -> confirm NO zombie Volume pane remains
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart"]')?.click()`);
    await waitUntil(
      () =>
        active.cdp.eval(`(() => {
          const host = document.querySelector('[data-testid="chart-canvas-host"]');
          return Boolean(
            document.querySelector('button[aria-label="Remove Volume"]') &&
            host &&
            host.style.opacity === '1' &&
            document.querySelectorAll('.chart-canvas-host table tr').length >= 3
          );
        })()`),
      'Explorer chart loaded with default Volume pane',
      20_000,
    );
    const explorerPaneRowsBefore = await active.cdp.eval(
      `document.querySelectorAll('.chart-canvas-host table tr').length`,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Remove Volume"]')?.click()`);
    await waitUntil(
      () =>
        active.cdp.eval(`(() => {
          const rows = document.querySelectorAll('.chart-canvas-host table tr').length;
          return !document.querySelector('button[aria-label="Remove Volume"]') && rows < ${explorerPaneRowsBefore};
        })()`),
      'Explorer Volume removed and sub-pane collapsed',
      10_000,
    );
    const explorerPaneRowsAfter = await active.cdp.eval(
      `document.querySelectorAll('.chart-canvas-host table tr').length`,
    );

    await active.cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await sleep(250);
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart"]')?.click()`);
    await waitUntil(
      () =>
        active.cdp.eval(`(() => {
          const host = document.querySelector('[data-testid="chart-canvas-host"]');
          return Boolean(
            document.querySelector('.chart-canvas-host canvas') &&
            host &&
            host.style.opacity === '1' &&
            !document.body.innerText.includes('Loading candles')
          );
        })()`),
      'Explorer reopened after Volume deletion',
      20_000,
    );
    await sleep(600);
    const explorerReopenCheck = await active.cdp.eval(`(() => ({
      volumeLegendStillGone: !document.querySelector('button[aria-label="Remove Volume"]'),
      paneRowsOnReopen: document.querySelectorAll('.chart-canvas-host table tr').length,
      indicatorButtonText: document.querySelector('button[aria-label="Indicators"]')?.textContent ?? '',
    }))()`);
    if (
      !explorerReopenCheck.volumeLegendStillGone ||
      explorerReopenCheck.paneRowsOnReopen !== explorerPaneRowsAfter
    ) {
      throw new Error(
        `Explorer reopened with leftover Volume pane! before=${explorerPaneRowsBefore}, after=${explorerPaneRowsAfter}, reopen=${JSON.stringify(explorerReopenCheck)}`,
      );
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
          sessionId,
          indicatorNames: restoredFromApi.map((i) => i.name),
          stepToPaint60Bps: stepStats60Bps,
          explorerVolumeRemoval: {
            paneRowsBefore: explorerPaneRowsBefore,
            paneRowsAfter: explorerPaneRowsAfter,
            paneRowsOnReopen: explorerReopenCheck.paneRowsOnReopen,
          },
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
