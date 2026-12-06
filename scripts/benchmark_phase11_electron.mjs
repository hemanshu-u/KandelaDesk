import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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
const preparePy = resolve(rootDir, 'scripts', 'prepare_heavy_bench_data.py');
const defaultFixtureDir = resolve(tmpdir(), 'kandeladesk-p11-heavy-fixture');

function parseArgs(argv) {
  const opts = {
    mode: 'baseline',
    fixtureDir: defaultFixtureDir,
    rebuildFixture: false,
    durationSec: null,
    outJson: null,
    keepTemp: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (arg === '--fixture-dir' && argv[i + 1]) {
      opts.fixtureDir = resolve(argv[++i]);
    } else if (arg === '--rebuild-fixture') {
      opts.rebuildFixture = true;
    } else if (arg === '--duration-sec' && argv[i + 1]) {
      opts.durationSec = Number.parseInt(argv[++i], 10);
    } else if (arg === '--soak-minutes' && argv[i + 1]) {
      opts.durationSec = Number.parseInt(argv[++i], 10) * 60;
    } else if (arg === '--out-json' && argv[i + 1]) {
      opts.outJson = resolve(argv[++i]);
    } else if (arg === '--keep-temp') {
      opts.keepTemp = true;
    }
  }
  if (!opts.durationSec || !Number.isFinite(opts.durationSec)) {
    opts.durationSec = opts.mode === 'soak' ? 1800 : 15;
  }
  return opts;
}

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
      const { port } = addr;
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

const execFileAsync = promisify(execFile);

async function sampleProcessMemoryMb(electronPid) {
  if (process.platform !== 'win32') {
    return { electronTotalRssMb: 0, sidecarRssMb: 0 };
  }
  const cmd = `
    $procs = Get-CimInstance Win32_Process -Filter "Name='electron.exe' OR Name='python.exe' OR Name='python3.exe'" | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize
    $queue = [System.Collections.Queue]::new()
    $queue.Enqueue([int]${Number(electronPid)})
    $seen = New-Object 'System.Collections.Generic.HashSet[int]'
    $seen.Add([int]${Number(electronPid)}) | Out-Null
    while ($queue.Count -gt 0) {
      $p = $queue.Dequeue()
      foreach ($c in $procs | Where-Object { $_.ParentProcessId -eq $p }) {
        if ($seen.Add([int]$c.ProcessId)) { $queue.Enqueue([int]$c.ProcessId) }
      }
    }
    $elBytes = 0
    $pyBytes = 0
    foreach ($pr in $procs) {
      if ($seen.Contains([int]$pr.ProcessId)) {
        if ($pr.Name -like 'python*') {
          $pyBytes += [double]$pr.WorkingSetSize
        } else {
          $elBytes += [double]$pr.WorkingSetSize
        }
      }
    }
    Write-Output ("{0},{1}" -f ([math]::Round($elBytes / 1MB, 2)), ([math]::Round($pyBytes / 1MB, 2)))
  `;
  try {
    const out = await execFileAsync('powershell', ['-NoProfile', '-Command', cmd], {
      encoding: 'utf-8',
      windowsHide: true,
      timeout: 5000,
    });
    const [elStr, pyStr] = (out.stdout || '').trim().split(',');
    return {
      electronTotalRssMb: Number.parseFloat(elStr || '0') || 0,
      sidecarRssMb: Number.parseFloat(pyStr || '0') || 0,
    };
  } catch {
    return { electronTotalRssMb: 0, sidecarRssMb: 0 };
  }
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
    await this.send('Performance.enable');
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

  async getJsHeapMb() {
    const res = await this.send('Runtime.getHeapUsage');
    return {
      usedMb: Math.round((res.usedSize / (1024 * 1024)) * 100) / 100,
      totalMb: Math.round((res.totalSize / (1024 * 1024)) * 100) / 100,
    };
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
    await sleep(120);
  }
  throw new Error('Timed out waiting for Electron CDP page target');
}

