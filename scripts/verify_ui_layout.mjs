import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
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

function listProjectSidecarPids() {
  if (process.platform !== 'win32') return [];
  const ps = `Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" | Where-Object { $_.CommandLine -like '*run_sidecar*' } | Select-Object -ExpandProperty ProcessId`;
  const res = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
    windowsHide: true,
    encoding: 'utf-8',
  });
  return (res.stdout || '')
    .split(/\r?\n/)
    .map((l) => Number(l.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.consoleErrors = [];
    this.pageExceptions = [];
    this.openPromise = new Promise((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error('CDP WebSocket open timeout')), 12_000);
      this.ws.onopen = () => {
        clearTimeout(timer);
        resolveOpen();
      };
      this.ws.onerror = (ev) => {
        clearTimeout(timer);
        rejectOpen(new Error(`CDP WebSocket error: ${String(ev?.message ?? 'unknown')}`));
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
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
          this.consoleErrors.push(text);
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? 'Unknown exception';
        this.pageExceptions.push(desc);
      }
    };
  }

  async ready() {
    await this.openPromise;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Emulation.clearDeviceMetricsOverride');
  }

  send(method, params = {}, timeoutMs = 12_000) {
    const id = this.nextId++;
    return new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectSend(new Error(`CDP call timed out after ${timeoutMs}ms: ${method}`));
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
    // Allow at least 2 animation frames after DOM/resize changes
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
      // CDP endpoint still starting
    }
    await sleep(250);
  }
  throw new Error('Timed out waiting for Electron CDP page target');
}

async function waitUntil(fn, label, timeoutMs = 25_000, onTimeoutDiag = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await sleep(200);
  }
  const extra = onTimeoutDiag ? `\nDiag: ${await onTimeoutDiag()}` : '';
  throw new Error(`Timed out waiting for condition: ${label}${extra}`);
}

const CHECK_LAYOUT_EXPR = `(() => {
  const root = document.documentElement;
  const bodyRect = document.body.getBoundingClientRect();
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

  const status = document.querySelector('.status-bar');
  const stRect = status ? status.getBoundingClientRect() : null;
  const stage = document.querySelector('.chart-stage');
  const stageRect = stage ? stage.getBoundingClientRect() : null;

  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollWidth: root.scrollWidth,
    clientWidth: root.clientWidth,
    hScroll,
    theme: root.getAttribute('data-theme'),
    toolbarHeight: tbRect ? Math.round(tbRect.height) : 0,
    tbWrapped,
    tbOverflow,
    hasMoreControls: Boolean(document.querySelector('[aria-label="More chart controls"]')),
    replayBarHeight: rbHeight,
    rbOverflow,
    statusHeight: stRect ? Math.round(stRect.height) : 0,
    stageWidth: stageRect ? Math.round(stageRect.width) : 0,
    stageHeight: stageRect ? Math.round(stageRect.height) : 0,
    bodyHeight: Math.round(bodyRect.height),
    legendText: document.querySelector('.ohlc-legend-top')?.textContent?.trim() ?? '',
  };
})()`;

async function setViewport(cdp, physicalW, physicalH, dpr) {
  const logicalW = Math.round(physicalW / dpr);
  const logicalH = Math.round(physicalH / dpr);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: logicalW,
    height: logicalH,
    deviceScaleFactor: dpr,
    mobile: false,
  });
  await sleep(350);
  const metrics = await cdp.eval(CHECK_LAYOUT_EXPR);
  return { physicalW, physicalH, dpr, logicalW, logicalH, ...metrics };
}

