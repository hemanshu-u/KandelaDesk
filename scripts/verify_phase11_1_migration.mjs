import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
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
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const desktopDir = resolve(rootDir, 'apps', 'desktop');
const backendDir = resolve(rootDir, 'backend');
const pythonExe = resolve(backendDir, '.venv', 'Scripts', 'python.exe');
const electronExe = require(resolve(rootDir, 'node_modules', 'electron'));

function assert(cond, message) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function cleanElectronEnv(extraEnv = {}) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const key of Object.keys(env)) {
    if (key.startsWith('ASTRA_') || key.startsWith('KANDELA_')) {
      delete env[key];
    }
  }
  return {
    ...env,
    KANDELA_HEADLESS_TEST: '1',
    KANDELA_SUPPRESS_OS_NOTIFICATIONS: '1',
    ...extraEnv,
  };
}

function getFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close((err) => (err ? rejectPort(err) : resolvePort(addr.port)));
    });
  });
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function snapshotTreeHashes(dirPath) {
  const out = {};
  if (!existsSync(dirPath)) return out;
  const walk = (curr) => {
    const entries = readdirSync(curr, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      const full = join(curr, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out[relative(dirPath, full).replace(/\\/g, '/')] = {
          size: statSync(full).size,
          sha256: sha256File(full),
        };
      }
    }
  };
  walk(dirPath);
  return out;
}

function assertTreesIdentical(before, after, label) {
  const bKeys = Object.keys(before).sort();
  const aKeys = Object.keys(after).sort();
  assert(
    JSON.stringify(bKeys) === JSON.stringify(aKeys),
    `${label}: file list changed (before=${bKeys.length}, after=${aKeys.length})`
  );
  for (const key of bKeys) {
    assert(
      before[key].sha256 === after[key].sha256 && before[key].size === after[key].size,
      `${label}: file modified at ${key}`
    );
  }
}

function listKandelaPythonPids(marker, excludePids = new Set()) {
  if (process.platform !== 'win32') return [];
  try {
    const psCmd =
      'Get-CimInstance Win32_Process | ' +
      "Where-Object { $_.Name -like 'python*' -and $_.CommandLine -like '*app.run_sidecar*' } | " +
      'Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress';
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
      encoding: 'utf8',
    }).trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const normMarker = String(marker).toLowerCase();
    return items
      .filter((item) => {
        const pid = Number(item.ProcessId);
        if (!Number.isFinite(pid) || excludePids.has(pid)) return false;
        const cmd = String(item.CommandLine || '').toLowerCase();
        return normMarker === '__all__' || cmd.includes(normMarker);
      })
      .map((item) => Number(item.ProcessId));
  } catch {
    return [];
  }
}

