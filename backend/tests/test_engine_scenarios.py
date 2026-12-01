"""Parametrized pytest runner executing all JSON engine test scenarios."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.engine.scenarios import run_scenario_file

SCENARIOS_DIR = Path(__file__).resolve().parent / "scenarios"
SCENARIO_FILES = sorted(SCENARIOS_DIR.glob("*.json"))


@pytest.mark.parametrize(
    "scenario_path",
    SCENARIO_FILES,
    ids=[path.stem for path in SCENARIO_FILES],
)
def test_engine_scenario(scenario_path: Path) -> None:
    result = run_scenario_file(scenario_path)
    assert result.steps_executed > 0
