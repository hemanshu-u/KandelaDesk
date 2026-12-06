"""Sidecar runner entrypoint invoked by Electron (or directly during local dev)."""

from __future__ import annotations

import ctypes
import sys

import uvicorn

from app.core.config import Settings
from app.core.crash_reports import install_backend_crash_hooks, write_crash_report
from app.core.migration_verify import main as migration_verify_main
from app.core.watchdog import ParentProcessWatchdog
from app.main import create_app


def _enable_windows_job_kill_on_close() -> int | None:
    """Bind this process to a Windows Job Object configured with KILL_ON_JOB_CLOSE.

    When the sidecar supervisor exits or dies, any child workers (such as Uvicorn's
    dev reloader worker) are terminated atomically by the Windows kernel.
    """
    if sys.platform != "win32":
        return None
    try:
        windll = getattr(ctypes, "windll", None)
        if windll is None:
            return None
        kernel32 = windll.kernel32
        job = kernel32.CreateJobObjectW(None, None)
        if not job:
            return None

        class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
            _fields_ = [
                ("PerProcessUserTimeLimit", ctypes.c_int64),
                ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", ctypes.c_uint32),
                ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t),
                ("ActiveProcessLimit", ctypes.c_uint32),
                ("Affinity", ctypes.c_size_t),
                ("PriorityClass", ctypes.c_uint32),
                ("SchedulingClass", ctypes.c_uint32),
            ]

        class IO_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("ReadOperationCount", ctypes.c_uint64),
                ("WriteOperationCount", ctypes.c_uint64),
                ("OtherOperationCount", ctypes.c_uint64),
                ("ReadTransferCount", ctypes.c_uint64),
                ("WriteTransferCount", ctypes.c_uint64),
                ("OtherTransferCount", ctypes.c_uint64),
            ]

        class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
            _fields_ = [
                ("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION),
                ("IoInfo", IO_COUNTERS),
                ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t),
            ]

        job_object_extended_limit_information = 9
        job_object_limit_kill_on_job_close = 0x00002000

        info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = job_object_limit_kill_on_job_close

        ok = kernel32.SetInformationJobObject(
            job,
            job_object_extended_limit_information,
            ctypes.byref(info),
            ctypes.sizeof(info),
        )
        if not ok:
            kernel32.CloseHandle(job)
            return None

        current_process = kernel32.GetCurrentProcess()
        if not kernel32.AssignProcessToJobObject(job, current_process):
            kernel32.CloseHandle(job)
            return None
        return int(job)
    except Exception:
        return None


def main() -> None:
    """Validate settings, handle optional CLI subcommands, and launch Uvicorn."""
    if len(sys.argv) > 1 and sys.argv[1] == "--verify-migration":
        sys.exit(migration_verify_main(sys.argv[2:]))

    settings = Settings()
    paths = settings.resolve_paths()
    paths.ensure_exists()
    install_backend_crash_hooks(paths)
    _job_handle = _enable_windows_job_kill_on_close()

    # In dev mode (`reload=True`), uvicorn spawns a separate reloader supervisor process
    # whose lifespan does not run in the supervisor. Run a parent watchdog here as well.
    supervisor_watchdog: ParentProcessWatchdog | None = None
    if settings.parent_pid is not None:
        supervisor_watchdog = ParentProcessWatchdog(settings.parent_pid)
        supervisor_watchdog.start()

    try:
        is_frozen = bool(getattr(sys, "frozen", False))
        use_reload = settings.dev_mode and not is_frozen
        uvicorn.run(
            "app.main:create_app" if use_reload else create_app,
            factory=True,
            host=settings.host,
            port=settings.port,
            reload=use_reload,
            log_level=settings.log_level.lower(),
            ws_ping_interval=None,
        )
    except Exception as exc:
        write_crash_report(
            paths,
            source="sidecar-runner",
            exc_type=type(exc),
            exc_value=exc,
            exc_tb=exc.__traceback__,
        )
        raise
    finally:
        if supervisor_watchdog is not None:
            supervisor_watchdog.stop()


if __name__ == "__main__":
    main()