async function waitUntil(fn, label, timeoutMs = 45_000, intervalMs = 60) {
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

function ensureFixture(fixtureDir, rebuild) {
  const marker = join(fixtureDir, 'db', 'trading_astra.db');
  if (!rebuild && existsSync(marker)) {
    console.log(`[bench] Reusing heavy fixture: ${fixtureDir}`);
    return;
  }
  console.log(`[bench] Preparing isolated heavy fixture (3.8M XAUUSD + 300 drawings + 200 alerts + 2,000 closed trades)...`);
  const res = spawnSync(
    'node',
    [resolve(rootDir, 'scripts', 'run-backend-tool.mjs'), preparePy, '--target-dir', fixtureDir],
    { cwd: rootDir, encoding: 'utf-8', stdio: 'inherit' },
  );
  if (res.status !== 0) {
    throw new Error(`prepare_heavy_bench_data.py failed with status ${res.status}`);
  }
}

function summarize(samples) {
  if (!samples.length) {
    return { count: 0, medianMs: 0, p95Ms: 0, maxMs: 0 };
  }
  const s = [...samples].sort((a, b) => a - b);
  return {
    count: s.length,
    medianMs: Math.round(s[Math.floor(s.length / 2)] * 100) / 100,
    p95Ms: Math.round(s[Math.floor(s.length * 0.95)] * 100) / 100,
    maxMs: Math.round(s[s.length - 1] * 100) / 100,
  };
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  ensureFixture(opts.fixtureDir, opts.rebuildFixture);

  const runTmp = mkdtempSync(join(tmpdir(), `kandela-p11-${opts.mode}-`));
  const runDataDir = join(runTmp, 'data');
  const userDataDir = join(runTmp, 'user-data');
  cpSync(opts.fixtureDir, runDataDir, { recursive: true });
  mkdirSync(userDataDir, { recursive: true });

  let electronChild = null;
  let cdp = null;

  try {
    // 1. Cold Start -> Dashboard interactive
    const cdpPort = await getFreePort();
    const tSpawn = performance.now();
    electronChild = spawn(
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
          KANDELA_DATA_DIR: runDataDir,
          KANDELA_SUPPRESS_OS_NOTIFICATIONS: '1',
        }),
        stdio: 'ignore',
      },
    );

    const target = await waitForPageTarget(cdpPort, 30_000);
    cdp = new CdpSession(target.webSocketDebuggerUrl);
    await cdp.ready();

    await waitUntil(
      () =>
        cdp.eval(
          `Boolean(document.body?.innerText?.includes('Backend: Connected') && document.body?.innerText?.includes('Phase 11 Heavy Benchmark'))`,
        ),
      'Cold start Dashboard ready + session list loaded',
      45_000,
      30,
    );
    const coldStartToDashboardMs = Math.round((performance.now() - tSpawn) * 10) / 10;
    const config = await cdp.eval(
      `window.kandelaDesktop ? window.kandelaDesktop.getSidecarStatus().then(s => s.config) : null`,
    );
    if (!config?.baseUrl || !config?.token) {
      throw new Error('Failed to retrieve backend config from desktop bridge');
    }

    // Install longtask observer inside renderer before opening chart
    await cdp.eval(`(() => {
      window.__kandelaBench = {
        longTasks: [],
        resetLongTasks() { this.longTasks.length = 0; },
      };
      if (typeof PerformanceObserver !== 'undefined') {
        const po = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            window.__kandelaBench.longTasks.push({
              startTime: Math.round(e.startTime),
              duration: Math.round(e.duration * 100) / 100,
            });
          }
        });
        try { po.observe({ type: 'longtask', buffered: true }); } catch {}
      }
      return true;
    })()`);

    // 2. Heavy Session Open (< 2 s target)
    await cdp.eval(`window.__kandelaBench.resetLongTasks()`);
    const tOpen0 = performance.now();
    await cdp.eval(`(() => {
      const cards = [...document.querySelectorAll('.session-card')];
      const targetCard = cards.find(c => c.textContent?.includes('Phase 11 Heavy Benchmark'));
      if (!targetCard) throw new Error('Heavy benchmark session card not found');
      const btn = [...targetCard.querySelectorAll('button')].find(b => /open|resume/i.test(b.textContent || ''));
      if (!btn) throw new Error('Open/Resume button not found');
      btn.click();
    })()`);

    await waitUntil(
      () =>
        cdp.eval(`(() => {
          const clock = document.querySelector('[data-testid="replay-clock"]');
          const legend = document.querySelector('[aria-label="OHLC legend"]');
          const canvases = document.querySelectorAll('canvas').length;
          return Boolean(clock && legend && legend.textContent?.includes('XAUUSD') && canvases >= 2);
        })()`),
      'Heavy Chart Workspace hydrated',
      45_000,
      30,
    );
    await cdp.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const sessionOpenMs = Math.round((performance.now() - tOpen0) * 10) / 10;
    const sessionOpenLongTasks = await cdp.eval(`window.__kandelaBench.longTasks.slice()`);

    // Wait briefly for quiet stabilization & check dock counts
    await sleep(600);
    const activeReplayRes = await apiJson(config.baseUrl, config.token, '/api/v1/sessions/active');
    const replayId = activeReplayRes?.replay_id;

    // 3. Timeframe switches: warmup pass then measured warm pass
    const clickTfAndMeasure = async (tf) => {
      const t0 = performance.now();
      await cdp.eval(`(() => {
        const grp = document.querySelector('[aria-label="Timeframes"]');
        const btn = grp ? [...grp.querySelectorAll('button')].find(b => b.textContent?.trim() === ${JSON.stringify(tf)}) : null;
        if (!btn) throw new Error('TF button missing: ' + ${JSON.stringify(tf)});
        btn.click();
      })()`);
      await waitUntil(
        () =>
          cdp.eval(`(() => {
            const chip = document.querySelector('.legend-tf-chip');
            const stage = document.querySelector('.chart-stage');
            return Boolean(
              chip &&
                chip.textContent?.trim() === ${JSON.stringify(tf)} &&
                stage?.getAttribute('data-chart-loading') === 'false',
            );
          })()`),
        `TF switch to ${tf}`,
        15_000,
        15,
      );
      await cdp.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      return Math.round((performance.now() - t0) * 10) / 10;
    };

    const tfCold = {};
    for (const tf of ['5m', '15m', '1H', '1m']) {
      tfCold[tf] = await clickTfAndMeasure(tf);
    }
    const tfWarm = {};
    for (const tf of ['5m', '15m', '1H', '1m']) {
      tfWarm[tf] = await clickTfAndMeasure(tf);
    }
    const warmVals = Object.values(tfWarm);
    const tfWarmMaxMs = Math.max(...warmVals);
    const tfWarmMedianMs = summarize(warmVals).medianMs;

    // 4. 1-month forward jump
    const jumpTargetIso = '2025-07-02T00:00:00Z';
    const tJump0 = performance.now();
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/seek', 'POST', {
      replay_id: replayId,
      target_utc: jumpTargetIso,
    });
    await waitUntil(
      () =>
        cdp.eval(`Boolean(document.querySelector('[data-testid="replay-clock"]')?.textContent?.includes('2025-07-02') || document.querySelector('[data-testid="replay-clock"]')?.textContent?.includes('02-07-2025') || document.querySelector('[data-testid="replay-clock"]')?.textContent?.includes('Jul'))`),
      '1-month forward jump rendered',
      45_000,
      25,
    );
    await cdp.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const forwardJump1MonthMs = Math.round((performance.now() - tJump0) * 10) / 10;

    // 5. 1-week rewind
    const rewindTargetIso = '2025-06-25T00:00:00Z';
    const tRewind0 = performance.now();
    await apiJson(config.baseUrl, config.token, '/api/v1/replay/seek', 'POST', {
      replay_id: replayId,
      target_utc: rewindTargetIso,
    });
    try {
      await waitUntil(
        () =>
          cdp.eval(`Boolean(document.querySelector('[data-testid="replay-clock"]')?.textContent?.includes('2025-06-25') || document.querySelector('[data-testid="replay-clock"]')?.textContent?.includes('25-06-2025'))`),
        '1-week rewind rendered',
        45_000,
        25,
      );
    } catch (err) {
      const diag = await cdp.eval(`({ clock: document.querySelector('[data-testid="replay-clock"]')?.textContent ?? null, errors: window.__kandelaBenchErrors ?? [] })`);
      console.error('[bench-diag] rewind timeout diag:', JSON.stringify(diag));
      throw err;
    }
    await cdp.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const rewind1WeekMs = Math.round((performance.now() - tRewind0) * 10) / 10;

    // 6. Heavy 60 bars/s Replay Benchmark / Soak
    await cdp.eval(`(() => {
      window.__kandelaBench.resetLongTasks();
      window.__kandelaBench.paintDeltas = [];
      const clock = document.querySelector('[data-testid="replay-clock"]');
      if (window.__kandelaBench.obs) window.__kandelaBench.obs.disconnect();
      const obs = new MutationObserver(() => {
        const tObs = performance.now();
        requestAnimationFrame(() => {
          window.__kandelaBench.paintDeltas.push(Math.round((performance.now() - tObs) * 100) / 100);
        });
      });
      if (clock) obs.observe(clock, { childList: true, characterData: true, subtree: true });
      window.__kandelaBench.obs = obs;

      const sel = document.querySelector('select[aria-label="Replay speed"]');
      if (sel) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, '60');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    })()`);
    await sleep(200);

    const memorySamples = [];
    const sampleIntervalMs = opts.durationSec >= 120 ? 30_000 : 3_000;
    await cdp.eval(`document.querySelector('button[aria-label="Play replay"]')?.click()`);

    const soakStartMs = Date.now();
    const soakEndMs = soakStartMs + opts.durationSec * 1000;
    while (Date.now() < soakEndMs) {
      const waitChunk = Math.min(sampleIntervalMs, Math.max(100, soakEndMs - Date.now()));
      await sleep(waitChunk);
      const elapsedS = Math.round((Date.now() - soakStartMs) / 1000);
      const heap = await cdp.getJsHeapMb();
      const osMem = await sampleProcessMemoryMb(electronChild.pid);
      const batchStats = await cdp.eval(`(() => {
        const arr = window.__kandelaBench.paintDeltas.splice(0, window.__kandelaBench.paintDeltas.length);
        return arr;
      })()`);
      const s = summarize(batchStats);
      memorySamples.push({
        elapsedS,
        jsHeapUsedMb: heap.usedMb,
        jsHeapTotalMb: heap.totalMb,
        electronRssMb: osMem.electronTotalRssMb,
        sidecarRssMb: osMem.sidecarRssMb,
        windowPaintSamples: s.count,
        windowMedianMs: s.medianMs,
        windowP95Ms: s.p95Ms,
        windowMaxMs: s.maxMs,
      });
      console.log(
        `[bench t=${elapsedS}s] median=${s.medianMs}ms max=${s.maxMs}ms n=${s.count} | heap=${heap.usedMb}MB electronRss=${osMem.electronTotalRssMb}MB sidecarRss=${osMem.sidecarRssMb}MB`,
      );
    }

    await cdp.eval(`document.querySelector('button[aria-label="Pause replay"]')?.click()`);
    await sleep(300);

    const leftoverDeltas = await cdp.eval(`window.__kandelaBench.paintDeltas.slice()`);
    const replayLongTasks = await cdp.eval(`window.__kandelaBench.longTasks.slice()`);
    await cdp.eval(`window.__kandelaBench.obs?.disconnect()`);

    // Aggregate per-window paint stats cleanly
    const allMedians = memorySamples.filter((m) => m.windowPaintSamples > 0).map((m) => m.windowMedianMs);
    const allMaxes = [
      ...memorySamples.filter((m) => m.windowPaintSamples > 0).map((m) => m.windowMaxMs),
      ...leftoverDeltas,
    ];
    const totalSamples =
      memorySamples.reduce((acc, m) => acc + m.windowPaintSamples, 0) + leftoverDeltas.length;

    const warmupIdx = opts.durationSec >= 180 ? Math.min(3, Math.max(1, memorySamples.length - 2)) : 0;
    const refSample = memorySamples[warmupIdx] ?? memorySamples[0];
    const lastSample = memorySamples[memorySamples.length - 1];
    const pctDrift = (a, b) => (a > 0 ? Math.round(((b - a) / a) * 1000) / 10 : 0);

    const report = {
      mode: opts.mode,
      durationSec: opts.durationSec,
      coldStartToDashboardMs,
      sessionOpenMs,
      sessionOpenLongTasks,
      tfColdMs: tfCold,
      tfWarmMs: tfWarm,
      tfWarmMedianMs,
      tfWarmMaxMs,
      forwardJump1MonthMs,
      rewind1WeekMs,
      replay60Bps: {
        totalPaintSamples: totalSamples,
        medianWindowMedianMs: summarize(allMedians).medianMs,
        maxPaintMs: allMaxes.length ? Math.max(...allMaxes) : 0,
        longTaskCount: replayLongTasks.length,
        longTaskMaxMs: replayLongTasks.length
          ? Math.max(...replayLongTasks.map((x) => x.duration))
          : 0,
        sampleCount: memorySamples.length,
        warmupRefElapsedS: refSample?.elapsedS ?? 0,
        jsHeapStartMb: refSample?.jsHeapUsedMb ?? 0,
        jsHeapEndMb: lastSample?.jsHeapUsedMb ?? 0,
        jsHeapDriftPct: pctDrift(refSample?.jsHeapUsedMb ?? 0, lastSample?.jsHeapUsedMb ?? 0),
        electronRssStartMb: refSample?.electronRssMb ?? 0,
        electronRssEndMb: lastSample?.electronRssMb ?? 0,
        electronRssDriftPct: pctDrift(refSample?.electronRssMb ?? 0, lastSample?.electronRssMb ?? 0),
        sidecarRssStartMb: refSample?.sidecarRssMb ?? 0,
        sidecarRssEndMb: lastSample?.sidecarRssMb ?? 0,
        sidecarRssDriftPct: pctDrift(refSample?.sidecarRssMb ?? 0, lastSample?.sidecarRssMb ?? 0),
        memorySamples,
      },
      consoleErrors: cdp.consoleErrors,
      pageExceptions: cdp.pageExceptions,
    };

    const outPath = opts.outJson || resolve(runDataDir, `phase11_bench_${opts.mode}.json`);
    writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log('\n=== PHASE 11 BENCHMARK REPORT ===');
    console.log(JSON.stringify({ ...report, replay60Bps: { ...report.replay60Bps, memorySamples: `[${memorySamples.length} samples]` } }, null, 2));
    console.log(`Saved full JSON to: ${outPath}`);

    cdp.close();
    cdp = null;
    electronChild.kill('SIGTERM');
    await sleep(1800);
    killProcessTreeWin(electronChild.pid);
    electronChild = null;
    const orphans = countPythonProcessesWithCmdline(runDataDir);
    if (orphans !== 0) {
      throw new Error(`Expected 0 orphan python processes, found ${orphans}`);
    }
  } finally {
    if (cdp) cdp.close();
    if (electronChild?.pid) killProcessTreeWin(electronChild.pid);
    if (!opts.keepTemp) {
      try {
        rmSync(runTmp, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup races
      }
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
