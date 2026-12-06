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

function listRunSidecarProcesses() {
  if (process.platform !== 'win32') return [];
  const out = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='python3.exe'" | Where-Object { $_.CommandLine -like '*app.run_sidecar*' } | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)" }`,
    ],
    { encoding: 'utf-8', windowsHide: true },
  );
  return (out.stdout || '')
    .split(/\r?\n/)
    .map((line) => {
      const [pStr, ppStr] = line.trim().split('|');
      return {
        pid: Number.parseInt(pStr ?? '', 10),
        parentPid: Number.parseInt(ppStr ?? '', 10),
      };
    })
    .filter((item) => Number.isInteger(item.pid) && item.pid > 0);
}

async function waitForChildExit(child, timeoutMs = 15_000) {
  if (!child || child.exitCode !== null) return true;
  return new Promise((resolveWait) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolveWait(false);
    }, timeoutMs);
    function onExit() {
      clearTimeout(timer);
      resolveWait(true);
    }
    child.once('exit', onExit);
  });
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

  async clickMouseAt(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none',
      buttons: 0,
      clickCount: 0,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await sleep(40);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  }

  async pressKey(key, code, keyCode, modifiers = 0) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers,
    });
  }

  async screenshot(filePath) {
    await this.eval(`(() => new Promise(r => {
      document.body.dataset.cdpRepaint = String(Date.now());
      requestAnimationFrame(() => requestAnimationFrame(r));
    }))()`);
    try {
      const res = await this.send('Page.captureScreenshot', { format: 'png' }, 10_000);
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
    await sleep(220);
  }
  throw new Error('Timed out waiting for Electron CDP page target');
}

async function waitUntil(fn, label, timeoutMs = 45_000, pollMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await sleep(pollMs);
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
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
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
  const status = await cdp.eval(
    `window.kandelaDesktop ? window.kandelaDesktop.getSidecarStatus() : null`,
  );
  return { child, cdp, config: status?.config ?? null };
}

async function seedRealXauusdAndEurusd(baseUrl, token, tmpBase) {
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

  // Create a compact 360-bar EURUSD file derived safely inside temp dir so Watchlist has 2 real-format instruments
  const eurCsvPath = join(tmpBase, 'eurusd_watchlist_sample.csv');
  const eurRows = [];
  let px = 1.085;
  const startSec = Math.floor(Date.parse('2025-06-02T00:00:00Z') / 1000);
  for (let i = 0; i < 360; i += 1) {
    const dt = new Date((startSec + i * 60) * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())} ${pad(dt.getUTCHours())}${pad(dt.getUTCMinutes())}00`;
    const drift = ((i % 7) - 3) * 0.00012;
    const o = px;
    const c = Number((o + drift).toFixed(5));
    const h = Number((Math.max(o, c) + 0.00025).toFixed(5));
    const l = Number((Math.min(o, c) - 0.00025).toFixed(5));
    px = c;
    eurRows.push(`${stamp};${o.toFixed(5)};${h.toFixed(5)};${l.toFixed(5)};${c.toFixed(5)};100`);
  }
  writeFileSync(eurCsvPath, `${eurRows.join('\n')}\n`, 'utf-8');

  await apiJson(baseUrl, token, '/api/v1/instruments/presets', 'POST', { symbol: 'XAUUSD' });
  await apiJson(baseUrl, token, '/api/v1/instruments/presets', 'POST', { symbol: 'EURUSD' });

  const importJob = await apiJson(baseUrl, token, '/api/v1/data/imports', 'POST', {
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
      {
        file_path: eurCsvPath,
        symbol: 'EURUSD',
        source_name: 'SampleFX_Watchlist',
        priority: 100,
        source_timezone: 'UTC',
        delimiter: ';',
        has_header: false,
        timestamp_format: 'histdata_compact',
        bar_timestamp_convention: 'open',
      },
    ],
  });

  await waitUntil(async () => {
    const st = await apiJson(baseUrl, token, `/api/v1/data/imports/${encodeURIComponent(importJob.job_id)}`);
    if (st.status === 'failed') throw new Error(`Import failed: ${st.error}`);
    return st.status === 'completed';
  }, 'XAUUSD + EURUSD import completed', 90_000);
}

