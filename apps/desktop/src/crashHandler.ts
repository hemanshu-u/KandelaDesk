import { app } from 'electron';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { CrashReportPayload, CrashRecoveryStatus } from '@kandeladesk/shared-types';
import type { DesktopPaths } from './logger.js';

const MAX_CRASH_REPORTS = 30;
const TAIL_READ_BYTES = 64 * 1024;
const TAIL_LINE_LIMIT = 60;
const RUNNING_SENTINEL_FILENAME = '.running.lock.json';

interface RunningSentinelData {
  startedAtUtc: string;
  pid: number;
  appVersion: string;
}

function readTailLines(filePath: string, limit: number = TAIL_LINE_LIMIT): string[] {
  try {
    if (!existsSync(filePath)) return [];
    const st = statSync(filePath);
    if (st.size <= 0) return [];
    const startOffset = Math.max(0, st.size - TAIL_READ_BYTES);
    const bytesToRead = st.size - startOffset;
    const buf = Buffer.alloc(bytesToRead);
    const fd = openSync(filePath, 'r');
    try {
      readSync(fd, buf, 0, bytesToRead, startOffset);
    } finally {
      closeSync(fd);
    }
    const text = buf.toString('utf-8');
    const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
    return lines.slice(-limit);
  } catch {
    return [];
  }
}

function pruneOldCrashReports(crashDir: string): void {
  try {
    const files = readdirSync(crashDir)
      .filter((f) => f.startsWith('crash-') && f.endsWith('.json'))
      .map((f) => ({
        path: join(crashDir, f),
        mtimeMs: statSync(join(crashDir, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of files.slice(MAX_CRASH_REPORTS)) {
      try {
        unlinkSync(stale.path);
      } catch {
        // Ignore prune error
      }
    }
  } catch {
    // Ignore directory read error
  }
}

export function writeDesktopCrashReport(
  paths: DesktopPaths,
  payload: CrashReportPayload & { context?: Record<string, unknown> },
): string | null {
  try {
    const crashDir = join(paths.logsDir, 'crashes');
    mkdirSync(crashDir, { recursive: true });

    const now = new Date();
    const stamp = now.toISOString().replace(/[-:.]/g, '').slice(0, 15) + 'Z';
    const rand = Math.random().toString(36).slice(2, 8);
    const safeSource = (payload.source || 'electron').replace(/[^A-Za-z0-9_-]+/g, '-');
    const target = join(crashDir, `crash-${stamp}-${safeSource}-${rand}.json`);
    const tmp = join(crashDir, `.${safeSource}-${process.pid}-${rand}.tmp`);

    const report = {
      ts_utc: now.toISOString(),
      process: `kandeladesk-${safeSource}`,
      pid: process.pid,
      app_version: app.getVersion(),
      versions: {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
      },
      platform: `${process.platform}-${process.arch}`,
      message: payload.message || 'Unexpected error',
      stack: payload.stack || '',
      ...(payload.componentStack ? { component_stack: payload.componentStack } : {}),
      ...(payload.url ? { url: payload.url } : {}),
      ...(payload.context ? { context: payload.context } : {}),
      recent_electron_logs: readTailLines(paths.electronLogPath),
      recent_backend_logs: readTailLines(join(paths.logsDir, 'backend.log')),
    };

    writeFileSync(tmp, JSON.stringify(report, null, 2), 'utf-8');
    renameSync(tmp, target);
    pruneOldCrashReports(crashDir);
    return target;
  } catch {
    return null;
  }
}

function findNewestCrashReport(paths: DesktopPaths): string | null {
  try {
    const crashDir = join(paths.logsDir, 'crashes');
    if (!existsSync(crashDir)) return null;
    const files = readdirSync(crashDir)
      .filter((f) => f.startsWith('crash-') && f.endsWith('.json'))
      .map((f) => ({
        path: join(crashDir, f),
        mtimeMs: statSync(join(crashDir, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files[0]?.path ?? null;
  } catch {
    return null;
  }
}

export function initLaunchRecoverySentinel(paths: DesktopPaths): CrashRecoveryStatus {
  const sentinelPath = join(paths.dataDir, RUNNING_SENTINEL_FILENAME);
  let status: CrashRecoveryStatus = {
    unexpectedExit: false,
    previousStartedAtUtc: null,
    latestCrashReportPath: null,
    reason: null,
  };

  try {
    if (existsSync(sentinelPath)) {
      let prevStarted: string | null = null;
      try {
        const parsed = JSON.parse(readFileSync(sentinelPath, 'utf-8')) as Partial<RunningSentinelData>;
        prevStarted = typeof parsed.startedAtUtc === 'string' ? parsed.startedAtUtc : null;
      } catch {
        prevStarted = null;
      }
      status = {
        unexpectedExit: true,
        previousStartedAtUtc: prevStarted,
        latestCrashReportPath: findNewestCrashReport(paths),
        reason: 'Previous KandelaDesk run did not shut down cleanly.',
      };
    }

    mkdirSync(paths.dataDir, { recursive: true });
    const nextSentinel: RunningSentinelData = {
      startedAtUtc: new Date().toISOString(),
      pid: process.pid,
      appVersion: app.getVersion(),
    };
    writeFileSync(sentinelPath, JSON.stringify(nextSentinel, null, 2), 'utf-8');
  } catch {
    // Non-fatal if sentinel cannot be written
  }

  return status;
}

export function clearLaunchRecoverySentinel(paths: DesktopPaths): void {
  try {
    const sentinelPath = join(paths.dataDir, RUNNING_SENTINEL_FILENAME);
    if (existsSync(sentinelPath)) {
      unlinkSync(sentinelPath);
    }
  } catch {
    // Ignore cleanup error on shutdown
  }
}
