import { app } from 'electron';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import type {
  BackendConnectionConfig,
  SidecarStatusSnapshot,
} from '@kandeladesk/shared-types';
import { getEnvWithFallback } from './env.js';
import type { DesktopLogger, DesktopPaths } from './logger.js';

const MAX_RESTART_ATTEMPTS = 3;
const DEFAULT_STARTUP_TIMEOUT_MS = 20_000;
const HEALTH_POLL_INTERVAL_MS = 40;
const RUNTIME_WATCH_INTERVAL_MS = 5_000;
const HEALTH_PROBE_TIMEOUT_MS = 4_000;
const MAX_CONSECUTIVE_HEALTH_FAILURES = 4;

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.unref();
    server.on('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        rejectPort(new Error('Failed to obtain ephemeral port on 127.0.0.1'));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) rejectPort(err);
        else resolvePort(port);
      });
    });
  });
}

function walkUpFind(startDirs: string[], relativeCandidate: string): string | null {
  for (const base of startDirs) {
    let current = resolve(base);
    for (let depth = 0; depth < 7; depth += 1) {
      const candidate = join(current, relativeCandidate);
      if (existsSync(candidate)) {
        return candidate;
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return null;
}

export interface SidecarRuntimeInfo {
  backendPid: number | null;
  port: number | null;
  baseUrl: string | null;
}

export interface SidecarLaunchTarget {
  mode: 'bundled' | 'python';
  executable: string;
  argsPrefix: string[];
  verifyArgsPrefix: string[];
  cwd: string;
  backendDir: string;
  pythonBin?: string;
  sidecarExe?: string;
}

export class BackendSidecarManager extends EventEmitter {
  private readonly paths: DesktopPaths;
  private readonly logger: DesktopLogger;
  private readonly devMode: boolean;

  private child: ChildProcess | null = null;
  private childPid: number | null = null;
  private currentPort: number | null = null;
  private currentToken: string | null = null;
  private isStopping = false;
  private isStarting = false;
  private isRecovering = false;
  private restartCount = 0;
  private watchTimer: NodeJS.Timeout | null = null;
  private consecutiveHealthFailures = 0;
  private readonly outputTail: string[] = [];

  private status: SidecarStatusSnapshot = {
    state: 'starting',
    attempt: 0,
    maxAttempts: MAX_RESTART_ATTEMPTS,
    message: 'Initializing KandelaDesk backend...',
  };

  constructor(paths: DesktopPaths, logger: DesktopLogger, devMode: boolean) {
    super();
    this.paths = paths;
    this.logger = logger;
    this.devMode = devMode;
  }

  getStatus(): SidecarStatusSnapshot {
    return this.status;
  }

  getRuntimeInfo(): SidecarRuntimeInfo {
    const baseUrl = this.currentPort ? `http://127.0.0.1:${this.currentPort}` : null;
    return {
      backendPid: this.child?.pid ?? null,
      port: this.currentPort,
      baseUrl,
    };
  }

  private updateStatus(next: SidecarStatusSnapshot): void {
    this.status = next;
    this.emit('status', next);
  }

  private appendOutputTail(chunk: string): void {
    for (const line of chunk.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      this.outputTail.push(trimmed);
      if (this.outputTail.length > 40) {
        this.outputTail.shift();
      }
    }
  }

  resolveBundledSidecarExecutable(): string | null {
    const exeName = process.platform === 'win32' ? 'kandeladesk-sidecar.exe' : 'kandeladesk-sidecar';
    const envExe = getEnvWithFallback('KANDELA_SIDECAR_EXE', 'ASTRA_SIDECAR_EXE');
    if (envExe && existsSync(envExe)) {
      return resolve(envExe);
    }
    if (app.isPackaged) {
      const packagedExe = join(process.resourcesPath, 'sidecar', exeName);
      if (existsSync(packagedExe)) {
        return packagedExe;
      }
    }
    return null;
  }

  resolveLaunchTarget(): SidecarLaunchTarget {
    const envPython = getEnvWithFallback('KANDELA_PYTHON_PATH', 'ASTRA_PYTHON_PATH');
    const envBackend = getEnvWithFallback('KANDELA_BACKEND_DIR', 'ASTRA_BACKEND_DIR');
    if (!envPython && !envBackend) {
      const bundledExe = this.resolveBundledSidecarExecutable();
      if (bundledExe) {
        return {
          mode: 'bundled',
          executable: bundledExe,
          argsPrefix: [],
          verifyArgsPrefix: ['--verify-migration'],
          cwd: dirname(bundledExe),
          backendDir: dirname(bundledExe),
          sidecarExe: bundledExe,
        };
      }
    }

    if (app.isPackaged && !envPython && !envBackend) {
      const exeName = process.platform === 'win32' ? 'kandeladesk-sidecar.exe' : 'kandeladesk-sidecar';
      const packagedRawMain = join(process.resourcesPath, 'backend', 'app', 'main.py');
      if (!existsSync(packagedRawMain)) {
        const expectedExe = join(process.resourcesPath, 'sidecar', exeName);
        throw new Error(
          `Bundled backend sidecar executable was not found at "${expectedExe}". ` +
            'Please reinstall KandelaDesk or check if security software quarantined it.',
        );
      }
    }

    const backendDir = this.resolveBackendDir();
    const pythonBin = this.resolvePythonExecutable(backendDir);
    return {
      mode: 'python',
      executable: pythonBin,
      argsPrefix: ['-m', 'app.run_sidecar'],
      verifyArgsPrefix: ['-m', 'app.core.migration_verify'],
      cwd: backendDir,
      backendDir,
      pythonBin,
    };
  }

  resolveBackendDir(): string {
    const envDir = getEnvWithFallback('KANDELA_BACKEND_DIR', 'ASTRA_BACKEND_DIR');
    if (envDir && existsSync(join(envDir, 'app', 'main.py'))) {
      return resolve(envDir);
    }

    if (app.isPackaged) {
      const packagedDir = join(process.resourcesPath, 'backend');
      if (existsSync(join(packagedDir, 'app', 'main.py'))) {
        return packagedDir;
      }
    }

    const found = walkUpFind(
      [__dirname, app.getAppPath(), process.cwd(), process.resourcesPath],
      join('backend', 'app', 'main.py')
    );
    if (found) {
      return dirname(dirname(found));
    }

    throw new Error('Could not locate KandelaDesk Python backend directory.');
  }

  resolvePythonExecutable(backendDir: string): string {
    const envPython = getEnvWithFallback('KANDELA_PYTHON_PATH', 'ASTRA_PYTHON_PATH');
    if (envPython) {
      return envPython;
    }

    const relVenv =
      process.platform === 'win32'
        ? join('.venv', 'Scripts', 'python.exe')
        : join('.venv', 'bin', 'python');

    const inBackend = join(backendDir, relVenv);
    if (existsSync(inBackend)) {
      return inBackend;
    }

    const walked = walkUpFind(
      [backendDir, __dirname, app.getAppPath(), process.cwd(), process.resourcesPath],
      join('backend', relVenv)
    );
    if (walked) {
      return walked;
    }

    return process.platform === 'win32' ? 'python.exe' : 'python3';
  }

  async start(): Promise<SidecarStatusSnapshot> {
    if (this.isStarting) {
      return this.status;
    }
    this.isStopping = false;
    this.restartCount = 0;
    return this.launchOnce(false);
  }

  async retry(): Promise<SidecarStatusSnapshot> {
    if (this.isStarting) {
      return this.status;
    }
    this.isStopping = false;
    this.restartCount = 0;
    await this.terminateChildTree();
    return this.launchOnce(false);
  }

  private async launchOnce(isReconnect: boolean): Promise<SidecarStatusSnapshot> {
    this.isStarting = true;
    this.stopWatchdogTimer();
    this.outputTail.length = 0;

    try {
      await this.terminateChildTree();
      const target = this.resolveLaunchTarget();
      const port = await findFreeLoopbackPort();
      const token = randomBytes(32).toString('hex');

      this.currentPort = port;
      this.currentToken = token;

      this.updateStatus({
        state: isReconnect ? 'reconnecting' : 'starting',
        attempt: this.restartCount,
        maxAttempts: MAX_RESTART_ATTEMPTS,
        message: isReconnect
          ? `Reconnecting backend (attempt ${this.restartCount}/${MAX_RESTART_ATTEMPTS})...`
          : 'Starting Python backend engine...',
      });

      this.logger.info('Spawning backend sidecar', {
        mode: target.mode,
        executable: target.executable,
        cwd: target.cwd,
        port,
        devMode: this.devMode,
        parentPid: process.pid,
      });

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        KANDELA_HOST: '127.0.0.1',
        KANDELA_PORT: String(port),
        KANDELA_AUTH_TOKEN: token,
        KANDELA_DATA_DIR: this.paths.dataDir,
        KANDELA_LOG_DIR: this.paths.logsDir,
        KANDELA_PARENT_PID: String(process.pid),
        KANDELA_DEV_MODE: this.devMode ? '1' : '0',
        PYTHONUNBUFFERED: '1',
      };
      if (target.mode === 'python') {
        env.PYTHONPATH = target.backendDir;
      }

      const child = spawn(target.executable, target.argsPrefix, {
        cwd: target.cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
      this.child = child;
      this.childPid = child.pid ?? null;

      let earlyExitError: string | null = null;

      child.stdout?.on('data', (buf: Buffer) => {
        const text = buf.toString('utf-8');
        this.appendOutputTail(text);
        if (this.devMode) {
          this.logger.info(`[backend stdout] ${text.trim()}`);
        }
      });

      child.stderr?.on('data', (buf: Buffer) => {
        const text = buf.toString('utf-8');
        this.appendOutputTail(text);
        this.logger.warn(`[backend stderr] ${text.trim()}`);
      });

      child.on('error', (err) => {
        earlyExitError = err.message;
        this.logger.error('Failed to spawn Python sidecar', { error: err.message });
      });

      child.on('exit', (code, signal) => {
        const wasCurrentChild = this.child === child;
        this.logger.warn('Backend sidecar exited', {
          pid: child.pid,
          code,
          signal,
          isStopping: this.isStopping,
          wasCurrentChild,
        });
        if (wasCurrentChild) {
          this.child = null;
        }
        if (!wasCurrentChild) {
          return;
        }
        if (this.isStarting) {
          earlyExitError = `Backend process exited prematurely (code=${code}, signal=${signal}).`;
          return;
        }
        if (!this.isStopping && !this.isRecovering) {
          void this.handleUnexpectedExit(`Backend exited unexpectedly (code=${code}, signal=${signal}).`);
        }
      });

      const startupTimeoutMs = Number(
        getEnvWithFallback('KANDELA_STARTUP_TIMEOUT_MS', 'ASTRA_STARTUP_TIMEOUT_MS') ||
          DEFAULT_STARTUP_TIMEOUT_MS
      );
      await this.waitForHealth(port, token, startupTimeoutMs, () => earlyExitError);

      const config: BackendConnectionConfig = {
        baseUrl: `http://127.0.0.1:${port}`,
        wsUrl: `ws://127.0.0.1:${port}/ws`,
        token,
        appVersion: app.getVersion(),
      };

      this.restartCount = 0;
      this.consecutiveHealthFailures = 0;
      this.startWatchdogTimer();

      this.updateStatus({
        state: 'ready',
        attempt: 0,
        maxAttempts: MAX_RESTART_ATTEMPTS,
        message: 'Backend connected',
        config,
      });
      return this.status;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const tail = this.outputTail.join('\n');
      const errorDetails = tail ? `${message}\n\nRecent output:\n${tail}` : message;
      this.logger.error('Backend sidecar failed to start', { error: message });
      await this.terminateChildTree();
      this.updateStatus({
        state: 'error',
        attempt: this.restartCount,
        maxAttempts: MAX_RESTART_ATTEMPTS,
        message: 'Unable to start KandelaDesk backend.',
        errorDetails,
      });
      return this.status;
    } finally {
      this.isStarting = false;
    }
  }

  private async waitForHealth(
    port: number,
    token: string,
    timeoutMs: number,
    getEarlyExitError: () => string | null
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const url = `http://127.0.0.1:${port}/api/v1/health`;

    while (Date.now() < deadline) {
      if (this.isStopping) {
        throw new Error('Backend startup cancelled.');
      }
      const earlyErr = getEarlyExitError();
      if (earlyErr) {
        throw new Error(earlyErr);
      }

      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(1_500),
        });
        if (res.ok) {
          return;
        }
      } catch {
        // Still booting
      }
      await sleep(HEALTH_POLL_INTERVAL_MS);
    }

    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}`);
  }

  private startWatchdogTimer(): void {
    this.stopWatchdogTimer();
    this.watchTimer = setInterval(() => {
      if (this.isStopping || this.isStarting || !this.currentPort || !this.currentToken) {
        return;
      }
      void this.checkRuntimeHealth();
    }, RUNTIME_WATCH_INTERVAL_MS);
    this.watchTimer.unref();
  }

  private stopWatchdogTimer(): void {
    if (this.watchTimer) {
      clearInterval(this.watchTimer);
      this.watchTimer = null;
    }
  }

  private async checkRuntimeHealth(): Promise<void> {
    if (!this.currentPort || !this.currentToken || this.isStopping || this.isStarting) {
      return;
    }
    try {
      const res = await fetch(`http://127.0.0.1:${this.currentPort}/api/v1/health`, {
        headers: { Authorization: `Bearer ${this.currentToken}` },
        signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS),
      });
      if (res.ok) {
        this.consecutiveHealthFailures = 0;
        return;
      }
    } catch {
      // Count failure below
    }

    this.consecutiveHealthFailures += 1;
    if (
      this.consecutiveHealthFailures >= MAX_CONSECUTIVE_HEALTH_FAILURES &&
      !this.isStopping &&
      !this.isStarting &&
      !this.isRecovering
    ) {
      this.logger.warn(
        `Runtime health probe failed ${this.consecutiveHealthFailures} times; initiating backend recovery`
      );
      void this.handleUnexpectedExit('Backend stopped responding to health checks.');
    }
  }

  private async handleUnexpectedExit(reason: string): Promise<void> {
    if (this.isStopping || this.isStarting || this.isRecovering) {
      return;
    }
    this.isRecovering = true;
    this.stopWatchdogTimer();
    try {
      await this.terminateChildTree();
      while (this.restartCount < MAX_RESTART_ATTEMPTS && !this.isStopping) {
        this.restartCount += 1;
        const backoffMs = 800 * 2 ** (this.restartCount - 1);
        this.updateStatus({
          state: 'reconnecting',
          attempt: this.restartCount,
          maxAttempts: MAX_RESTART_ATTEMPTS,
          message: `${reason} Reconnecting (${this.restartCount}/${MAX_RESTART_ATTEMPTS})...`,
        });
        await sleep(backoffMs);
        if (this.isStopping) {
          return;
        }
        const next = await this.launchOnce(true);
        if (next.state === 'ready') {
          return;
        }
      }

      if (!this.isStopping) {
        this.updateStatus({
          state: 'error',
          attempt: this.restartCount,
          maxAttempts: MAX_RESTART_ATTEMPTS,
          message: 'Backend connection lost and automatic restart failed.',
          errorDetails: `${reason}\n\n${this.outputTail.join('\n')}`.trim(),
        });
      }
    } finally {
      this.isRecovering = false;
    }
  }

  async stop(): Promise<void> {
    if (this.isStopping) {
      return;
    }
    this.isStopping = true;
    this.stopWatchdogTimer();
    this.logger.info('Stopping backend sidecar cleanly...');

    if (this.currentPort && this.currentToken && this.child) {
      try {
        await fetch(`http://127.0.0.1:${this.currentPort}/api/v1/system/shutdown`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.currentToken}` },
          signal: AbortSignal.timeout(3_000),
        });
      } catch {
        // Proceed to forced process-tree cleanup if HTTP shutdown fails
      }
    }

    await this.waitForChildExit(2_000);
    await this.terminateChildTree();

    this.updateStatus({
      state: 'stopped',
      attempt: 0,
      maxAttempts: MAX_RESTART_ATTEMPTS,
      message: 'Backend stopped.',
    });
  }

  private waitForChildExit(timeoutMs: number): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) {
      return Promise.resolve();
    }
    return new Promise((resolveWait) => {
      const timer = setTimeout(() => {
        child.removeListener('exit', onExit);
        resolveWait();
      }, timeoutMs);
      const onExit = (): void => {
        clearTimeout(timer);
        resolveWait();
      };
      child.once('exit', onExit);
    });
  }

  private async terminateChildTree(): Promise<void> {
    const child = this.child;
    const pid = child?.pid ?? this.childPid;
    if (!pid) {
      return;
    }

    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } else if (child) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }
    this.child = null;
    this.childPid = null;
  }
}