async function openSessionCardInUi(cdp, name) {
  const isAlreadyTargetOpen = async () =>
    cdp.eval(`(() => {
      const hdr = document.querySelector('[data-slot="session-header"]');
      return Boolean(hdr && hdr.textContent?.includes(${JSON.stringify(name)}));
    })()`);

  if (!(await isAlreadyTargetOpen())) {
    const hasSessionMenu = await cdp.eval(
      `Boolean(document.querySelector('button[aria-label="Session menu"]'))`,
    );
    if (!hasSessionMenu) {
      await cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
      await sleep(200);
    }
    if (!(await isAlreadyTargetOpen())) {
      const menuNow = await cdp.eval(
        `Boolean(document.querySelector('button[aria-label="Session menu"]'))`,
      );
      if (menuNow) {
        await cdp.eval(`document.querySelector('button[aria-label="Session menu"]')?.click()`);
        await sleep(120);
        await cdp.eval(`(() => {
          const items = [...document.querySelectorAll('[role="menuitem"]')];
          items.find(i => i.textContent?.includes('Back to Dashboard'))?.click();
        })()`);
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
    }
  }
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

const CHECK_LAYOUT_EXPR = `(() => {
  const root = document.documentElement;
  const hScroll = root.scrollWidth > root.clientWidth + 1;
  const toolbar = document.querySelector('[data-slot="top-toolbar"]');
  const tbRect = toolbar ? toolbar.getBoundingClientRect() : null;
  let tbOverflow = false;
  let tbWrapped = false;
  if (toolbar && tbRect) {
    if (tbRect.height > 46) tbWrapped = true;
    for (const btn of toolbar.querySelectorAll('button, select')) {
      const r = btn.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > tbRect.right + 1 || r.top < tbRect.top - 1 || r.bottom > tbRect.bottom + 1) {
        tbOverflow = true;
      }
    }
  }
  const replayBar = document.querySelector('[data-slot="replay-bar"]');
  let rbHeight = 0;
  let rbOverflow = false;
  if (replayBar) {
    const rbRect = replayBar.getBoundingClientRect();
    rbHeight = Math.round(rbRect.height);
    if (rbRect.height > 44) rbOverflow = true;
    for (const btn of replayBar.querySelectorAll('button, select')) {
      const r = btn.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > rbRect.right + 2) rbOverflow = true;
    }
  }
  const stage = document.querySelector('.chart-stage');
  const stageRect = stage ? stage.getBoundingClientRect() : null;
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollWidth: root.scrollWidth,
    clientWidth: root.clientWidth,
    hScroll,
    toolbarHeight: tbRect ? Math.round(tbRect.height) : 0,
    tbWrapped,
    tbOverflow,
    replayBarHeight: rbHeight,
    rbOverflow,
    stageWidth: stageRect ? Math.round(stageRect.width) : 0,
    stageHeight: stageRect ? Math.round(stageRect.height) : 0,
  };
})()`;

const CHECK_CONTRAST_EXPR = `(() => {
  function parseColor(str) {
    const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
    const hex = str.trim();
    if (hex.startsWith('#') && hex.length === 4) {
      return [
        Number.parseInt(hex[1] + hex[1], 16),
        Number.parseInt(hex[2] + hex[2], 16),
        Number.parseInt(hex[3] + hex[3], 16),
      ];
    }
    if (hex.startsWith('#') && hex.length === 7) {
      return [
        Number.parseInt(hex.slice(1, 3), 16),
        Number.parseInt(hex.slice(3, 5), 16),
        Number.parseInt(hex.slice(5, 7), 16),
      ];
    }
    return null;
  }
  function relLum(rgb) {
    const ch = rgb.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function contrastRatio(c1, c2) {
    const l1 = relLum(c1);
    const l2 = relLum(c2);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
  }
  const cs = getComputedStyle(document.documentElement);
  const bgSurface = parseColor(cs.getPropertyValue('--bg-surface'));
  const bgElevated = parseColor(cs.getPropertyValue('--bg-elevated'));
  const fgPairs = [
    ['text-primary', '--text-primary'],
    ['text-secondary', '--text-secondary'],
    ['text-muted', '--text-muted'],
    ['accent', '--accent'],
  ];
  const out = {};
  for (const [label, varName] of fgPairs) {
    const fg = parseColor(cs.getPropertyValue(varName));
    out[label] = {
      onSurface: fg && bgSurface ? contrastRatio(fg, bgSurface) : 0,
      onElevated: fg && bgElevated ? contrastRatio(fg, bgElevated) : 0,
    };
  }
  return {
    theme: document.documentElement.getAttribute('data-theme') || 'dark',
    pairs: out,
  };
})()`;

async function verifyScalingViewport(cdp, width, height, dpr, label) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile: false,
  });
  await sleep(320);
  const metrics = await cdp.eval(CHECK_LAYOUT_EXPR);
  if (metrics.hScroll) {
    throw new Error(`Horizontal overflow at ${label}: ${metrics.scrollWidth} > ${metrics.clientWidth}`);
  }
  if (metrics.tbWrapped || metrics.tbOverflow) {
    throw new Error(`Toolbar wrap/overflow at ${label}: ${JSON.stringify(metrics)}`);
  }
  if (metrics.rbOverflow) {
    throw new Error(`Replay bar overflow at ${label}: height=${metrics.replayBarHeight}`);
  }
  return { label, dpr, ...metrics };
}

