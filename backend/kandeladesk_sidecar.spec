# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller specification for the KandelaDesk headless Python sidecar (--onedir)."""

from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files

SPEC_DIR = Path(SPECPATH).resolve()

datas = [
    (str(SPEC_DIR / "app" / "db" / "migrations"), "app/db/migrations"),
    (str(SPEC_DIR / "app" / "instruments" / "presets.json"), "app/instruments"),
]
datas += collect_data_files("tzdata")

hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "tzdata",
    "zoneinfo",
]

excludes = [
    # Dev/test/typechecking/linting tooling — must NEVER ship in installer
    "pytest",
    "_pytest",
    "pluggy",
    "iniconfig",
    "mypy",
    "mypy_extensions",
    "librt",
    "ruff",
    "httpx",
    "httpx2",
    "httpcore",
    "httpcore2",
    "Pygments",
    "pygments",
    "pip",
    "setuptools",
    "pkg_resources",
    "wheel",
    "PyInstaller",
    "pyinstaller_hooks_contrib",
    "altgraph",
    "pefile",
    "pywin32_ctypes",
    # Unused heavyweight stdlib / GUI / test-data modules
    "tkinter",
    "_tkinter",
    "turtle",
    "idlelib",
    "test",
    "unittest",
    "pyarrow.tests",
    # Proprietary broker package (GPLv3 incompatible — MUST NEVER be bundled)
    "MetaTrader5",
]

a = Analysis(
    [str(SPEC_DIR / "app" / "run_sidecar.py")],
    pathex=[str(SPEC_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
    optimize=0,
)

def _keep_bundled_entry(entry):
    dest = str(entry[0]).replace("\\", "/").lower()
    return not (
        dest.startswith("pyarrow/tests")
        or dest.startswith("pyarrow/include")
        or "/__pycache__/" in dest
    )

a.datas = [e for e in a.datas if _keep_bundled_entry(e)]
a.binaries = [e for e in a.binaries if _keep_bundled_entry(e)]
a.pure = [e for e in a.pure if _keep_bundled_entry(e)]

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="kandeladesk-sidecar",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="sidecar",
)
