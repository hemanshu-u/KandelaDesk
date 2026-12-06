"""Live Windows sidecar + Electron verification over real %APPDATA% KandelaDesk (or legacy TradingAstra) market data."""

from __future__ import annotations

import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx2


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _pid_alive(pid: int) -> bool:
    if sys.platform == "win32":
        res = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                f"if (Get-Process -Id {pid} -ErrorAction SilentlyContinue) {{ exit 0 }} else {{ exit 1 }}",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return res.returncode == 0
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _descendant_pids(root_pid: int) -> list[int]:
    if sys.platform != "win32":
        return []
    ps = (
        "Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq "
        + str(root_pid)
        + " } | Select-Object -ExpandProperty ProcessId"
    )
    res = subprocess.run(
        ["powershell", "-NoProfile", "-Command", ps],
        capture_output=True,
        text=True,
        check=False,
    )
    return [int(x.strip()) for x in res.stdout.splitlines() if x.strip().isdigit()]


def verify_real_data_sidecar() -> dict[str, object]:
    repo_root = Path(__file__).resolve().parents[1]
    backend_dir = repo_root / "backend"
    py_exe = backend_dir / ".venv" / "Scripts" / "python.exe"
    real_data_dir = (
        Path(os.environ["APPDATA"]) / "KandelaDesk"
        if (Path(os.environ["APPDATA"]) / "KandelaDesk").exists()
        else Path(os.environ["APPDATA"]) / "TradingAstra"
    )
    if not (real_data_dir / "db" / "trading_astra.db").exists():
        raise SystemExit(f"Expected live DB at {real_data_dir / 'db' / 'trading_astra.db'}")

    port = _free_port()
    token = secrets.token_urlsafe(24)
    base_url = f"http://127.0.0.1:{port}"
    headers = {"Authorization": f"Bearer {token}"}

    env = {
        **os.environ,
        "KANDELA_HOST": "127.0.0.1",
        "KANDELA_PORT": str(port),
        "KANDELA_AUTH_TOKEN": token,
        "KANDELA_DATA_DIR": str(real_data_dir),
        "KANDELA_PARENT_PID": str(os.getpid()),
        "KANDELA_DEV_MODE": "0",
        "PYTHONPATH": str(backend_dir),
        "PYTHONUNBUFFERED": "1",
    }

    proc = subprocess.Popen(
        [str(py_exe), "-m", "app.run_sidecar"],
        cwd=str(backend_dir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    try:
        with httpx2.Client(timeout=15.0) as client:
            deadline = time.monotonic() + 20.0
            while time.monotonic() < deadline:
                try:
                    r = client.get(f"{base_url}/api/v1/health", headers=headers)
                    if r.status_code == 200:
                        break
                except (httpx2.HTTPError, OSError):
                    time.sleep(0.2)
                    continue
                time.sleep(0.2)
            else:
                raise RuntimeError("Sidecar failed to become healthy within 20s")

            # Auth check
            assert client.get(f"{base_url}/api/v1/chart/range?symbol=XAUUSD").status_code == 401

            settings = client.get(f"{base_url}/api/v1/settings", headers=headers).json()
            rng = client.get(f"{base_url}/api/v1/chart/range?symbol=XAUUSD", headers=headers).json()
            cov = client.get(f"{base_url}/api/v1/chart/coverage?symbol=XAUUSD", headers=headers).json()

            assert "1m" in rng["available_resolutions"]
            cov_map = {item["timeframe"]: item["status"] for item in cov["timeframes"]}
            assert cov_map
            assert all(status == "available" for status in cov_map.values()), cov_map

            tf_results: dict[str, dict[str, object]] = {}
            for tf in ("1H", "5m", "1D", "1W", "1M"):
                r = client.get(
                    f"{base_url}/api/v1/chart/candles?symbol=XAUUSD&timeframe={tf}&limit=500",
                    headers=headers,
                )
                assert r.status_code == 200, f"{tf} failed: {r.text}"
                body = r.json()
                assert body["count"] > 0, f"Expected bars for XAUUSD {tf}"
                assert body["native_resolution"][-1] == "1m"
                assert all(v is None for v in body["spread"]), "Expected NULL spread for HistData"
                tf_results[tf] = {
                    "count": body["count"],
                    "first_bar_ts": body["time"][0],
                    "last_bar_ts": body["time"][-1],
                    "sample_native_res": body["native_resolution"][-1],
                }

            # Range honesty: 1m exists in 2023 (full HistData), absent beyond 2026-11-13
            m1_2023 = client.get(
                f"{base_url}/api/v1/chart/candles?symbol=XAUUSD&timeframe=1m"
                "&from=2023-06-01T00:00:00Z&to=2023-06-02T00:00:00Z",
                headers=headers,
            ).json()
            assert m1_2023["count"] > 500
            assert m1_2023["unavailable_ranges"] == []
            m1_future = client.get(
                f"{base_url}/api/v1/chart/candles?symbol=XAUUSD&timeframe=1m"
                "&from=2026-11-20T00:00:00Z&to=2026-11-21T00:00:00Z",
                headers=headers,
            ).json()
            assert m1_future["count"] == 0
            assert m1_future["unavailable_ranges"] == []

            # Request graceful shutdown via authenticated POST
            shut = client.post(f"{base_url}/api/v1/system/shutdown", headers=headers)
            assert shut.status_code == 200
            shutdown_requested = True
    finally:
        if not locals().get("shutdown_requested") and proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=8)
        time.sleep(0.5)
        assert not _pid_alive(proc.pid), f"Sidecar PID {proc.pid} stayed alive"
        assert _descendant_pids(proc.pid) == [], "Child python process leaked!"

    return {
        "settings": {
            "display_timezone": settings["display_timezone"],
            "daily_candle_anchor": settings["daily_candle_anchor"],
            "ui_theme": settings["ui_theme"],
        },
        "range": {
            "first_bar_utc": rng["first_bar_utc"],
            "last_bar_utc": rng["last_bar_utc"],
            "available_resolutions": rng["available_resolutions"],
            "data_version": rng["data_version"],
        },
        "coverage_status": cov_map,
        "timeframe_checks": tf_results,
        "m1_2023_count": m1_2023["count"],
        "m1_future_honesty": {
            "count": m1_future["count"],
            "unavailable_ranges_count": len(m1_future["unavailable_ranges"]),
        },
        "sidecar_orphans": 0,
    }


def verify_packaged_electron_own_pids() -> dict[str, object]:
    repo_root = Path(__file__).resolve().parents[1]
    packaged_exe = repo_root / "apps" / "desktop" / "release" / "win-unpacked" / "KandelaDesk.exe"
    if not packaged_exe.exists():
        raise SystemExit(f"Packaged exe not found: {packaged_exe}")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        ready_file = tmp_path / "ready.json"
        data_dir = tmp_path / "data"
        env = {k: v for k, v in os.environ.items() if k != "ELECTRON_RUN_AS_NODE"}
        env.update(
            {
                "KANDELA_DATA_DIR": str(data_dir),
                "KANDELA_HEADLESS_TEST": "1",
                "KANDELA_TEST_READY_FILE": str(ready_file),
                "KANDELA_TEST_AUTO_QUIT_MS": "700",
            }
        )
        proc = subprocess.Popen([str(packaged_exe)], cwd=str(packaged_exe.parent), env=env)
        deadline = time.monotonic() + 25.0
        ready_info: dict[str, object] | None = None
        while time.monotonic() < deadline:
            if ready_file.exists():
                try:
                    ready_info = json.loads(ready_file.read_text(encoding="utf-8"))
                    break
                except (json.JSONDecodeError, OSError):
                    time.sleep(0.15)
                    continue
            time.sleep(0.15)
        if ready_info is None:
            proc.kill()
            raise RuntimeError("Packaged Electron failed to signal readiness.")

        # Verify unauthenticated API request returns 401
        r = httpx2.get(f"{ready_info['baseUrl']}/api/v1/health", timeout=5.0)
        assert r.status_code == 401

        proc.wait(timeout=15)
        time.sleep(0.6)
        backend_pid = int(str(ready_info["backendPid"]))
        electron_pid = int(str(ready_info["electronPid"]))
        assert not _pid_alive(electron_pid), f"Electron PID {electron_pid} still running"
        assert not _pid_alive(backend_pid), f"Backend PID {backend_pid} leaked"
        return {"electron_pid": electron_pid, "backend_pid": backend_pid, "orphans": 0}


def main() -> None:
    sidecar_report = verify_real_data_sidecar()
    electron_report = verify_packaged_electron_own_pids()
    print(
        json.dumps(
            {
                "live_real_data_sidecar": sidecar_report,
                "packaged_electron": electron_report,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
