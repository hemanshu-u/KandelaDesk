"""Extensible indicator registry mapping `indicator_type` to calculators & metadata."""

from __future__ import annotations

from app.core.errors import FieldValidationError
from app.indicators.calculators import (
    EmaIndicator,
    IndicatorCalculator,
    RsiIndicator,
    VolumeIndicator,
)
from app.indicators.schemas import IndicatorDefinitionSchema


class IndicatorRegistry:
    """Thread-safe catalog of registered headless indicator calculators."""

    def __init__(self, calculators: list[IndicatorCalculator] | None = None) -> None:
        items = calculators if calculators is not None else [
            VolumeIndicator(),
            EmaIndicator(),
            RsiIndicator(),
        ]
        self._calculators: dict[str, IndicatorCalculator] = {}
        for calc in items:
            self.register(calc)

    def register(self, calculator: IndicatorCalculator) -> None:
        """Register an indicator calculator under its `indicator_type`."""
        key = calculator.definition.indicator_type.strip().lower()
        self._calculators[key] = calculator

    def get(self, indicator_type: str) -> IndicatorCalculator:
        """Return calculator for `indicator_type`, or raise FieldValidationError."""
        key = indicator_type.strip().lower()
        calc = self._calculators.get(key)
        if calc is None:
            raise FieldValidationError(
                f"Unknown indicator_type {indicator_type!r}. "
                f"Available: {', '.join(sorted(self._calculators.keys()))}.",
                details={"field": "indicator_type"},
            )
        return calc

    def list_definitions(self) -> list[IndicatorDefinitionSchema]:
        """Return all registered indicator catalog schemas in stable order."""
        return [calc.definition for calc in self._calculators.values()]


DEFAULT_INDICATOR_REGISTRY = IndicatorRegistry()