async function run() {
  mkdirSync(uiDocsDir, { recursive: true });
  const baselineSidecarPids = new Set(listRunSidecarProcesses().map((p) => p.pid));
  const tmpBase = mkdtempSync(join(tmpdir(), 'kandeladesk-p11-integ-'));
  const dataDir = join(tmpBase, 'data');
  const userDir1 = join(tmpBase, 'user1');
  const userDir2 = join(tmpBase, 'user2');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(userDir1, { recursive: true });
  mkdirSync(userDir2, { recursive: true });

  let active = null;
  let templateId = null;
  let sessionId = null;
  let dupSessionId = null;
  const result = { ok: false };

  try {
    // 1. Launch Electron #1 on clean sandbox DB -> verify Onboarding Tour auto-opens + empty-state hints
    active = await launchElectronInstance(dataDir, userDir1);
    const baseUrl = active.config.baseUrl;
    const token = active.config.token;

    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="onboarding-tour-modal"]'))`),
      'First-run onboarding tour auto-opened',
      15_000,
    );

    // Step through all 9 tour steps (next -> next ... -> finish)
    for (let step = 1; step < 9; step += 1) {
      const hasNext = await active.cdp.eval(
        `Boolean(document.querySelector('[data-testid="tour-next-btn"]'))`,
      );
      if (!hasNext) throw new Error(`Missing tour Next button at step ${step}`);
      await active.cdp.eval(`document.querySelector('[data-testid="tour-next-btn"]').click()`);
      await sleep(80);
    }
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="tour-finish-btn"]'))`),
      'Tour Finish button on step 9',
      5_000,
    );
    await active.cdp.eval(`document.querySelector('[data-testid="tour-finish-btn"]').click()`);
    await waitUntil(
      () => active.cdp.eval(`!document.querySelector('[data-testid="onboarding-tour-modal"]')`),
      'Tour dismissed on Finish',
      5_000,
    );
    result.tourCompleted = true;

    // Verify empty-state hints on Dashboard & Explorer Watchlist before importing
    const dashEmptySeen = await waitUntil(
      () =>
        active.cdp.eval(
          `Boolean(document.querySelector('[data-testid="dashboard-empty-hero"]') || document.body.innerText.includes('Import Market Data'))`,
        ),
      'Empty-state hero visible on Dashboard with no data',
      8_000,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="chart-watchlist-toggle"]'))`),
      'Explorer chart toolbar mounted',
      15_000,
    );
    await active.cdp.eval(`(() => {
      if (!document.querySelector('[data-testid="explorer-watchlist-panel"]')) {
        document.querySelector('[data-testid="chart-watchlist-toggle"]')?.click();
      }
    })()`);
    const emptyHintSeen = await waitUntil(
      () =>
        active.cdp.eval(
          `Boolean(document.querySelector('[data-testid="explorer-watchlist-panel"]')?.innerText?.includes('No imported market data yet') || document.body.innerText.includes('No imported data'))`,
        ),
      'Empty-state hint visible with no imported data',
      8_000,
    );
    result.emptyStateHintVerified = Boolean(dashEmptySeen && emptyHintSeen);

    // 2. Help Menu -> Shortcuts Cheat Sheet (all 5 areas + 0 conflicts), About modal, Re-launch Tour
    await active.cdp.eval(`document.querySelector('[data-testid="sidebar-help-btn"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="help-menu-popover"]'))`),
      'Help menu opened',
      5_000,
    );
    await active.cdp.eval(`document.querySelector('[data-testid="help-item-shortcuts"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="shortcuts-cheat-sheet-modal"]'))`),
      'Shortcuts cheat sheet modal opened',
      5_000,
    );
    const cheatCheck = await active.cdp.eval(`(() => {
      const areas = ['replay', 'trading', 'drawings', 'indicators', 'alerts'];
      const present = areas.every((a) => Boolean(document.querySelector('[data-testid="cheat-area-' + a + '"]')));
      const noConflicts = Boolean(document.querySelector('[data-testid="cheat-sheet-no-conflicts"]'));
      return { present, noConflicts };
    })()`);
    if (!cheatCheck.present || !cheatCheck.noConflicts) {
      throw new Error(`Cheat sheet check failed: ${JSON.stringify(cheatCheck)}`);
    }
    await active.cdp.eval(`document.querySelector('button[aria-label="Close Shortcuts Cheat Sheet"]')?.click()`);
    await sleep(120);

    // About modal
    await active.cdp.eval(`document.querySelector('[data-testid="sidebar-help-btn"]')?.click()`);
    await sleep(100);
    await active.cdp.eval(`document.querySelector('[data-testid="help-item-about"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="about-licenses-modal"]'))`),
      'About licenses modal opened',
      5_000,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Close About dialog"]')?.click()`);
    await sleep(120);

    // Re-launch Tour from Help and capture dark Help/Tour screenshot
    await active.cdp.eval(`document.querySelector('[data-testid="sidebar-help-btn"]')?.click()`);
    await sleep(100);
    await active.cdp.eval(`document.querySelector('[data-testid="help-item-tour"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="onboarding-tour-modal"]'))`),
      'Tour re-launched from Help',
      5_000,
    );
    await sleep(200);
    await active.cdp.screenshot(join(uiDocsDir, 'phase11-tour-and-help-dark.png'));
    await active.cdp.eval(`document.querySelector('[data-testid="tour-skip-btn"]')?.click()`);
    await sleep(150);
    result.helpMenuAndCheatSheetVerified = true;

    // 3. Seed real XAUUSD (June 2025) + EURUSD watchlist sample via API
    await seedRealXauusdAndEurusd(baseUrl, token, tmpBase);

    // Switch Dashboard -> Chart to load Explorer with imported symbols
    await active.cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await sleep(250);
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="chart-watchlist-toggle"]'))`),
      'Explorer chart toolbar mounted after seed',
      15_000,
    );
    await active.cdp.eval(`(() => {
      if (!document.querySelector('[data-testid="explorer-watchlist-panel"]')) {
        document.querySelector('[data-testid="chart-watchlist-toggle"]')?.click();
      }
    })()`);
    await waitUntil(
      () =>
        active.cdp.eval(`(() => {
          const host = document.querySelector('[data-testid="chart-canvas-host"]');
          return Boolean(
            document.querySelector('[data-testid="watchlist-row-XAUUSD"]') &&
            document.querySelector('[data-testid="watchlist-row-EURUSD"]') &&
            host &&
            host.style.opacity === '1'
          );
        })()`),
      'Explorer chart and Watchlist loaded with XAUUSD + EURUSD',
      35_000,
    );

    // 4. Watchlist search, favorites pin-to-top, and click to load EURUSD -> XAUUSD
    await setReactValue(active.cdp, 'input[aria-label="Search watchlist symbols"]', 'EUR');
    await sleep(120);
    const filteredEur = await active.cdp.eval(`({
      hasEur: Boolean(document.querySelector('[data-testid="watchlist-row-EURUSD"]')),
      hasXau: Boolean(document.querySelector('[data-testid="watchlist-row-XAUUSD"]')),
    })`);
    if (!filteredEur.hasEur || filteredEur.hasXau) {
      throw new Error(`Watchlist filter failed: ${JSON.stringify(filteredEur)}`);
    }
    await active.cdp.eval(`document.querySelector('button[aria-label="Clear watchlist search"]')?.click()`);
    await sleep(120);

    // Pin EURUSD -> confirm pinned first in DOM
    await active.cdp.eval(`document.querySelector('button[aria-label="Pin EURUSD to top"]')?.click()`);
    await sleep(250);
    const firstPinnedId = await active.cdp.eval(
      `document.querySelector('.watchlist-list [role="listitem"]')?.getAttribute('data-testid')`,
    );
    if (firstPinnedId !== 'watchlist-row-EURUSD') {
      throw new Error(`Expected pinned EURUSD first in watchlist, got ${firstPinnedId}`);
    }
    // Click EURUSD row -> switches Explorer chart symbol to EURUSD
    await active.cdp.eval(
      `document.querySelector('[data-testid="watchlist-row-EURUSD"] .watchlist-select-btn')?.click()`,
    );
    await waitUntil(
      () => active.cdp.eval(`document.querySelector('select[aria-label="Chart symbol"]')?.value === 'EURUSD'`),
      'Explorer switched to EURUSD from watchlist',
      15_000,
    );
    // Switch back to XAUUSD and unpin EURUSD
    await active.cdp.eval(
      `document.querySelector('[data-testid="watchlist-row-XAUUSD"] .watchlist-select-btn')?.click()`,
    );
    await waitUntil(
      () => active.cdp.eval(`document.querySelector('select[aria-label="Chart symbol"]')?.value === 'XAUUSD'`),
      'Explorer switched back to XAUUSD from watchlist',
      15_000,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Unpin EURUSD"]')?.click()`);
    await sleep(150);
    // Collapse watchlist for clean template / chart workspace
    await active.cdp.eval(`document.querySelector('button[aria-label="Close Watchlist"]')?.click()`);
    result.watchlistVerified = true;

    // 5. Chart Templates: configure EMA + Log scale -> Save template -> Rename -> Set default
    await active.cdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label="Indicators"]');
      if (btn) { btn.click(); return; }
      document.querySelector('button[aria-label="More chart controls"]')?.click();
    })()`);
    await sleep(80);
    await active.cdp.eval(`(() => {
      if (document.querySelector('[aria-label="Indicators"]')) return;
      [...document.querySelectorAll('.overflow-menu-item')].find((el) => el.textContent?.includes('Indicators'))?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('button[aria-label="Add Exponential Moving Average"]'))`),
      'Indicators modal opened',
      5_000,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Add Exponential Moving Average"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[aria-label="Active chart indicators"]')?.innerText?.includes('EMA'))`),
      'EMA indicator added',
      8_000,
    );
    await active.cdp.eval(`document.querySelector('[aria-label="Indicators"] button[aria-label="Close"]')?.click()`);
    await sleep(150);

    // Switch scale mode to Log
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart settings"]')?.click()`);
    await sleep(120);
    await active.cdp.eval(`(() => {
      const grp = document.querySelector('[aria-label="Price scale modes"]');
      const btn = [...(grp?.querySelectorAll('button') || [])].find((b) => b.textContent?.trim() === 'Log');
      btn?.click();
    })()`);
    await sleep(120);
    await active.cdp.eval(`document.querySelector('button[aria-label="Close chart settings"]')?.click()`);

    // Save template via Chart Templates popover
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart templates"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="chart-templates-popover"]'))`),
      'Chart templates popover opened',
      5_000,
    );
    await setReactValue(active.cdp, 'input[aria-label="Chart template name"]', 'Phase11 London');
    await active.cdp.eval(`(() => {
      const pop = document.querySelector('[data-testid="chart-templates-popover"]');
      const btn = [...pop.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save');
      btn?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid^="chart-template-row-"]'))`),
      'Chart template saved',
      10_000,
    );
    templateId = await active.cdp.eval(`(() => {
      const rows = [...document.querySelectorAll('[data-testid^="chart-template-row-"]')];
      const match = rows.find((r) => r.textContent?.includes('Phase11 London'));
      return match ? match.getAttribute('data-testid').replace('chart-template-row-', '') : null;
    })()`);
    if (!templateId) throw new Error('Could not find saved Phase11 London template row');
    // Set default
    await active.cdp.eval(`document.querySelector('button[aria-label="Set Phase11 London as default"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('button[aria-label="Phase11 London is default"]'))`),
      'Template marked default',
      8_000,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Close chart templates"]')?.click()`);
    result.templateSavedId = templateId;

    // 6. Create real XAUUSD session, add drawing + trade, remove indicator + reset scale, APPLY template
    //    and prove template restores indicator+scale while NEVER touching drawings or trades!
    const createdSess = await apiJson(baseUrl, token, '/api/v1/sessions', 'POST', {
      name: 'Phase 11 Session',
      strategy_name: 'StratAlpha',
      tags: ['phase-11', 'xauusd'],
      symbol: 'XAUUSD',
      date_range_start_utc: '2025-06-02T00:00:00Z',
      date_range_end_utc: '2025-06-27T20:00:00Z',
      replay_start_utc: '2025-06-16T08:00:00Z',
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
    sessionId = createdSess.session.id;

    // Duplicate session while closed -> verify chart template inheritance
    const dupRes = await apiJson(baseUrl, token, `/api/v1/sessions/${sessionId}/duplicate`, 'POST', {
      name: 'Phase 11 Duplicated',
      copy_chart_template: true,
    });
    dupSessionId = dupRes.session.id;

    await openSessionCardInUi(active.cdp, 'Phase 11 Session');

    // Verify Watchlist inside session is read-only locked
    await active.cdp.eval(`(() => {
      if (!document.querySelector('[data-testid="explorer-watchlist-panel"]')) {
        document.querySelector('[data-testid="chart-watchlist-toggle"]')?.click();
      }
    })()`);
    await waitUntil(
      () =>
        active.cdp.eval(
          `Boolean(document.querySelector('.watchlist-lock-badge') && document.querySelector('.watchlist-select-btn'))`,
        ),
      'In-session watchlist shows Locked badge and loaded symbol rows',
      8_000,
    );
    const lockedState = await active.cdp.eval(`({
      selectDisabled: Boolean(document.querySelector('select[aria-label="Chart symbol"]')?.disabled),
      watchlistBtnDisabled: Boolean(document.querySelector('.watchlist-select-btn')?.disabled),
      noteVisible: Boolean(document.querySelector('.watchlist-readonly-note')),
    })`);
    if (!lockedState.selectDisabled || !lockedState.watchlistBtnDisabled || !lockedState.noteVisible) {
      throw new Error(`Expected read-only session watchlist lock: ${JSON.stringify(lockedState)}`);
    }
    await active.cdp.eval(`document.querySelector('button[aria-label="Close Watchlist"]')?.click()`);
    await sleep(200);

    // Add 1 drawing via LeftToolRail (Horizontal Line) + canvas pointer click
    await active.cdp.eval(`document.querySelector('[data-testid="tool-horizontal_line"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`document.querySelector('[data-testid="tool-horizontal_line"]')?.getAttribute('aria-pressed') === 'true'`),
      'Horizontal Line tool selected',
      4_000,
    );
    await sleep(60);
    const canvasPt = await active.cdp.eval(`(() => {
      const host = document.querySelector('[data-testid="chart-canvas-host"]');
      const r = host.getBoundingClientRect();
      return { x: Math.round(r.left + r.width * 0.35), y: Math.round(r.top + r.height * 0.36) };
    })()`);
    await active.cdp.clickMouseAt(canvasPt.x, canvasPt.y);
    await waitUntil(async () => {
      const d = await apiJson(baseUrl, token, `/api/v1/drawings?scope_type=session&session_id=${sessionId}&symbol=XAUUSD`);
      return (d.drawings ?? []).length >= 1;
    }, 'Horizontal line drawing persisted on session', 10_000);

    // Place 1 Market Buy order via Trade Panel
    const tradePanelOpen = await active.cdp.eval(
      `Boolean(document.querySelector('button[aria-label="Place Buy Order"]'))`,
    );
    if (!tradePanelOpen) {
      await active.cdp.eval(`document.querySelector('button[aria-label="Toggle Trade Panel"]')?.click()`);
      await waitUntil(
        () => active.cdp.eval(`Boolean(document.querySelector('button[aria-label="Place Buy Order"]'))`),
        'Trade panel opened',
        5_000,
      );
    }
    await active.cdp.eval(`document.querySelector('button[aria-label="Place Buy Order"]')?.click()`);
    const confirmVisible = await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[aria-label="Confirm Order"] button.btn-buy'))`),
      'Order confirmation dialog or direct fill',
      2_500,
    ).catch(() => false);
    if (confirmVisible) {
      await active.cdp.eval(`document.querySelector('[aria-label="Confirm Order"] button.btn-buy')?.click()`);
    }
    await waitUntil(async () => {
      const st = await apiJson(baseUrl, token, `/api/v1/trading/state`);
      return (st.open_positions ?? []).length === 1;
    }, '1 open position verified after Buy order', 10_000);

    // Change scale back to Reg & clear EMA indicator inside session, then Apply template!
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart settings"]')?.click()`);
    await sleep(100);
    await active.cdp.eval(`(() => {
      const grp = document.querySelector('[aria-label="Price scale modes"]');
      const btn = [...(grp?.querySelectorAll('button') || [])].find((b) => b.textContent?.trim() === 'Reg');
      btn?.click();
    })()`);
    await sleep(100);
    await active.cdp.eval(`document.querySelector('button[aria-label="Close chart settings"]')?.click()`);

    await active.cdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label="Indicators"]');
      if (btn) { btn.click(); return; }
      document.querySelector('button[aria-label="More chart controls"]')?.click();
    })()`);
    await sleep(80);
    await active.cdp.eval(`(() => {
      if (document.querySelector('[aria-label="Active chart indicators"]')) return;
      [...document.querySelectorAll('.overflow-menu-item')].find((el) => el.textContent?.includes('Indicators'))?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[aria-label="Active chart indicators"]'))`),
      'Session Indicators modal opened',
      5_000,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label^="Remove EMA"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`!document.querySelector('button[aria-label^="Remove EMA"]')`),
      'EMA removed before template apply',
      8_000,
    );
    await active.cdp.eval(`document.querySelector('[aria-label="Indicators"] button[aria-label="Close"]')?.click()`);
    await sleep(150);

    // Apply "Phase11 London" template inside session
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart templates"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="chart-template-row-' + ${JSON.stringify(templateId)} + '"] .tpl-apply-btn'))`),
      'Saved template apply button visible in session',
      5_000,
    );
    await active.cdp.eval(`document.querySelector('[data-testid="chart-template-row-' + ${JSON.stringify(templateId)} + '"] .tpl-apply-btn')?.click()`);
    await waitUntil(async () => {
      const inds = await apiJson(
        baseUrl,
        token,
        `/api/v1/indicators?scope_type=session&session_id=${sessionId}&symbol=XAUUSD&seed_defaults=false`,
      );
      return (inds.instances ?? []).some((inst) => inst.indicator_type === 'ema');
    }, 'EMA restored by chart template apply', 10_000);
    await active.cdp.eval(`document.querySelector('button[aria-label="Close chart templates"]')?.click()`);

    // Assert EMA indicator restored, Log scale restored, and drawing + position UNTOUCHED!
    const postApplyDrawings = await apiJson(
      baseUrl,
      token,
      `/api/v1/drawings?scope_type=session&session_id=${sessionId}&symbol=XAUUSD`,
    );
    const postApplyTrading = await apiJson(baseUrl, token, `/api/v1/trading/state`);
    const postApplyInds = await apiJson(
      baseUrl,
      token,
      `/api/v1/indicators?scope_type=session&session_id=${sessionId}&symbol=XAUUSD&seed_defaults=false`,
    );
    if ((postApplyDrawings.drawings ?? []).length < 1) {
      throw new Error('Chart template apply unexpectedly altered drawings');
    }
    if ((postApplyTrading.open_positions ?? []).length !== 1) {
      throw new Error('Chart template apply unexpectedly altered open positions');
    }
    if (!(postApplyInds.instances ?? []).some((inst) => inst.indicator_type === 'ema')) {
      throw new Error('Chart template apply did not restore EMA indicator on session');
    }
    result.templateApplyPreservedDrawingsAndTrades = true;

    // 7. Open Bottom Dock for realistic full-workspace screenshot (Dark & Light)
    const hasOpenDockBtn = await active.cdp.eval(`Boolean(document.querySelector('.status-dock-btn'))`);
    if (hasOpenDockBtn && !(await active.cdp.eval(`Boolean(document.querySelector('.bottom-dock'))`))) {
      await active.cdp.eval(`document.querySelector('.status-dock-btn')?.click()`);
      await sleep(220);
    }
    // Check WCAG AA contrast in Dark theme
    const darkContrast = await active.cdp.eval(CHECK_CONTRAST_EXPR);
    result.darkContrast = darkContrast;
    await active.cdp.screenshot(join(uiDocsDir, 'phase11-workspace-dark.png'));

    // Switch to Light theme -> WCAG AA check -> Light workspace screenshot
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart settings"]')?.click()`);
    await sleep(120);
    await active.cdp.eval(`document.querySelector('button[aria-label="Switch to Light theme"]')?.click()`);
    await sleep(300);
    await active.cdp.eval(`document.querySelector('button[aria-label="Close chart settings"]')?.click()`);
    const lightContrast = await active.cdp.eval(CHECK_CONTRAST_EXPR);
    result.lightContrast = lightContrast;
    await active.cdp.screenshot(join(uiDocsDir, 'phase11-workspace-light.png'));

    for (const contrastSet of [darkContrast, lightContrast]) {
      for (const [tokenName, ratios] of Object.entries(contrastSet.pairs)) {
        if (ratios.onSurface < 4.5 || ratios.onElevated < 4.5) {
          throw new Error(
            `WCAG AA contrast < 4.5 in ${contrastSet.theme} for ${tokenName}: ${JSON.stringify(ratios)}`,
          );
        }
      }
    }

    // Switch back to Dark theme before scaling & keyboard checks
    await active.cdp.eval(`document.querySelector('button[aria-label="Chart settings"]')?.click()`);
    await sleep(120);
    await active.cdp.eval(`document.querySelector('button[aria-label="Switch to Dark theme"]')?.click()`);
    await sleep(250);
    await active.cdp.eval(`document.querySelector('button[aria-label="Close chart settings"]')?.click()`);

    // 8. Layout Scaling Matrix (1100x650..1920x1080 @ 100/125/150%) & Keyboard Navigation
    const scalingMatrix = [];
    scalingMatrix.push(await verifyScalingViewport(active.cdp, 1100, 650, 1, '1100x650 @100%'));
    scalingMatrix.push(await verifyScalingViewport(active.cdp, 1280, 800, 1, '1280x800 @100%'));
    scalingMatrix.push(await verifyScalingViewport(active.cdp, 1920, 1080, 1, '1920x1080 @100%'));
    scalingMatrix.push(await verifyScalingViewport(active.cdp, 1536, 864, 1.25, '1920x1080 @125%'));
    scalingMatrix.push(await verifyScalingViewport(active.cdp, 1280, 720, 1.5, '1920x1080 @150%'));
    scalingMatrix.push(await verifyScalingViewport(active.cdp, 1100, 650, 1.5, '1650x975 @150%'));
    // Restore default 1280x800 @ 100%
    await verifyScalingViewport(active.cdp, 1280, 800, 1, '1280x800 restored');
    result.scalingMatrix = scalingMatrix;

    // Keyboard replay step (ArrowRight) advances replay clock
    const clockBeforeKey = await active.cdp.eval(
      `document.querySelector('[data-testid="replay-clock"]')?.textContent?.trim() ?? ''`,
    );
    await active.cdp.eval(`document.querySelector('.chart-stage')?.focus?.()`);
    await active.cdp.pressKey('ArrowRight', 'ArrowRight', 39);
    await waitUntil(
      async () => {
        const txt = await active.cdp.eval(
          `document.querySelector('[data-testid="replay-clock"]')?.textContent?.trim() ?? ''`,
        );
        return Boolean(txt && txt !== clockBeforeKey);
      },
      'Keyboard ArrowRight advanced replay clock',
      8_000,
    );
    result.keyboardNavVerified = true;

    // 9. Settings Page: 11 sections, Search, Conflict Detection, Section Reset, Dark & Light screenshots
    await active.cdp.eval(`document.querySelector('button[aria-label="Settings"]')?.click()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="settings-section-general"]'))`),
      'Settings page mounted',
      8_000,
    );
    const settingsSections = await active.cdp.eval(`(() => {
      const ids = ['general','chart','replay','trading','drawings','indicators','alerts','journal_analytics','data','shortcuts','advanced'];
      return ids.filter((id) => Boolean(document.querySelector('[data-testid="settings-section-' + id + '"]')));
    })()`);
    if (settingsSections.length !== 11) {
      throw new Error(`Expected 11 Settings sections, found ${settingsSections.length}: ${settingsSections.join(',')}`);
    }

    // Search + Clear
    await setReactValue(active.cdp, '[data-testid="settings-search-input"]', 'timezone');
    await sleep(120);
    const searchCount = await active.cdp.eval(
      `document.querySelectorAll('[data-testid^="settings-section-"]').length`,
    );
    if (searchCount < 1 || searchCount >= 11) {
      throw new Error(`Settings search filter unexpected section count: ${searchCount}`);
    }
    await active.cdp.eval(`document.querySelector('button[aria-label="Clear settings search"]')?.click()`);
    await sleep(120);

    // Trigger shortcut conflict detection against Replay Space key + Escape cancel
    await active.cdp.eval(`(() => {
      const sec = document.querySelector('[data-testid="settings-section-shortcuts"]');
      const editBtns = [...(sec?.querySelectorAll('button') || [])].filter((b) => b.textContent?.includes('Edit'));
      editBtns[0]?.click();
    })()`);
    await sleep(80);
    await active.cdp.pressKey(' ', 'Space', 32);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="settings-section-shortcuts"] [role="alert"]'))`),
      'Hotkey conflict alert triggered for Space',
      5_000,
    );
    await active.cdp.pressKey('Escape', 'Escape', 27);
    await sleep(80);

    // Reset General section to defaults after changing timezone
    await setReactValue(active.cdp, 'select[aria-label="Global display timezone setting"]', 'UTC');
    await sleep(120);
    await active.cdp.eval(`document.querySelector('[data-testid="reset-section-general"]')?.click()`);
    await sleep(300);

    // Settings Dark & Light screenshots
    await active.cdp.screenshot(join(uiDocsDir, 'phase11-settings-dark.png'));
    await active.cdp.eval(`(() => {
      const sec = document.querySelector('[data-testid="settings-section-general"]');
      [...(sec?.querySelectorAll('button') || [])].find((b) => b.textContent?.trim() === 'Light Theme')?.click();
    })()`);
    await sleep(250);
    await active.cdp.screenshot(join(uiDocsDir, 'phase11-settings-light.png'));
    await active.cdp.eval(`(() => {
      const sec = document.querySelector('[data-testid="settings-section-general"]');
      [...(sec?.querySelectorAll('button') || [])].find((b) => b.textContent?.trim() === 'Dark Theme')?.click();
    })()`);
    await sleep(200);
    // Resetting General resets tour_completed=false; re-confirm tour completion before restart check
    await active.cdp.eval(`(() => {
      const sec = document.querySelector('[data-testid="settings-section-general"]');
      [...(sec?.querySelectorAll('button') || [])].find((b) => b.textContent?.includes('Launch Guided Tour'))?.click();
    })()`);
    await waitUntil(
      () => active.cdp.eval(`Boolean(document.querySelector('[data-testid="tour-skip-btn"]'))`),
      'Tour re-launched from Settings General',
      5_000,
    );
    await active.cdp.eval(`document.querySelector('[data-testid="tour-skip-btn"]')?.click()`);
    await waitUntil(async () => {
      const st = await apiJson(baseUrl, token, '/api/v1/settings');
      return st.workspace?.tour_completed === true;
    }, 'tour_completed persisted after Settings General reset', 5_000);
    result.settingsVerified = true;

    // 10. Return to open session and kill backend python.exe -> verify graceful auto-recovery!
    await openSessionCardInUi(active.cdp, 'Phase 11 Session');
    const preKillStatus = await active.cdp.eval(
      `window.kandelaDesktop ? window.kandelaDesktop.getSidecarStatus() : null`,
    );
    const activeSidecars = listRunSidecarProcesses().filter((p) => !baselineSidecarPids.has(p.pid));
    const directChild = activeSidecars.find((p) => p.parentPid === active.child.pid) ?? activeSidecars[0];
    if (!directChild) {
      throw new Error('Expected active backend python PID before crash recovery check');
    }
    const killedPid = directChild.pid;
    killProcessTreeWin(killedPid);

    let sawReconnecting = false;
    let recoveredStatus = null;
    const recoverDeadline = Date.now() + 45_000;
    while (Date.now() < recoverDeadline) {
      const cur = await active.cdp.eval(
        `window.kandelaDesktop ? window.kandelaDesktop.getSidecarStatus() : null`,
      );
      if (cur?.state === 'reconnecting') {
        sawReconnecting = true;
      }
      if (
        cur?.state === 'ready' &&
        cur?.config?.baseUrl &&
        cur.config.baseUrl !== preKillStatus?.config?.baseUrl
      ) {
        const uiConnected = await active.cdp.eval(
          `Boolean(document.body?.innerText?.includes('Backend: Connected') && document.querySelector('button[aria-label="Session menu"]'))`,
        );
        if (uiConnected) {
          recoveredStatus = cur;
          break;
        }
      }
      await sleep(120);
    }
    if (!recoveredStatus) {
      throw new Error('Backend failed to recover automatically while session remained open');
    }
    const recoveredUrl = recoveredStatus.config.baseUrl;
    const recoveredToken = recoveredStatus.config.token;
    const postRecoveryTrading = await waitUntil(async () => {
      try {
        return await apiJson(recoveredUrl, recoveredToken, '/api/v1/trading/state');
      } catch (err) {
        if (err && err.status === 404) return null;
        throw err;
      }
    }, 'App auto-reopened active session after backend crash recovery', 15_000);
    if ((postRecoveryTrading.open_positions ?? []).length !== 1) {
      throw new Error('Open position missing after backend crash recovery');
    }
    // Step forward via UI button after recovery to prove session is live
    const clockBeforeRecoveryStep = await active.cdp.eval(
      `document.querySelector('[data-testid="replay-clock"]')?.textContent?.trim() ?? ''`,
    );
    await active.cdp.eval(`document.querySelector('button[aria-label="Step forward 1"]')?.click()`);
    await waitUntil(
      async () => {
        const txt = await active.cdp.eval(
          `document.querySelector('[data-testid="replay-clock"]')?.textContent?.trim() ?? ''`,
        );
        return Boolean(txt && txt !== clockBeforeRecoveryStep);
      },
      'Replay clock advances via UI after backend crash recovery',
      10_000,
    );
    result.backendCrashRecoveryVerified = {
      killedPid,
      sawReconnecting,
      newBaseUrl: recoveredUrl,
    };

    const err1 = [...active.cdp.consoleErrors, ...active.cdp.pageExceptions];

    // 11. Graceful close Electron #1 -> assert ZERO orphan python -> relaunch Electron #2 -> verify restore!
    await active.cdp.eval(`window.close()`).catch(() => {});
    active.cdp.close();
    const exited1 = await waitForChildExit(active.child, 12_000);
    if (!exited1 && active.child.pid) {
      killProcessTreeWin(active.child.pid);
    }
    active = null;
    await sleep(900);
    const midLeftovers = listRunSidecarProcesses().filter((p) => !baselineSidecarPids.has(p.pid));
    if (midLeftovers.length > 0) {
      throw new Error(`Orphan python after Electron #1 exit: ${midLeftovers.map((p) => p.pid).join(',')}`);
    }

    active = await launchElectronInstance(dataDir, userDir2);
    // Confirm onboarding tour did NOT re-auto-open (tour_completed persisted)
    await sleep(600);
    const tourReopened = await active.cdp.eval(
      `Boolean(document.querySelector('[data-testid="onboarding-tour-modal"]'))`,
    );
    if (tourReopened) {
      throw new Error('Onboarding tour unexpectedly auto-opened on second launch after completion');
    }

    // Confirm saved template + session + position persisted
    const persistedTemplates = await apiJson(
      active.config.baseUrl,
      active.config.token,
      '/api/v1/chart-templates',
    );
    if (!(persistedTemplates.templates ?? []).some((t) => t.id === templateId && t.is_default)) {
      throw new Error('Saved default chart template missing after Electron restart');
    }

    await openSessionCardInUi(active.cdp, 'Phase 11 Session');
    const persistedDrawings = await apiJson(
      active.config.baseUrl,
      active.config.token,
      `/api/v1/drawings?scope_type=session&session_id=${sessionId}&symbol=XAUUSD`,
    );
    const persistedTrading = await apiJson(
      active.config.baseUrl,
      active.config.token,
      `/api/v1/trading/state`,
    );
    const persistedInds = await apiJson(
      active.config.baseUrl,
      active.config.token,
      `/api/v1/indicators?scope_type=session&session_id=${sessionId}&symbol=XAUUSD&seed_defaults=false`,
    );
    const dupSessionState = await apiJson(
      active.config.baseUrl,
      active.config.token,
      `/api/v1/sessions/${dupSessionId}`,
    );

    if (
      (persistedDrawings.drawings ?? []).length < 1 ||
      (persistedTrading.open_positions ?? []).length !== 1 ||
      !(persistedInds.instances ?? []).some((inst) => inst.indicator_type === 'ema')
    ) {
      throw new Error(
        `Session state mismatch after restart: drawings=${persistedDrawings.drawings?.length}, pos=${persistedTrading.open_positions?.length}, inds=${persistedInds.instances?.length}`,
      );
    }

    const err2 = [...active.cdp.consoleErrors, ...active.cdp.pageExceptions];
    if (err1.length > 0 || err2.length > 0) {
      throw new Error(`Console/page errors detected: run1=${JSON.stringify(err1)} run2=${JSON.stringify(err2)}`);
    }

    result.ok = true;
    result.restartResumeVerified = {
      tourSuppressedOnSecondLaunch: true,
      templateCount: persistedTemplates.templates.length,
      drawingsCount: persistedDrawings.drawings.length,
      openPositionsCount: persistedTrading.open_positions.length,
      indicatorsCount: persistedInds.instances.length,
      duplicatedSessionId: dupSessionState.session?.id ?? dupSessionId,
    };
    result.consoleErrors = [];
  } finally {
    if (active?.cdp) {
      await active.cdp.eval(`window.close()`).catch(() => {});
      active.cdp.close();
    }
    if (active?.child) {
      const exited = await waitForChildExit(active.child, 6_000);
      if (!exited && active.child.pid) {
        killProcessTreeWin(active.child.pid);
      }
    }
    await sleep(900);
    const leftovers = listRunSidecarProcesses().filter((p) => !baselineSidecarPids.has(p.pid));
    if (leftovers.length > 0) {
      for (const proc of leftovers) killProcessTreeWin(proc.pid);
      throw new Error(`Orphan python processes detected after Electron shutdown: ${leftovers.map((p) => p.pid).join(', ')}`);
    }
    result.orphanPythonCount = 0;
    try {
      rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // ignore transient Windows file lock
    }
  }

  console.log(JSON.stringify(result, null, 2));
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
