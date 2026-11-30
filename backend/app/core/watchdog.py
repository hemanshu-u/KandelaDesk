"""Windows/POSIX parent-process watchdog and process-tree safety helpers."""

from __future__ import annotations

import ctypes
import logging
import os
import sys
import threading
from collections.abc import Callable

logger = logging.getLogger("trading_astra.watchdog")


def _is_parent_alive_posix(parent_pid: int) -> bool:
    if os.getppid() != parent_pid:
        return False
    try:
        os.kill(parent_pid, 0)
        return True
    except OSError:
        return False


class ParentProcessWatchdog:
    """Monitors `parent_pid` and invokes `on_parent_exit` immediately if the parent dies.

    On Windows, uses `kernel32.OpenProcess(SYNCHRONIZE)` + `WaitForSingleObject`
    so even a hard `TerminateProcess` / Task Manager kill of Electron triggers an
    immediate sidecar exit with zero polling overhead.
    """

    def __init__(
        self,
        parent_pid: int,
        on_parent_exit: Callable[[], None] | None = None,
    ) -> None:
        self._parent_pid = parent_pid
        self._on_parent_exit = on_parent_exit
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        """Start the background daemon watchdog thread."""
        if self._thread is not None:
            return
        self._thread = threading.Thread(
            target=self._watch_loop,
            name="astra-parent-watchdog",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        """Signal the watchdog thread to stop cleanly during normal shutdown."""
        self._stop_event.set()

    def _trigger_exit(self) -> None:
        logger.warning(
            "Parent process %s exited unexpectedly; terminating backend sidecar.",
            self._parent_pid,
        )
        if self._on_parent_exit is not None:
            try:
                self._on_parent_exit()
            except Exception:
                logger.exception("Error during watchdog exit callback")
        os._exit(0)

    def _watch_loop(self) -> None:
        if sys.platform == "win32":
            self._watch_windows()
        else:
            self._watch_posix()

    def _watch_windows(self) -> None:
        kernel32 = getattr(ctypes, "windll", None)
        if kernel32 is None:
            return
        k32 = kernel32.kernel32
        synchronize = 0x00100000
        wait_object_0 = 0x00000000
        wait_failed = 0xFFFFFFFF

        handle = k32.OpenProcess(synchronize, False, int(self._parent_pid))
        if not handle:
            # Parent process already gone before watchdog opened its handle.
            if not self._stop_event.is_set():
                self._trigger_exit()
            return

        try:
            while not self._stop_event.is_set():
                result = k32.WaitForSingleObject(handle, 500)
                if result in (wait_object_0, wait_failed) and not self._stop_event.is_set():
                    self._trigger_exit()
                    return
        finally:
            k32.CloseHandle(handle)

    def _watch_posix(self) -> None:
        while not self._stop_event.wait(0.5):
            if not _is_parent_alive_posix(self._parent_pid):
                self._trigger_exit()
                return
