import { app } from 'electron';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { BRAND_NAME } from '@kandeladesk/shared-types';
import { getEnvWithFallback } from './env.js';

const APP_NAME = BRAND_NAME;
const MAX_LOG_BYTES = 5 * 1024 * 1024;

export interface DesktopPaths {
  dataDir: string;
  defaultDataDir: string;
  isCustomDataDir: boolean;
  logsDir: string;
  exportsDir: string;
  electronLogPath: string;
}

export function resolveDefaultDataDir(folderName: string = APP_NAME): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return resolve(join(appData, folderName));
  }
  if (process.platform === 'darwin') {
    return resolve(join(homedir(), 'Library', 'Application Support', folderName));
  }
  const xdg = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return resolve(join(xdg, folderName));
}

export function resolveDesktopPaths(): DesktopPaths {
  const defaultDataDir = resolveDefaultDataDir(APP_NAME);
  const envDataDir = getEnvWithFallback('KANDELA_DATA_DIR', 'ASTRA_DATA_DIR');
  const dataDir = envDataDir ? resolve(envDataDir) : defaultDataDir;
  const isCustomDataDir = Boolean(envDataDir && resolve(envDataDir) !== defaultDataDir);

  const envLogsDir = getEnvWithFallback('KANDELA_LOG_DIR', 'ASTRA_LOG_DIR');
  const logsDir = envLogsDir ? resolve(envLogsDir) : resolve(join(dataDir, 'logs'));
  const exportsDir = resolve(join(dataDir, 'exports'));
  return {
    dataDir,
    defaultDataDir,
    isCustomDataDir,
    logsDir,
    exportsDir,
    electronLogPath: join(logsDir, 'electron.log'),
  };
}

export class DesktopLogger {
  private readonly logPath: string;
  private readonly consoleEnabled: boolean;

  constructor(paths: DesktopPaths, consoleEnabled: boolean, skipMkdir = false) {
    this.logPath = paths.electronLogPath;
    this.consoleEnabled = consoleEnabled;
    if (!skipMkdir) {
      mkdirSync(paths.logsDir, { recursive: true });
    }
  }

  ensureLogDir(): void {
    mkdirSync(resolve(this.logPath, '..'), { recursive: true });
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
      process: 'kandeladesk-electron-main',
      appVersion: app.getVersion(),
      message,
      ...(meta ? { meta } : {}),
    };
    const line = `${JSON.stringify(record)}\n`;
    try {
      if (existsSync(resolve(this.logPath, '..'))) {
        this.rotateIfNeeded();
        appendFileSync(this.logPath, line, 'utf-8');
      }
    } catch {
      // Ignore file write errors
    }
    if (this.consoleEnabled) {
      const target = level === 'ERROR' ? console.error : console.log;
      target(`[kandeladesk-electron][${level}] ${message}`, meta ?? '');
    }
  }
}
