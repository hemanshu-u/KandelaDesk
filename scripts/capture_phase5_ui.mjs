import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageExceptions = [];
    this.openPromise = new Promise((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error('CDP open timeout')), 12_000);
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
      height: 760,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }

  send(method, params = {}, timeoutMs = 15_000) {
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
    const res = await this.send('Page.captureScreenshot', { format: 'png' }, 15_000);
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

async function waitForPageTarget(debugPort, timeoutMs = 25_000) {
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

async function waitUntil(fn, label, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await sleep(180);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function seedDemoData(baseUrl, token, tmpBase) {
  const headers = { 'X-Kandela-Token': token, 'Content-Type': 'application/json' };
  await fetch(`${baseUrl}/api/v1/instruments/presets`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ symbol: 'XAUUSD' }),
  });

  const csvDir = join(tmpBase, 'demo-csv');
  mkdirSync(csvDir, { recursive: true });
  const csvPath = join(csvDir, 'xauusd_demo_1m.csv');
  const lines = ['time,open,high,low,close,volume'];
  const baseMs = Date.parse('2026-06-01T00:00:00Z');
  // Create 500 1m bars (~8+ hours) with gentle trending wave so sparklines look realistic
  for (let i = 0; i < 500; i += 1) {
    const dt = new Date(baseMs + i * 60_000);
    const yyyy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    const hh = String(dt.getUTCHours()).padStart(2, '0');
    const min = String(dt.getUTCMinutes()).padStart(2, '0');
    const wave = Math.sin(i / 18) * 3.5 + i * 0.04;
    const o = 2640.0 + wave;
    const c = o + (Math.cos(i / 7) >= 0 ? 0.65 : -0.45);
    const h = Math.max(o, c) + 0.8;
    const l = Math.min(o, c) - 0.7;
    lines.push(`${yyyy}-${mm}-${dd} ${hh}:${min}:00,${o.toFixed(2)},${h.toFixed(2)},${l.toFixed(2)},${c.toFixed(2)},42`);
  }
  writeFileSync(csvPath, lines.join('\n') + '\n', 'utf-8');

  const startImport = await fetch(`${baseUrl}/api/v1/data/imports`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      files: [
        {
          file_path: csvPath,
          symbol: 'XAUUSD',
          source_name: 'DemoSeed',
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
  await waitUntil(async () => {
    const r = await fetch(`${baseUrl}/api/v1/data/imports/${encodeURIComponent(jobId)}`, {
      headers: { 'X-Kandela-Token': token },
    });
    const found = await r.json();
    if (found?.status === 'failed') {
      throw new Error(`Demo CSV import failed: ${found.error}`);
    }
    return found?.status === 'completed';
  }, 'demo CSV import');

  // Create Session 1 (Ended profitable run with real trade & equity curve)
  const s1Create = await (
    await fetch(`${baseUrl}/api/v1/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'NY Momentum - XAUUSD - 01-06-2026',
        strategy_name: 'NY Momentum',
        tags: ['trend', 'xau'],
        symbol: 'XAUUSD',
        date_range_start_utc: '2026-06-01T00:10:00Z',
        date_range_end_utc: '2026-06-01T07:30:00Z',
        replay_start_utc: '2026-06-01T01:00:00Z',
        timeframe: '5m',
        starting_balance: '10000.00',
        currency: 'USD',
        leverage: 100,
        mode: 'hedging',
      }),
    })
  ).json();
  const s1Id = s1Create.session.id;
  const s1Open = await (
    await fetch(`${baseUrl}/api/v1/sessions/${s1Id}/open`, { method: 'POST', headers })
  ).json();
  const s1Rep = s1Open.replay_state.state.replay_id;
  await fetch(`${baseUrl}/api/v1/trading/orders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ replay_id: s1Rep, symbol: 'XAUUSD', side: 'buy', order_type: 'market', volume: '0.50' }),
  });
  await fetch(`${baseUrl}/api/v1/replay/step`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ replay_id: s1Rep, direction: 'forward', steps: 40 }),
  });
  await fetch(`${baseUrl}/api/v1/sessions/${s1Id}/end`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ close_open_positions: true, cancel_pending_orders: true }),
  });

  // Create Session 2 (Paused in-progress run)
  const s2Create = await (
    await fetch(`${baseUrl}/api/v1/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'London ORB - XAUUSD - Live Review',
        strategy_name: 'London ORB',
        tags: ['breakout'],
        symbol: 'XAUUSD',
        date_range_start_utc: '2026-06-01T00:05:00Z',
        date_range_end_utc: '2026-06-01T07:50:00Z',
        replay_start_utc: '2026-06-01T01:30:00Z',
        timeframe: '15m',
        starting_balance: '25000.00',
        currency: 'USD',
        leverage: 200,
        mode: 'hedging',
      }),
    })
  ).json();
  const s2Id = s2Create.session.id;
  const s2Open = await (
    await fetch(`${baseUrl}/api/v1/sessions/${s2Id}/open`, { method: 'POST', headers })
  ).json();
  const s2Rep = s2Open.replay_state.state.replay_id;
  await fetch(`${baseUrl}/api/v1/trading/orders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ replay_id: s2Rep, symbol: 'XAUUSD', side: 'buy', order_type: 'market', volume: '0.25' }),
  });
  await fetch(`${baseUrl}/api/v1/replay/step`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ replay_id: s2Rep, direction: 'forward', steps: 25 }),
  });
  const closeS2 = await fetch(`${baseUrl}/api/v1/sessions/close-active`, { method: 'POST', headers });
  if (!closeS2.ok) throw new Error(`close-active failed: ${closeS2.status}`);

  // Create Session 3 (Draft session)
  await fetch(`${baseUrl}/api/v1/sessions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Asian Fade - XAUUSD - Setup Draft',
      strategy_name: 'Asian Fade',
      symbol: 'XAUUSD',
      date_range_start_utc: '2026-06-01T00:15:00Z',
      date_range_end_utc: '2026-06-01T06:00:00Z',
      replay_start_utc: '2026-06-01T00:15:00Z',
      timeframe: '5m',
      starting_balance: '50000.00',
      currency: 'USD',
      leverage: 100,
      mode: 'netting',
    }),
  });

  return { endedSessionId: s1Id, pausedSessionId: s2Id };
}

async function run() {
  mkdirSync(uiDocsDir, { recursive: true });
  const tmpBase = mkdtempSync(join(tmpdir(), 'kandela-phase5-ui-'));
  const dataDir = join(tmpBase, 'data');
  mkdirSync(dataDir, { recursive: true });
  const cdpPort = await getFreePort();

  let child = null;
  let cdp = null;

  try {
    child = spawn(
      electronExe,
      [desktopMain, `--remote-debugging-port=${cdpPort}`, '--disable-gpu', '--window-position=-2400,-2400'],
      {
        cwd: rootDir,
        env: cleanElectronEnv({ KANDELA_DATA_DIR: dataDir }),
        stdio: 'ignore',
      },
    );

    const pageTarget = await waitForPageTarget(cdpPort, 25_000);
    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.ready();

    await waitUntil(
      () => cdp.eval(`Boolean(document.body?.innerText?.includes('Backend: Connected'))`),
      'backend connected on Dashboard',
      30_000,
    );

    const config = await cdp.eval(
      `window.kandelaDesktop ? window.kandelaDesktop.getSidecarStatus().then(s => s.config) : null`,
    );
    await seedDemoData(config.baseUrl, config.token, tmpBase);

    // Reload Dashboard view via System -> Dashboard toggle so newly seeded cards appear cleanly
    await cdp.eval(`document.querySelector('button[aria-label="System"]')?.click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector('button[aria-label="Dashboard"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.body?.innerText?.includes('London ORB - XAUUSD - Live Review'))`),
      'populated Dashboard rendered',
      15_000,
    );
    await sleep(300);

    // Check 0 horizontal overflow on 1280x760 and 1100x650
    const overflow1280 = await cdp.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
    await cdp.screenshot(join(uiDocsDir, 'phase5-dashboard-dark.png'));

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 650, deviceScaleFactor: 1, mobile: false });
    await sleep(200);
    const overflow1100 = await cdp.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 760, deviceScaleFactor: 1, mobile: false });
    await sleep(200);

    // Light theme Dashboard screenshot
    await cdp.eval(`document.documentElement.setAttribute('data-theme', 'light')`);
    await sleep(250);
    await cdp.screenshot(join(uiDocsDir, 'phase5-dashboard-light.png'));

    // Open New Session Wizard (Dark) -> Step 1 -> Step 3 (with INR conversion rate) -> Step 5 (Light)
    await cdp.eval(`document.documentElement.setAttribute('data-theme', 'dark')`);
    await sleep(200);
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('New Session'));
      btn?.click();
    })()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('input[placeholder="e.g. London Breakout"]'))`),
      'Wizard Step 1 mounted',
      10_000,
    );
    await cdp.eval(`(() => {
      const el = document.querySelector('input[placeholder="e.g. London Breakout"]');
      if (!el) return;
      const prev = el.value;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, 'London Momentum');
      if (el._valueTracker) el._valueTracker.setValue(prev);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(250);
    await cdp.screenshot(join(uiDocsDir, 'phase5-wizard-step1-dark.png'));

    // Next -> Step 2 -> Next -> Step 3 (click INR preset)
    await cdp.eval(`(() => [...document.querySelectorAll('.wizard-footer button')].find(b => b.textContent?.includes('Next'))?.click())()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.body.innerText.includes('Market bars verified inside window'))`),
      'Wizard Step 2 verified',
      10_000,
    );
    await cdp.eval(`(() => [...document.querySelectorAll('.wizard-footer button')].find(b => b.textContent?.includes('Next'))?.click())()`);
    await sleep(200);
    await cdp.eval(`(() => [...document.querySelectorAll('.wizard-body button')].find(b => b.textContent?.trim() === 'INR')?.click())()`);
    await sleep(100);
    await cdp.eval(`(() => {
      const el = document.querySelector('input[placeholder="e.g. 84.50"]');
      if (!el) return;
      const prev = el.value;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '84.50');
      if (el._valueTracker) el._valueTracker.setValue(prev);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(250);
    await cdp.screenshot(join(uiDocsDir, 'phase5-wizard-step3-dark.png'));

    // Switch to Light theme -> Step 4 -> Step 5 Review & Quote Preview
    await cdp.eval(`document.documentElement.setAttribute('data-theme', 'light')`);
    await cdp.eval(`(() => [...document.querySelectorAll('.wizard-footer button')].find(b => b.textContent?.includes('Next'))?.click())()`);
    await sleep(150);
    await cdp.eval(`(() => [...document.querySelectorAll('.wizard-footer button')].find(b => b.textContent?.includes('Next'))?.click())()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.body.textContent?.includes('1.00 lot margin estimate'))`),
      'Wizard Step 5 quote preview',
      12_000,
    );
    await sleep(250);
    await cdp.screenshot(join(uiDocsDir, 'phase5-wizard-step5-light.png'));

    // Cancel wizard, restore Dark theme, open Results Modal of Ended Session, screenshot it
    await cdp.eval(`document.documentElement.setAttribute('data-theme', 'dark')`);
    await cdp.eval(`document.querySelector('[aria-label="Close wizard"]')?.click()`);
    await sleep(200);
    await cdp.eval(`(() => [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Results'))?.click())()`);
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[aria-label="Session Results"]'))`),
      'Results modal open',
      8_000,
    );
    await sleep(200);
    await cdp.screenshot(join(uiDocsDir, 'phase5-results-dark.png'));
    await cdp.eval(`document.querySelector('[aria-label="Session Results"] [aria-label="Close"]')?.click()`);
    await sleep(150);

    // Open active paused session -> Chart Workspace SessionHeader + Step-to-Paint Benchmark!
    await cdp.eval(`(() => {
      const card = [...document.querySelectorAll('.session-card')].find(el => el.textContent?.includes('London ORB'));
      const openBtn = [...card.querySelectorAll('button')].find(b => b.textContent?.includes('Open'));
      openBtn?.click();
    })()`);
    await waitUntil(
      () =>
        cdp.eval(
          `Boolean(document.querySelector('[data-slot="session-header"]') && document.querySelector('.chart-canvas-host canvas') && document.querySelector('.ohlc-legend-metrics') && !document.body.innerText.includes('Loading candles'))`,
        ),
      'Chart session open with rendered OHLC candles',
      25_000,
    );
    await sleep(450);
    await cdp.screenshot(join(uiDocsDir, 'phase5-chart-session-dark.png'));

    // Benchmark 10 step-forward ticks inside live session (MutationObserver + rAF)
    const sessionStepLatenciesMs = await cdp.eval(`(async () => {
      const clock = document.querySelector('[data-testid="replay-clock"]');
      const stepBtn = document.querySelector('[aria-label="Step forward 1"]');
      if (!clock || !stepBtn) return [];
      const times = [];
      for (let i = 0; i < 10; i++) {
        const before = clock.textContent;
        const done = new Promise((resolveStep, rejectStep) => {
          const timer = setTimeout(() => { obs.disconnect(); rejectStep(new Error('step timeout')); }, 5000);
          const obs = new MutationObserver(() => {
            if (clock.textContent !== before) {
              obs.disconnect();
              clearTimeout(timer);
              requestAnimationFrame(() => resolveStep(performance.now()));
            }
          });
          obs.observe(clock, { childList: true, characterData: true, subtree: true });
        });
        const t0 = performance.now();
        stepBtn.click();
        const t1 = await done;
        times.push(Math.round((t1 - t0) * 10) / 10);
        while (stepBtn.disabled) {
          await new Promise((r) => setTimeout(r, 5));
        }
      }
      return times;
    })()`);

    // Switch cleanly via Chart Settings button so React updates both CSS and ChartPane canvas theme!
    await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector('[aria-label="Switch to Light theme"]')?.click()`);
    await sleep(250);
    await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
    await sleep(300);
    await cdp.screenshot(join(uiDocsDir, 'phase5-chart-session-light.png'));

    const errors = [...cdp.consoleErrors, ...cdp.pageExceptions];
    if (overflow1280 || overflow1100 || errors.length > 0) {
      throw new Error(
        `UI validation issue: overflow1280=${overflow1280}, overflow1100=${overflow1100}, errors=${JSON.stringify(errors)}`,
      );
    }

    const sorted = [...sessionStepLatenciesMs].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    console.log(
      JSON.stringify(
        {
          ok: true,
          overflow1280,
          overflow1100,
          sessionStepLatenciesMs,
          sessionMedianStepToPaintMs: median,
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
    await sleep(400);
    try {
      rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // Ignore temp lock
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