function killPidTree(pid) {
  if (!pid || process.platform !== 'win32') return;
  try {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    // already exited
  }
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP error: ${JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
      }
    });
    ws.addEventListener('close', () => {
      for (const [, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('CDP WebSocket closed'));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP connect timeout')), 10_000);
      ws.addEventListener('open', () => {
        clearTimeout(t);
        res();
      });
      ws.addEventListener('error', () => {
        clearTimeout(t);
        rej(new Error('CDP WebSocket connect error'));
      });
    });
    const cdp = new CdpSession(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    return cdp;
  }

  send(method, params = {}, timeoutMs = 15_000) {
    return new Promise((res, rej) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`CDP timeout waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: res, reject: rej, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const detail =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        JSON.stringify(res.exceptionDetails);
      throw new Error(`Renderer eval exception: ${detail}`);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitUntil(fn, label, timeoutMs = 45_000, pollMs = 180) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(pollMs);
  }
  throw new Error(
    `Timed out waiting for: ${label}${lastErr ? ` (last error: ${lastErr.message})` : ''}`
  );
}

async function connectMainWindowCdp(debugPort, timeoutMs = 60_000) {
  return waitUntil(async () => {
    const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    if (!resp.ok) return null;
    const targets = await resp.json();
    const candidate = targets.find(
      (t) =>
        t.type === 'page' &&
        t.webSocketDebuggerUrl &&
        typeof t.url === 'string' &&
        !t.url.startsWith('data:text/html') &&
        (t.url.includes('index.html') || t.url.startsWith('http://') || t.url.startsWith('file://'))
    );
    if (!candidate) return null;
    const cdp = await CdpSession.connect(candidate.webSocketDebuggerUrl);
    try {
      const ready = await cdp.eval(`(() => {
        const text = document.body ? document.body.innerText : '';
        return text.includes('Backend: Connected') && typeof window.kandelaDesktop !== 'undefined';
      })()`);
      if (ready) return cdp;
    } catch {
      // target may still be hydrating or navigating
    }
    cdp.close();
    return null;
  }, 'main KandelaDesk window with Backend: Connected', timeoutMs, 250);
}

async function connectDataHtmlDialogCdp(debugPort, markerText, timeoutMs = 30_000) {
  return waitUntil(async () => {
    const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    if (!resp.ok) return null;
    const targets = await resp.json();
    const dataPages = targets.filter(
      (t) =>
        t.type === 'page' &&
        t.webSocketDebuggerUrl &&
        typeof t.url === 'string' &&
        t.url.startsWith('data:text/html')
    );
    for (const target of dataPages) {
      let cdp = null;
      try {
        cdp = await CdpSession.connect(target.webSocketDebuggerUrl);
        const matched = await cdp.eval(
          `document.body && document.body.innerText.includes(${JSON.stringify(markerText)})`
        );
        if (matched) return cdp;
        cdp.close();
      } catch {
        if (cdp) cdp.close();
      }
    }
    return null;
  }, `dialog containing "${markerText}"`, timeoutMs, 200);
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

async function launchElectron({ dataDir, userDataDir, env = {}, expectFailure = false }) {
  const debugPort = await getFreePort();
  const stdoutChunks = [];
  const stderrChunks = [];
  const args = [
    desktopDir,
    `--remote-debugging-port=${debugPort}`,
    '--disable-gpu',
    '--window-position=-2400,-2400',
  ];
  if (userDataDir) {
    args.push(`--user-data-dir=${userDataDir}`);
  }
  const procEnv = cleanElectronEnv({
    ...(dataDir ? { KANDELA_DATA_DIR: dataDir } : {}),
    ...env,
  });
  const proc = spawn(electronExe, args, {
    cwd: rootDir,
    env: procEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => stdoutChunks.push(d.toString()));
  proc.stderr.on('data', (d) => stderrChunks.push(d.toString()));
  let exited = false;
  let exitCode = null;
  const exitPromise = new Promise((res) => {
    proc.on('exit', (code) => {
      exited = true;
      exitCode = code;
      res(code);
    });
  });

  const stopCleanly = async (cdp, swallowExitErr = false) => {
    if (cdp) {
      try {
        await cdp.eval('window.close()');
      } catch {
        // window closing closes ws
      }
      cdp.close();
    } else if (!exited) {
      killPidTree(proc.pid);
    }
    const code = await Promise.race([
      exitPromise,
      sleep(15_000).then(() => 'TIMEOUT'),
    ]);
    if (code === 'TIMEOUT') {
      killPidTree(proc.pid);
      await exitPromise;
      if (!swallowExitErr) throw new Error('Electron did not exit within 15s');
      return -1;
    }
    if (!swallowExitErr && !expectFailure && code !== 0) {
      throw new Error(
        `Electron exited with non-zero code ${code}\nSTDERR:\n${stderrChunks.join('')}\nSTDOUT:\n${stdoutChunks.join('')}`
      );
    }
    return code;
  };

  return {
    proc,
    debugPort,
    exitPromise,
    hasExited: () => exited,
    getExitCode: () => exitCode,
    stopCleanly,
    getOutput: () => ({ stdout: stdoutChunks.join(''), stderr: stderrChunks.join('') }),
  };
}

function seedRealisticOldData(oldDataDir) {
  const pyScript = `
import json, os, pathlib, sqlite3, time
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient
from app.core.config import Settings
from app.main import create_app

old_dir = pathlib.Path(os.environ["KANDELA_DATA_DIR"])
csv_path = old_dir / "source_xauusd_1m.csv"
old_dir.mkdir(parents=True, exist_ok=True)
start = datetime(2025, 4, 1, 9, 0, tzinfo=timezone.utc)
lines = ["timestamp,open,high,low,close,volume"]
price = 2900.0
for i in range(240):
    ts = (start + timedelta(minutes=i)).strftime("%Y-%m-%d %H:%M:%S")
    o = round(price, 2)
    h = round(o + 1.25, 2)
    l = round(o - 0.85, 2)
    c = round(o + (0.35 if i % 3 else -0.20), 2)
    price = c
    lines.append(f"{ts},{o},{h},{l},{c},{120 + i}")
csv_path.write_text("\\n".join(lines) + "\\n", encoding="utf-8")

tok = os.environ["KANDELA_AUTH_TOKEN"]
headers = {"X-Kandela-Token": tok}
r_start = "2025-04-01T09:00:00Z"
r_end = "2025-04-01T12:30:00Z"
rep_start = "2025-04-01T09:10:00Z"

with TestClient(create_app(Settings(data_dir=old_dir, auth_token=tok), console_logging=False)) as client:
    client.app.state.session_repo._blob_threshold_bytes = 0
    imp = client.post(
        "/api/v1/data/imports",
        headers=headers,
        json={
            "files": [
                {
                    "file_path": str(csv_path),
                    "symbol": "XAUUSD",
                    "source_name": "p111-e2e-fixture",
                    "source_timezone": "UTC",
                }
            ]
        },
    )
    assert imp.status_code in (200, 201, 202), imp.text
    job_id = imp.json()["job_id"]
    for _ in range(120):
        st = client.get(f"/api/v1/data/imports/{job_id}", headers=headers).json()
        if st["status"] in {"completed", "failed"}:
            assert st["status"] == "completed", st
            break
        time.sleep(0.05)

    s_tpl = client.post(
        "/api/v1/session-templates",
        headers=headers,
        json={"name": "KD Migration Template", "config": {"timeframe": "1m", "starting_balance": "50000.00", "leverage": 100}},
    )
    assert s_tpl.status_code in (200, 201), s_tpl.text
    c_tpl = client.post(
        "/api/v1/chart-templates",
        headers=headers,
        json={
            "name": "KD Migration Chart",
            "config": {"scale_mode": "normal", "auto_scale": True, "invert_scale": False, "indicators": []},
        },
    )
    assert c_tpl.status_code in (200, 201), c_tpl.text

    s1_resp = client.post(
        "/api/v1/sessions",
        headers=headers,
        json={
            "name": "Breakout Alpha",
            "strategy_name": "Breakout",
            "symbol": "XAUUSD",
            "timeframe": "1m",
            "date_range_start_utc": r_start,
            "date_range_end_utc": r_end,
            "replay_start_utc": rep_start,
        },
    )
    assert s1_resp.status_code in (200, 201), s1_resp.text
    s1_id = s1_resp.json()["session"]["id"]
    o1 = client.post(f"/api/v1/sessions/{s1_id}/open", headers=headers).json()
    rid1 = o1["replay_state"]["state"]["replay_id"]

    step0 = client.post("/api/v1/replay/step", headers=headers, json={"replay_id": rid1, "direction": "forward", "steps": 8})
    assert step0.status_code == 200, step0.text
    t1 = client.post(
        "/api/v1/trading/orders",
        headers=headers,
        json={
            "replay_id": rid1,
            "symbol": "XAUUSD",
            "side": "buy",
            "order_type": "market",
            "volume": "0.10",
        },
    )
    assert t1.status_code in (200, 201), t1.text
    pos1_id = t1.json()["state"]["open_positions"][0]["id"]
    step1 = client.post("/api/v1/replay/step", headers=headers, json={"replay_id": rid1, "direction": "forward", "steps": 4})
    assert step1.status_code == 200, step1.text
    close1 = client.post(f"/api/v1/trading/positions/{pos1_id}/close", headers=headers, json={"replay_id": rid1})
    assert close1.status_code == 200, close1.text

    t2 = client.post(
        "/api/v1/trading/orders",
        headers=headers,
        json={
            "replay_id": rid1,
            "symbol": "XAUUSD",
            "side": "buy",
            "order_type": "market",
            "volume": "0.15",
        },
    )
    assert t2.status_code in (200, 201), t2.text
    step2 = client.post("/api/v1/replay/step", headers=headers, json={"replay_id": rid1, "direction": "forward", "steps": 3})
    assert step2.status_code == 200, step2.text

    j_resp = client.put(
        f"/api/v1/journal/sessions/{s1_id}/positions/{pos1_id}",
        headers=headers,
        json={
            "note": "Clean migrated breakout note",
            "tags": ["breakout"],
            "emotion": "calm",
            "confidence_rating": 5,
            "setup_label": "London Open",
        },
    )
    assert j_resp.status_code == 200, j_resp.text

    d1 = client.post(
        "/api/v1/drawings",
        headers=headers,
        json={
            "scope_type": "session",
            "session_id": s1_id,
            "symbol": "XAUUSD",
            "tool_type": "horizontal_line",
            "name": "Migrated Key Level",
            "anchors": [{"time_utc": rep_start, "price": "2902.00"}],
        },
    )
    assert d1.status_code in (200, 201), d1.text

    save1 = client.post(f"/api/v1/sessions/{s1_id}/save", headers=headers)
    assert save1.status_code == 200, save1.text
    state1 = client.get("/api/v1/trading/state", params={"replay_id": rid1}, headers=headers).json()
    hist1 = client.get("/api/v1/trading/history", params={"replay_id": rid1}, headers=headers).json()
    rep1 = client.get("/api/v1/replay/state", params={"replay_id": rid1}, headers=headers).json()
    j1 = client.get(f"/api/v1/journal/sessions/{s1_id}", headers=headers).json()
    drw1 = client.get(
        "/api/v1/drawings",
        params={"scope_type": "session", "symbol": "XAUUSD", "session_id": s1_id},
        headers=headers,
    ).json()

    s2_resp = client.post(
        "/api/v1/sessions",
        headers=headers,
        json={
            "name": "Mean Revert Beta",
            "strategy_name": "MeanRevert",
            "symbol": "XAUUSD",
            "timeframe": "1m",
            "date_range_start_utc": r_start,
            "date_range_end_utc": r_end,
            "replay_start_utc": "2025-04-01T10:00:00Z",
        },
    )
    assert s2_resp.status_code in (200, 201), s2_resp.text
    s2_id = s2_resp.json()["session"]["id"]
    o2 = client.post(f"/api/v1/sessions/{s2_id}/open", headers=headers).json()
    rid2 = o2["replay_state"]["state"]["replay_id"]
    client.post("/api/v1/replay/step", headers=headers, json={"replay_id": rid2, "direction": "forward", "steps": 5})
    d2 = client.post(
        "/api/v1/drawings",
        headers=headers,
        json={
            "scope_type": "session",
            "session_id": s2_id,
            "symbol": "XAUUSD",
            "tool_type": "horizontal_line",
            "name": "Beta Level",
            "anchors": [{"time_utc": "2025-04-01T10:05:00Z", "price": "2905.00"}],
        },
    )
    assert d2.status_code in (200, 201), d2.text
    client.post(f"/api/v1/sessions/{s2_id}/save", headers=headers)
    client.post("/api/v1/sessions/close-active", headers=headers)

for sub, fname, content in [
    ("cache", "sample.cache", "cached-bytes"),
    ("backups", "backup-01.json", '{"backup":true}'),
    ("exports", "report.csv", "id,pnl\\n1,12.5\\n"),
    ("logs", "legacy.log", "old log line\\n"),
]:
    (old_dir / sub).mkdir(parents=True, exist_ok=True)
    (old_dir / sub / fname).write_text(content, encoding="utf-8")

# Inject a legacy TradingAstra internal path in imported source metadata to test path repair too.
db_path = old_dir / "db" / "trading_astra.db"
with sqlite3.connect(str(db_path)) as conn:
    conn.execute("UPDATE data_sources SET file_path = ? WHERE file_path = ?", (
        str(old_dir / "cache" / "sample.cache"), str(csv_path)
    ))
    conn.commit()

out = {
    "session1": {
        "id": s1_id,
        "name": "Breakout Alpha",
        "cursor_utc": rep1["state"]["cursor_utc"],
        "balance": state1["account"]["balance"],
        "open_positions": [
            {"side": p["side"], "volume": p["volume"], "open_price": p["open_price"]}
            for p in state1["open_positions"]
        ],
        "closed_trades_count": hist1["total_closed_positions"],
        "closed_trade_pnl": hist1["closed_positions"][0]["realized_pnl"] if hist1["closed_positions"] else None,
        "journal_count": len(j1["entries"]),
        "drawings_count": len(drw1["drawings"]),
    },
    "session2": {
        "id": s2_id,
        "name": "Mean Revert Beta",
    },
}
print(json.dumps(out))
`;
  const raw = execFileSync(pythonExe, ['-c', pyScript], {
    cwd: backendDir,
    env: cleanElectronEnv({
      PYTHONPATH: backendDir,
      KANDELA_DATA_DIR: oldDataDir,
      KANDELA_AUTH_TOKEN: 'seed-tok',
    }),
    encoding: 'utf8',
  });
  return JSON.parse(raw.trim().split('\n').pop());
}

async function seedLegacyUserData(tempRoot, baselinePids) {
  const throwawayDataDir = join(tempRoot, '_seed_throwaway_data');
  const oldUserDataDir = join(tempRoot, 'old_userdata');
  mkdirSync(throwawayDataDir, { recursive: true });
  mkdirSync(oldUserDataDir, { recursive: true });

  const session = await launchElectron({
    dataDir: throwawayDataDir,
    userDataDir: oldUserDataDir,
  });
  let cdp = null;
  try {
    cdp = await connectMainWindowCdp(session.debugPort);
    await waitUntil(
      () => cdp.eval(`localStorage.getItem('kandela.storageKeysMigrated.v1') === '1'`),
      'initial app storage startup settle'
    );
    await sleep(600);
    await cdp.eval(`(() => {
      localStorage.clear();
      localStorage.setItem('astra.layoutPrefs.v1', JSON.stringify({ watchlistOpen: false, sidebarExpanded: true }));
      localStorage.setItem('astra:e2eTestKey', 'legacy-p11-1-val');
    })()`);
    await sleep(800);
  } finally {
    await session.stopCleanly(cdp);
  }
  await sleep(300);
  const leftovers = listKandelaPythonPids(throwawayDataDir, baselinePids);
  assert(leftovers.length === 0, `seedLegacyUserData left backend PIDs: ${leftovers.join(',')}`);
  rmSync(throwawayDataDir, { recursive: true, force: true });
  return oldUserDataDir;
}

async function runTestFreshInstall(tempRoot, baselinePids) {
  console.log('\n[1/7] Fresh install (no old TradingAstra data)...');
  const dataDir = join(tempRoot, 'fresh_data');
  const userDataDir = join(tempRoot, 'fresh_userdata');
  const statusFile = join(tempRoot, 'fresh_status.json');
  const session = await launchElectron({
    dataDir,
    userDataDir,
    env: { KANDELA_TEST_MIGRATION_STATUS_FILE: statusFile },
  });
  let cdp = null;
  let testErr = null;
  try {
    cdp = await connectMainWindowCdp(session.debugPort);
    const title = await cdp.eval('document.title');
    assert(title === 'KandelaDesk', `Expected document.title "KandelaDesk", got ${JSON.stringify(title)}`);
    assert(!existsSync(join(dataDir, 'migration_marker.json')), 'Fresh install should not write migration_marker.json');
    const st = JSON.parse(readFileSync(statusFile, 'utf8'));
    assert(st.state === 'fresh', `Expected fresh migration state, got ${JSON.stringify(st)}`);

    await cdp.eval(`document.querySelector('button[aria-label="Settings"]').click()`);
    await waitUntil(() => cdp.eval(`!!document.querySelector('[data-testid="settings-nav-advanced"]')`), 'Settings Advanced nav');
    await cdp.eval(`document.querySelector('[data-testid="settings-nav-advanced"]').click()`);
    const noneText = await waitUntil(
      () => cdp.eval(`document.querySelector('[data-testid="old-data-none-msg"]')?.innerText`),
      'old-data-none-msg text'
    );
    assert(noneText.includes('No legacy Trading Astra'), `Unexpected none text: ${noneText}`);
  } catch (err) {
    testErr = err;
    throw err;
  } finally {
    await session.stopCleanly(cdp, Boolean(testErr));
  }
  await sleep(300);
  const leftovers = listKandelaPythonPids(dataDir, baselinePids);
  assert(leftovers.length === 0, `Fresh install left backend PIDs: ${leftovers.join(',')}`);
  console.log('  PASS: Fresh install skipped migration cleanly and booted KandelaDesk.');
}

async function runTestExistingDataMigration(tempRoot, oldDataDir, oldUserDataDir, expected, oldTreeBefore, baselinePids) {
  console.log('\n[2/7] First-launch copy-verify migration + session resume parity + UI checks...');
  const newDataDir = join(tempRoot, 'new_data');
  const newUserDataDir = join(tempRoot, 'new_userdata');
  const statusFile = join(tempRoot, 'm1_status.json');

  const session = await launchElectron({
    dataDir: newDataDir,
    userDataDir: newUserDataDir,
    env: {
      KANDELA_MIGRATION_OLD_DATA_DIR: oldDataDir,
      KANDELA_MIGRATION_OLD_USERDATA_DIR: oldUserDataDir,
      KANDELA_TEST_MIGRATION_STATUS_FILE: statusFile,
    },
  });

  let cdp = null;
  try {
    cdp = await connectMainWindowCdp(session.debugPort, 90_000);
    const title = await cdp.eval('document.title');
    assert(title === 'KandelaDesk', `Expected title "KandelaDesk", got ${JSON.stringify(title)}`);

    // Verify old data folder completely untouched
    const oldTreeAfter = snapshotTreeHashes(oldDataDir);
    assertTreesIdentical(oldTreeBefore, oldTreeAfter, 'old_data after first-launch migration');

    // Verify migration marker and recorded counts/hashes
    const markerPath = join(newDataDir, 'migration_marker.json');
    assert(existsSync(markerPath), 'Missing migration_marker.json in new_data');
    const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
    assert(marker.status === 'completed', `Unexpected marker status: ${marker.status}`);
    assert(marker.sessions_checked === 2 && marker.sessions_openable === 2, `Expected 2/2 openable sessions, got ${marker.sessions_checked}/${marker.sessions_openable}`);
    assert(Object.keys(marker.sqlite_hashes || {}).length >= 1, 'Expected sqlite_hashes in marker');
    assert(Object.keys(marker.session_state_hashes || {}).length >= 2, `Expected >= 2 session_state_hashes in marker, got ${JSON.stringify(marker.session_state_hashes)}`);
    assert(marker.journal_entries_count >= 1, `Expected journal_entries_count >= 1, got ${marker.journal_entries_count}`);
    assert(marker.drawings_count >= 2, `Expected drawings_count >= 2, got ${marker.drawings_count}`);
    assert(marker.templates_count >= 2, `Expected templates_count >= 2, got ${marker.templates_count}`);
    assert(Array.isArray(marker.path_rewrites) && marker.path_rewrites.length >= 1, 'Expected legacy internal path rewrite report');

    const status = JSON.parse(readFileSync(statusFile, 'utf8'));
    assert(status.state === 'migrated', `Expected status.state === "migrated", got ${JSON.stringify(status)}`);

    // Verify renderer localStorage migration ran (astra.* / astra:* -> kandela.* / kandela:*)
    const lsCheck = await cdp.eval(`({
      kandelaPrefs: localStorage.getItem('kandela.layoutPrefs.v1'),
      kandelaColon: localStorage.getItem('kandela:e2eTestKey'),
      oldPrefs: localStorage.getItem('astra.layoutPrefs.v1'),
      oldColon: localStorage.getItem('astra:e2eTestKey'),
    })`);
    assert(lsCheck.kandelaPrefs && lsCheck.kandelaPrefs.includes('"watchlistOpen":false'), `Expected migrated kandela.layoutPrefs.v1, got ${JSON.stringify(lsCheck)}`);
    assert(lsCheck.kandelaColon === 'legacy-p11-1-val', `Expected migrated kandela:e2eTestKey, got ${JSON.stringify(lsCheck)}`);
    assert(lsCheck.oldPrefs === null && lsCheck.oldColon === null, `Expected legacy astra keys removed, got ${JSON.stringify(lsCheck)}`);

    // Verify Dashboard lists both sessions
    await cdp.eval(`document.querySelector('button[aria-label="Dashboard"]').click()`);
    await waitUntil(async () => {
      const txt = await cdp.eval('document.body.innerText');
      return txt.includes('Breakout Alpha') && txt.includes('Mean Revert Beta');
    }, 'Dashboard displays both migrated sessions');

    // Click Open on Breakout Alpha session card and verify state via backend API
    const clickedOpen = await cdp.eval(`(() => {
      const cards = Array.from(document.querySelectorAll('.session-card'));
      const card = cards.find((c) => c.innerText.includes('Breakout Alpha'));
      if (!card) return false;
      const btn = Array.from(card.querySelectorAll('button')).find((b) =>
        ['Open', 'Resume', 'View Chart'].some((lbl) => b.innerText.includes(lbl))
      );
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert(clickedOpen, 'Could not find Open button on Breakout Alpha card');

    const sidecar = await cdp.eval('window.kandelaDesktop.getSidecarStatus()');
    const backendBase = sidecar?.config?.baseUrl;
    const backendTok = sidecar?.config?.token;
    assert(backendBase && backendTok, `Missing sidecar config: ${JSON.stringify(sidecar)}`);

    const liveSession = await waitUntil(async () => {
      const r = await fetch(`${backendBase}/api/v1/sessions/active`, {
        headers: { 'X-Kandela-Token': backendTok },
      });
      if (!r.ok) return null;
      const j = await r.json();
      return j.active && j.session && j.session.id === expected.session1.id ? j : null;
    }, 'active migrated Session 1');

    const rid = liveSession.replay_id;
    const [repRes, stateRes, histRes, jrnRes, drwRes] = await Promise.all([
      fetch(`${backendBase}/api/v1/replay/state?replay_id=${encodeURIComponent(rid)}`, {
        headers: { 'X-Kandela-Token': backendTok },
      }).then((r) => r.json()),
      fetch(`${backendBase}/api/v1/trading/state?replay_id=${encodeURIComponent(rid)}`, {
        headers: { 'X-Kandela-Token': backendTok },
      }).then((r) => r.json()),
      fetch(`${backendBase}/api/v1/trading/history?replay_id=${encodeURIComponent(rid)}`, {
        headers: { 'X-Kandela-Token': backendTok },
      }).then((r) => r.json()),
      fetch(`${backendBase}/api/v1/journal/sessions/${expected.session1.id}`, {
        headers: { 'X-Kandela-Token': backendTok },
      }).then((r) => r.json()),
      fetch(
        `${backendBase}/api/v1/drawings?scope_type=session&symbol=XAUUSD&session_id=${encodeURIComponent(expected.session1.id)}`,
        { headers: { 'X-Kandela-Token': backendTok } }
      ).then((r) => r.json()),
    ]);

    assert(repRes.state.cursor_utc === expected.session1.cursor_utc, `Cursor UTC mismatch: ${repRes.state.cursor_utc} vs ${expected.session1.cursor_utc}`);
    assert(String(stateRes.account.balance) === String(expected.session1.balance), `Balance mismatch: ${stateRes.account.balance} vs ${expected.session1.balance}`);
    assert(stateRes.open_positions.length === expected.session1.open_positions.length, 'Open positions count mismatch');
    assert(String(stateRes.open_positions[0].open_price) === String(expected.session1.open_positions[0].open_price), 'Open position price mismatch');
    assert(histRes.total_closed_positions === expected.session1.closed_trades_count, 'Closed history count mismatch');
    assert(String(histRes.closed_positions[0].realized_pnl) === String(expected.session1.closed_trade_pnl), 'Closed trade PnL mismatch');
    assert(jrnRes.entries.length === expected.session1.journal_count, 'Journal count mismatch');
    assert(drwRes.drawings.length === expected.session1.drawings_count, 'Drawings count mismatch');

    // Open About & licenses modal
    await cdp.eval(`document.querySelector('[data-testid="sidebar-help-btn"]').click()`);
    await waitUntil(() => cdp.eval(`!!document.querySelector('[data-testid="help-item-about"]')`), 'help-item-about');
    await cdp.eval(`document.querySelector('[data-testid="help-item-about"]').click()`);
    const aboutText = await waitUntil(
      () => cdp.eval(`document.querySelector('[data-testid="about-licenses-modal"]')?.innerText`),
      'about-licenses-modal'
    );
    assert(aboutText.includes('KandelaDesk - Offline Bar Replay & Backtesting Workstation'), 'About modal missing subtitle');
    assert(aboutText.includes('GPL-3.0-or-later'), 'About modal missing GPL-3.0-or-later');
    assert(aboutText.includes('[Your Name]'), 'About modal missing AUTHOR_NAME placeholder');
    assert(aboutText.includes('TradingView Lightweight Charts'), 'About modal missing Lightweight Charts attribution');
    await cdp.eval(`document.querySelector('[data-testid="about-licenses-modal"] button[aria-label="Close"]')?.click() || document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

    // Open Settings -> Advanced -> verify Old data from Trading Astra section
    await cdp.eval(`document.querySelector('button[aria-label="Settings"]').click()`);
    await waitUntil(() => cdp.eval(`!!document.querySelector('[data-testid="settings-nav-advanced"]')`), 'settings-nav-advanced');
    await cdp.eval(`document.querySelector('[data-testid="settings-nav-advanced"]').click()`);
    const cardInfo = await waitUntil(async () => {
      return cdp.eval(`(() => {
        const badge = document.querySelector('[data-testid="old-data-migration-badge"]');
        const sizeEl = document.querySelector('[data-testid="old-data-size"]');
        const delBtn = document.querySelector('[data-testid="delete-old-data-btn"]');
        if (!badge || !sizeEl || !delBtn) return null;
        return { badge: badge.innerText, size: sizeEl.innerText, disabled: delBtn.disabled };
      })()`);
    }, 'Old data from Trading Astra verified card');
    assert(cardInfo.badge.includes('Verified Migration'), `Expected Verified Migration badge, got ${cardInfo.badge}`);
    assert(!cardInfo.disabled, 'Delete old data button should be enabled after verified migration');
    console.log(
      `  PASS: Migrated ${marker.file_count} files (${marker.total_bytes} bytes), 2/2 sessions resumed identically, old_data untouched.`
    );
  } finally {
    await session.stopCleanly(cdp);
  }
  await sleep(300);
  const leftovers = listKandelaPythonPids(newDataDir, baselinePids);
  assert(leftovers.length === 0, `Migration run left backend PIDs: ${leftovers.join(',')}`);
  return { newDataDir, newUserDataDir };
}

async function runTestSecondLaunchIdempotent(tempRoot, newDataDir, newUserDataDir, oldDataDir, oldUserDataDir, baselinePids) {
  console.log('\n[3/7] Second launch idempotency (no-op)...');
  const statusFile = join(tempRoot, 'm2_status.json');
  const session = await launchElectron({
    dataDir: newDataDir,
    userDataDir: newUserDataDir,
    env: {
      KANDELA_MIGRATION_OLD_DATA_DIR: oldDataDir,
      KANDELA_MIGRATION_OLD_USERDATA_DIR: oldUserDataDir,
      KANDELA_TEST_MIGRATION_STATUS_FILE: statusFile,
    },
  });
  let cdp = null;
  try {
    cdp = await connectMainWindowCdp(session.debugPort);
    const st = JSON.parse(readFileSync(statusFile, 'utf8'));
    assert(st.state === 'noop', `Expected noop on 2nd launch, got ${JSON.stringify(st)}`);
  } finally {
    await session.stopCleanly(cdp);
  }
  await sleep(300);
  const leftovers = listKandelaPythonPids(newDataDir, baselinePids);
  assert(leftovers.length === 0, `2nd launch left backend PIDs: ${leftovers.join(',')}`);
  console.log('  PASS: Second launch cleanly no-oped migration.');
}

async function runTestConflictPrompt(tempRoot, oldDataDir, oldUserDataDir, oldTreeBefore, baselinePids) {
  console.log('\n[4/7] Both-folders-exist conflict prompt (never merge silently)...');
  const conflictDataDir = join(tempRoot, 'conflict_new_data');
  const conflictUserDataDir = join(tempRoot, 'conflict_new_userdata');
  const sentinelPath = join(conflictDataDir, 'sessions', 'existing-only.txt');
  mkdirSync(join(conflictDataDir, 'sessions'), { recursive: true });
  mkdirSync(conflictUserDataDir, { recursive: true });
  writeFileSync(sentinelPath, 'keep-my-existing-kandela-data', 'utf8');

  const statusFile = join(tempRoot, 'conflict_status.json');
  const session = await launchElectron({
    dataDir: conflictDataDir,
    userDataDir: conflictUserDataDir,
    env: {
      KANDELA_MIGRATION_OLD_DATA_DIR: oldDataDir,
      KANDELA_MIGRATION_OLD_USERDATA_DIR: oldUserDataDir,
      KANDELA_TEST_MIGRATION_STATUS_FILE: statusFile,
    },
  });
  let dialogCdp = null;
  let mainCdp = null;
  let testErr = null;
  try {
    dialogCdp = await connectDataHtmlDialogCdp(session.debugPort, 'folders contain data');
    const btns = await dialogCdp.eval(`({
      keep: document.getElementById('keep-btn')?.innerText,
      useOld: document.getElementById('use-old-btn')?.innerText,
    })`);
    assert(btns.keep && btns.useOld, `Conflict buttons missing: ${JSON.stringify(btns)}`);
    await dialogCdp.eval(`document.getElementById('keep-btn').click()`);
    dialogCdp.close();
    dialogCdp = null;

    mainCdp = await connectMainWindowCdp(session.debugPort);
    assert(
      readFileSync(sentinelPath, 'utf8') === 'keep-my-existing-kandela-data',
      'Existing KandelaDesk sentinel file was altered on keep_existing!'
    );
    assert(
      readdirSync(join(conflictDataDir, 'sessions')).length === 1,
      'Conflict resolution merged old session files unexpectedly!'
    );
    assertTreesIdentical(oldTreeBefore, snapshotTreeHashes(oldDataDir), 'old_data after conflict prompt');
    const st = JSON.parse(readFileSync(statusFile, 'utf8'));
    assert(st.state === 'conflict', `Expected conflict state, got ${JSON.stringify(st)}`);
  } catch (err) {
    testErr = err;
    throw err;
  } finally {
    if (dialogCdp) dialogCdp.close();
    await session.stopCleanly(mainCdp, Boolean(testErr));
  }
  await sleep(300);
  const leftovers = listKandelaPythonPids(conflictDataDir, baselinePids);
  assert(leftovers.length === 0, `Conflict run left backend PIDs: ${leftovers.join(',')}`);
  console.log('  PASS: Conflict prompt appeared, kept existing data cleanly, zero silent merge.');
}

async function runTestInterruptedCopyAndRecovery(tempRoot, oldDataDir, oldUserDataDir, oldTreeBefore, baselinePids) {
  console.log('\n[5/7] Interrupted copy failure handling + .migration.incomplete recovery...');
  const errDataDir = join(tempRoot, 'err_data');
  const errUserDataDir = join(tempRoot, 'err_userdata');
  const errStatusFile = join(tempRoot, 'err_status.json');

  // Part A: Simulated failure during copy shows Retry / Open logs / Quit and cleans partial target
  const failSession = await launchElectron({
    dataDir: errDataDir,
    userDataDir: errUserDataDir,
    expectFailure: true,
    env: {
      KANDELA_MIGRATION_OLD_DATA_DIR: oldDataDir,
      KANDELA_MIGRATION_OLD_USERDATA_DIR: oldUserDataDir,
      KANDELA_MIGRATION_SIMULATE_FAIL: 'copy',
      KANDELA_TEST_MIGRATION_STATUS_FILE: errStatusFile,
    },
  });
  let errDialogCdp = null;
  try {
    errDialogCdp = await connectDataHtmlDialogCdp(failSession.debugPort, 'Migration Failed');
    const ui = await errDialogCdp.eval(`({
      retry: document.getElementById('retry-btn')?.innerText,
      openLogs: document.getElementById('open-logs-btn')?.innerText,
      quit: document.getElementById('quit-btn')?.innerText,
    })`);
    assert(ui.retry && ui.openLogs && ui.quit, `Expected Retry / Open logs / Quit buttons, got ${JSON.stringify(ui)}`);
    await errDialogCdp.eval(`document.getElementById('quit-btn').click()`);
    errDialogCdp.close();
    errDialogCdp = null;
    const code = await failSession.exitPromise;
    assert(code !== 0, `Expected non-zero exit when cancelling after failed migration, got ${code}`);
  } finally {
    if (errDialogCdp) errDialogCdp.close();
    if (!failSession.hasExited()) {
      killPidTree(failSession.proc.pid);
      await failSession.exitPromise;
    }
  }
  const errSt = JSON.parse(readFileSync(errStatusFile, 'utf8'));
  assert(errSt.state === 'error', `Expected error status, got ${JSON.stringify(errSt)}`);
  assert(!existsSync(join(errDataDir, 'db', 'trading_astra.db')), 'Partial migrated DB was not rolled back!');
  assert(!existsSync(join(errDataDir, 'migration_marker.json')), 'Incomplete migration should not leave migration_marker.json');
  assert(existsSync(errSt.logsDir), `Expected failure diagnostic logsDir to exist: ${errSt.logsDir}`);
  assertTreesIdentical(oldTreeBefore, snapshotTreeHashes(oldDataDir), 'old_data after failed copy');
  assert(listKandelaPythonPids(errDataDir, baselinePids).length === 0, 'Backend should never spawn on failed migration');

  // Part B: Recovery from leftover .migration.incomplete sentinel via Retry button
  const recDataDir = join(tempRoot, 'recover_data');
  const recUserDataDir = join(tempRoot, 'recover_userdata');
  const recStatusFile = join(tempRoot, 'recover_status.json');
  mkdirSync(join(recDataDir, 'db'), { recursive: true });
  writeFileSync(join(recDataDir, 'db', 'partial_corrupt.db'), 'partial-junk', 'utf8');
  writeFileSync(join(recDataDir, '.migration.incomplete'), JSON.stringify({ started_at_utc: '2026-01-01T00:00:00Z' }), 'utf8');

  const recSession = await launchElectron({
    dataDir: recDataDir,
    userDataDir: recUserDataDir,
    env: {
      KANDELA_MIGRATION_OLD_DATA_DIR: oldDataDir,
      KANDELA_MIGRATION_OLD_USERDATA_DIR: oldUserDataDir,
      KANDELA_TEST_MIGRATION_STATUS_FILE: recStatusFile,
    },
  });
  let recErrCdp = null;
  let recCdp = null;
  let recErr = null;
  try {
    recErrCdp = await connectDataHtmlDialogCdp(recSession.debugPort, 'interrupted before completion');
    assert(!existsSync(join(recDataDir, 'db', 'partial_corrupt.db')), 'partial_corrupt.db should be cleaned before Retry prompt');
    await recErrCdp.eval(`document.getElementById('retry-btn').click()`);
    recErrCdp.close();
    recErrCdp = null;

    recCdp = await connectMainWindowCdp(recSession.debugPort, 90_000);
    assert(!existsSync(join(recDataDir, '.migration.incomplete')), '.migration.incomplete should be removed after recovery');
    assert(existsSync(join(recDataDir, 'migration_marker.json')), 'Recovery should write migration_marker.json');
  } catch (err) {
    recErr = err;
    throw err;
  } finally {
    if (recErrCdp) recErrCdp.close();
    await recSession.stopCleanly(recCdp, Boolean(recErr));
  }
  await sleep(300);
  const leftovers = listKandelaPythonPids(recDataDir, baselinePids);
  assert(leftovers.length === 0, `Recovery run left backend PIDs: ${leftovers.join(',')}`);
  console.log('  PASS: Interrupted copy rolled back cleanly with Retry/Open logs UI and recovered from .migration.incomplete.');
}

async function runTestLegacyEnvFallback(tempRoot, baselinePids) {
  console.log('\n[6/7] Legacy ASTRA_DATA_DIR env fallback...');
  const legacyEnvDataDir = join(tempRoot, 'legacy_env_data');
  const legacyEnvUserDataDir = join(tempRoot, 'legacy_env_userdata');
  const session = await launchElectron({
    dataDir: null,
    userDataDir: legacyEnvUserDataDir,
    env: {
      ASTRA_DATA_DIR: legacyEnvDataDir,
    },
  });
  let cdp = null;
  let envErr = null;
  try {
    cdp = await connectMainWindowCdp(session.debugPort);
  } catch (err) {
    envErr = err;
    throw err;
  } finally {
    await session.stopCleanly(cdp, Boolean(envErr));
  }
  await sleep(300);
  const leftovers = listKandelaPythonPids(legacyEnvDataDir, baselinePids);
  assert(leftovers.length === 0, `Legacy env run left backend PIDs: ${leftovers.join(',')}`);
  assert(existsSync(join(legacyEnvDataDir, 'db', 'trading_astra.db')), 'ASTRA_DATA_DIR was not respected by backend DB');
  const electronLog = readFileSync(join(legacyEnvDataDir, 'logs', 'electron.log'), 'utf8');
  assert(
    electronLog.includes('ASTRA_DATA_DIR') && electronLog.toLowerCase().includes('deprecated'),
    `Expected ASTRA_DATA_DIR deprecation log notice in electron.log:\n${electronLog}`
  );
  console.log('  PASS: ASTRA_DATA_DIR fallback works and logged deprecation notice.');
}

async function runTestSettingsDeleteOldData(tempRoot, oldDataDir, oldUserDataDir, oldTreeBefore, baselinePids) {
  console.log('\n[7/7] Settings > Advanced "Delete old data" typed confirmation on disposable copy...');
  const disposableOldData = join(tempRoot, 'disposable_old_data');
  const disposableOldUserData = join(tempRoot, 'disposable_old_userdata');
  cpSync(oldDataDir, disposableOldData, { recursive: true });
  cpSync(oldUserDataDir, disposableOldUserData, { recursive: true });

  const targetDataDir = join(tempRoot, 'del_new_data');
  const targetUserDataDir = join(tempRoot, 'del_new_userdata');
  const session = await launchElectron({
    dataDir: targetDataDir,
    userDataDir: targetUserDataDir,
    env: {
      KANDELA_MIGRATION_OLD_DATA_DIR: disposableOldData,
      KANDELA_MIGRATION_OLD_USERDATA_DIR: disposableOldUserData,
    },
  });
  let cdp = null;
  try {
    cdp = await connectMainWindowCdp(session.debugPort, 90_000);
    await cdp.eval(`document.querySelector('button[aria-label="Settings"]').click()`);
    await waitUntil(() => cdp.eval(`!!document.querySelector('[data-testid="settings-nav-advanced"]')`), 'settings-nav-advanced');
    await cdp.eval(`document.querySelector('[data-testid="settings-nav-advanced"]').click()`);
    await waitUntil(() => cdp.eval(`!!document.querySelector('[data-testid="delete-old-data-btn"]') && !document.querySelector('[data-testid="delete-old-data-btn"]').disabled`), 'enabled delete-old-data-btn');
    await cdp.eval(`document.querySelector('[data-testid="delete-old-data-btn"]').click()`);

    await waitUntil(() => cdp.eval(`!!document.querySelector('[data-testid="delete-old-data-input"]')`), 'delete-old-data-input');
    await setReactValue(cdp, '[data-testid="delete-old-data-input"]', 'WRONG');
    assert(
      await cdp.eval(`document.querySelector('[data-testid="confirm-delete-old-data-btn"]').disabled`),
      'Confirm Delete button should stay disabled for WRONG'
    );
    await setReactValue(cdp, '[data-testid="delete-old-data-input"]', 'DELETE');
    assert(
      !(await cdp.eval(`document.querySelector('[data-testid="confirm-delete-old-data-btn"]').disabled`)),
      'Confirm Delete button should enable after typing DELETE'
    );
    await cdp.eval(`document.querySelector('[data-testid="confirm-delete-old-data-btn"]').click()`);
    const feedback = await waitUntil(
      () => cdp.eval(`document.querySelector('[data-testid="old-data-feedback"]')?.innerText`),
      'old-data-feedback'
    );
    assert(feedback.includes('Removed old Trading Astra data'), `Unexpected delete feedback: ${feedback}`);
    assert(!existsSync(disposableOldData), 'disposable_old_data should be deleted');
    assert(!existsSync(disposableOldUserData), 'disposable_old_userdata should be deleted');
    assertTreesIdentical(oldTreeBefore, snapshotTreeHashes(oldDataDir), 'original old_data must stay untouched');
  } finally {
    await session.stopCleanly(cdp);
  }
  await sleep(300);
  const leftovers = listKandelaPythonPids(targetDataDir, baselinePids);
  assert(leftovers.length === 0, `Delete-old-data run left backend PIDs: ${leftovers.join(',')}`);
  console.log('  PASS: Typed DELETE removed only the disposable legacy copy after verified migration.');
}

async function main() {
  assert(
    existsSync(resolve(desktopDir, 'dist', 'main.js')) &&
      existsSync(resolve(rootDir, 'apps', 'renderer', 'dist', 'index.html')),
    'Build artifacts missing; run `npm run build` first.'
  );
  assert(existsSync(pythonExe), `Python venv not found at ${pythonExe}`);

  const baselinePids = new Set(listKandelaPythonPids('__all__'));
  const tempRoot = mkdtempSync(join(tmpdir(), 'kandela-p11-1-e2e-'));
  console.log(`Running Phase 11.1 Electron Migration & Rename Suite in ${tempRoot}`);
  let succeeded = false;
  try {
    const oldDataDir = join(tempRoot, 'old_data');
    console.log('Seeding realistic old TradingAstra data copy + legacy userData...');
    const expected = seedRealisticOldData(oldDataDir);
    const oldTreeBefore = snapshotTreeHashes(oldDataDir);
    const oldUserDataDir = await seedLegacyUserData(tempRoot, baselinePids);

    await runTestFreshInstall(tempRoot, baselinePids);
    const { newDataDir, newUserDataDir } = await runTestExistingDataMigration(
      tempRoot,
      oldDataDir,
      oldUserDataDir,
      expected,
      oldTreeBefore,
      baselinePids
    );
    await runTestSecondLaunchIdempotent(
      tempRoot,
      newDataDir,
      newUserDataDir,
      oldDataDir,
      oldUserDataDir,
      baselinePids
    );
    await runTestConflictPrompt(tempRoot, oldDataDir, oldUserDataDir, oldTreeBefore, baselinePids);
    await runTestInterruptedCopyAndRecovery(
      tempRoot,
      oldDataDir,
      oldUserDataDir,
      oldTreeBefore,
      baselinePids
    );
    await runTestLegacyEnvFallback(tempRoot, baselinePids);
    await runTestSettingsDeleteOldData(
      tempRoot,
      oldDataDir,
      oldUserDataDir,
      oldTreeBefore,
      baselinePids
    );
    succeeded = true;
    console.log('\nALL 7 PHASE 11.1 ELECTRON MIGRATION & RENAME E2E TESTS PASSED!');
  } finally {
    if (succeeded) {
      rmSync(tempRoot, { recursive: true, force: true });
    } else {
      console.error(`Preserving failed temp directory for inspection: ${tempRoot}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
