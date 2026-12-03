import { app } from 'electron';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_NAME = 'TradingAstra';
const MAX_LOG_BYTES = 5 * 1024 * 1024;

export interface DesktopPaths {
  dataDir: string;
  logsDir: string;
  exportsDir: string;
  electronLogPath: string;
}

export function resolveDesktopPaths(): DesktopPaths {
  const envDataDir = process.env.ASTRA_DATA_DIR?.trim();
  let dataDir: string;
  if (envDataDir) {
    dataDir = resolve(envDataDir);
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    dataDir = resolve(join(appData, APP_NAME));
  } else if (process.platform === 'darwin') {
    dataDir = resolve(join(homedir(), 'Library', 'Application Support', APP_NAME));
  } else {
    const xdg = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
    dataDir = resolve(join(xdg, APP_NAME));
  }

  const envLogsDir = process.env.ASTRA_LOG_DIR?.trim();
  const logsDir = envLogsDir ? resolve(envLogsDir) : resolve(join(dataDir, 'logs'));
  const exportsDir = resolve(join(dataDir, 'exports'));
  return {
    dataDir,
    logsDir,
    exportsDir,
    electronLogPath: join(logsDir, 'electron.log'),
  };
}

export class DesktopLogger {
  private readonly logPath: string;
  private readonly consoleEnabled: boolean;

  constructor(paths: DesktopPaths, consoleEnabled: boolean) {
    this.logPath = paths.electronLogPath;
    this.consoleEnabled = consoleEnabled;
    mkdirSync(paths.logsDir, { recursive: true });
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.write('INFO', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.write('WARN', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.write('ERROR', message, meta);
  }

  private rotateIfNeeded(): void {
    try {
      if (!existsSync(this.logPath)) return;
      const stats = statSync(this.logPath);
      if (stats.size >= MAX_LOG_BYTES) {
        const backup = `${this.logPath}.1`;
        renameSync(this.logPath, backup);
      }
    } catch {
      // Avoid crashing app over log rotation failure
    }
  }

  private write(level: string, message: string, meta?: Record<string, unknown>): void {
    const record = {
      ts: new Date().toISOString(),
      level,
      process: 'electron-main',
      appVersion: app.getVersion(),
      message,
      ...(meta ? { meta } : {}),
    };
    const line = `${JSON.stringify(record)}\n`;
    try {
      this.rotateIfNeeded();
      appendFileSync(this.logPath, line, 'utf-8');
    } catch {
      // Ignore file write errors
    }
    if (this.consoleEnabled) {
      const target = level === 'ERROR' ? console.error : console.log;
      target(`[electron][${level}] ${message}`, meta ?? '');
    }
  }
}