async function run() {
  mkdirSync(uiDocsDir, { recursive: true });
  const cdpPort = await getFreePort();

  // Record existing %APPDATA%\TradingAstra\db settings/theme first if needed via sidecar API later
  let child = null;
  let cdp = null;
  let originalTheme = 'dark';
  let backendConfig = null;

  const procOut = [];
  try {
    child = spawn(
      electronExe,
      [
        desktopMain,
        `--remote-debugging-port=${cdpPort}`,
        '--disable-gpu',
        '--window-position=-2400,-2400',
      ],
      {
        cwd: rootDir,
        env: cleanElectronEnv({}),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    child.stdout?.on('data', (d) => procOut.push(String(d)));
    child.stderr?.on('data', (d) => procOut.push(String(d)));

    const pageTarget = await waitForPageTarget(cdpPort, 25_000);
    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.ready();

    // Wait for backend connection, then navigate from System to Chart
    await waitUntil(
      () => cdp.eval(`Boolean(document.body?.innerText?.includes('Backend: Connected') && document.querySelector('button[aria-label="Chart"]'))`),
      'backend connected & Chart nav ready',
      30_000,
    );
    await cdp.eval(`document.querySelector('button[aria-label="Chart"]')?.click()`);

    // Ensure XAUUSD is selected if present and wait for chart canvas + OHLC legend mounted
    await waitUntil(
      () =>
        cdp.eval(
          `Boolean(document.querySelector('[aria-label="Chart symbol"] option[value="XAUUSD"]'))`,
        ),
      'XAUUSD option available',
      20_000,
    );
    await cdp.eval(`(() => {
      const sel = document.querySelector('[aria-label="Chart symbol"]');
      if (sel && sel.value !== 'XAUUSD') {
        sel.value = 'XAUUSD';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);

    // Wait for chart symbol + OHLC candles rendered cleanly
    await waitUntil(
      () =>
        cdp.eval(
          `Boolean(document.querySelector('.chart-canvas-host canvas') && document.querySelector('.ohlc-legend-metrics') && document.querySelector('.legend-symbol')?.textContent?.trim() === 'XAUUSD')`,
        ),
      'XAUUSD chart canvas & OHLC legend mounted',
      35_000,
      async () => {
        const body = await cdp.eval(`document.body?.innerText?.slice(0, 600) ?? ''`).catch(() => '');
        return JSON.stringify({
          body,
          consoleErrors: cdp.consoleErrors,
          pageExceptions: cdp.pageExceptions,
          procLogs: procOut.join('').slice(-800),
        });
      },
    );
    await sleep(600);

    originalTheme = (await cdp.eval(`document.documentElement.getAttribute('data-theme') || 'dark'`)) || 'dark';
    backendConfig = await cdp.eval(`window.kandelaDesktop ? window.kandelaDesktop.getSidecarStatus().then(s => s.config) : null`);

    // Ensure XAUUSD is active & dark theme active for canonical after-dark shot
    if (originalTheme !== 'dark') {
      await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
      await sleep(150);
      await cdp.eval(`document.querySelector('[aria-label="Switch to Dark theme"]')?.click()`);
      await sleep(300);
      await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
    }

    const report = [];

    // 1. Canonical 1280x720 Dark
    const dark1280 = await setViewport(cdp, 1280, 720, 1);
    report.push({ label: '1280x720 Dark', ...dark1280 });
    await cdp.screenshot(join(uiDocsDir, 'after-dark.png'));

    // 2. Replay Cut-Line & Perf Check at 1280x720 Dark
    await cdp.eval(`document.querySelector('button[title="Bar-by-bar Replay Mode"]')?.click()`);
    await sleep(250);
    await cdp.eval(`document.querySelector('.rb-btn-select')?.click()`);
    await sleep(150);
    const stageCenter = await cdp.eval(`(() => {
      const r = document.querySelector('.chart-canvas-host').getBoundingClientRect();
      return { x: Math.round(r.left + r.width * 0.55), y: Math.round(r.top + r.height * 0.45) };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: stageCenter.x,
      y: stageCenter.y,
    });
    await sleep(200);
    const cutPillText = await cdp.eval(`document.querySelector('[data-testid="replay-cut-axis-pill"]')?.textContent ?? ''`);
    await cdp.screenshot(join(uiDocsDir, 'after-replay-cut.png'));

    // Click to confirm cut-line & start replay + measure step timing
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: stageCenter.x,
      y: stageCenter.y,
      button: 'left',
      clickCount: 1,
    });
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: stageCenter.x,
      y: stageCenter.y,
      button: 'left',
      clickCount: 1,
    });
    await waitUntil(
      () => cdp.eval(`Boolean(document.querySelector('[data-slot="replay-bar"].replay-bar-active'))`),
      'replay session active after cut click',
      15_000,
    );
    await sleep(300);

    const replayActiveMetrics = await cdp.eval(CHECK_LAYOUT_EXPR);
    const replayClockText = await cdp.eval(`document.querySelector('[data-testid="replay-clock"]')?.textContent ?? ''`);
    const legendTimeText = await cdp.eval(`document.querySelector('.legend-time')?.textContent ?? ''`);

    // Measure 10 live replay steps via in-page MutationObserver + requestAnimationFrame (no poll delay)
    const stepLatenciesMs = await cdp.eval(`(async () => {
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
        // Wait until button is no longer busy before triggering next click cleanly
        while (stepBtn.disabled) {
          await new Promise((r) => setTimeout(r, 5));
        }
      }
      return times;
    })()`);

    // Play 60 bars/s check cleanly via backend API if running (or speed selector + play)
    await cdp.eval(`(() => {
      const sel = document.querySelector('[aria-label="Replay speed"]');
      if (sel) {
        sel.value = '60';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);
    await sleep(200);
    await cdp.eval(`document.querySelector('[aria-label="Play replay"]')?.click()`);
    await sleep(1200);
    const clockAfterPlay = await cdp.eval(`document.querySelector('[data-testid="replay-clock"]')?.textContent ?? ''`);
    await cdp.eval(`document.querySelector('[aria-label="Exit replay"]')?.click()`);
    await waitUntil(
      () => cdp.eval(`!document.querySelector('[data-slot="replay-bar"]')`),
      'replay exited cleanly',
      10_000,
    );
    await sleep(250);

    // 3. Light theme capture at 1280x720
    await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector('[aria-label="Switch to Light theme"]')?.click()`);
    await sleep(300);
    await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
    const light1280 = await setViewport(cdp, 1280, 720, 1);
    report.push({ label: '1280x720 Light', ...light1280 });
    await cdp.screenshot(join(uiDocsDir, 'after-light.png'));

    // 4. Matrix viewports: 1366x768, 1920x1080, 1100x650 (+ dock toggle), 125% & 150% DPI
    report.push({ label: '1366x768 Light', ...(await setViewport(cdp, 1366, 768, 1)) });

    // Switch back to Dark cleanly before testing 1920, 1100, 125%, 150%
    await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector('[aria-label="Switch to Dark theme"]')?.click()`);
    await sleep(250);
    await cdp.eval(`document.querySelector('[aria-label="Chart settings"]')?.click()`);

    report.push({ label: '1920x1080 Dark', ...(await setViewport(cdp, 1920, 1080, 1)) });

    const m1100 = await setViewport(cdp, 1100, 650, 1);
    report.push({ label: '1100x650 Dark', ...m1100 });
    // Toggle bottom dock open at min height 650px and check layout still clean
    await cdp.eval(`document.querySelector('.status-dock-btn')?.click()`);
    await sleep(200);
    const dockMetrics = await cdp.eval(CHECK_LAYOUT_EXPR);
    await cdp.eval(`document.querySelector('[aria-label="Collapse bottom dock"]')?.click()`);
    await sleep(150);

    report.push({ label: '1280x720 @125% (1024x576)', ...(await setViewport(cdp, 1280, 720, 1.25)) });
    const m150 = await setViewport(cdp, 1280, 720, 1.5);
    report.push({ label: '1280x720 @150% (853x480)', ...m150 });
    await cdp.screenshot(join(uiDocsDir, 'after-narrow-150.png'));

    const errors = [...cdp.consoleErrors, ...cdp.pageExceptions];

    // Assert zero defects across every single matrix entry
    for (const row of report) {
      if (row.hScroll) throw new Error(`Horizontal overflow at ${row.label}: ${row.scrollWidth} > ${row.clientWidth}`);
      if (row.tbWrapped || row.tbOverflow) throw new Error(`Toolbar wrap/overflow at ${row.label}: wrapped=${row.tbWrapped}, overflow=${row.tbOverflow}`);
    }
    if (replayActiveMetrics.rbOverflow) {
      throw new Error(`Replay bar overflow at 1280x720: height=${replayActiveMetrics.replayBarHeight}`);
    }
    if (errors.length > 0) {
      throw new Error(`Console/page errors captured: ${JSON.stringify(errors)}`);
    }

    // Restore initial user theme via API cleanly if changed
    if (backendConfig?.baseUrl && backendConfig?.token && originalTheme) {
      await fetch(`${backendConfig.baseUrl}/api/v1/settings/theme`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Kandela-Token': backendConfig.token,
        },
        body: JSON.stringify({ ui_theme: originalTheme }),
      }).catch(() => {});
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          cutPillText,
          replayClockText,
          legendTimeText,
          clockAfterPlay,
          stepLatenciesMs,
          medianStepMs: [...stepLatenciesMs].sort((a, b) => a - b)[Math.floor(stepLatenciesMs.length / 2)],
          replayActiveMetrics,
          dockOpenMinWindowMetrics: dockMetrics,
          matrix: report,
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
    for (const pyPid of listProjectSidecarPids()) {
      killProcessTreeWin(pyPid);
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
