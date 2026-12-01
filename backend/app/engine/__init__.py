"""Headless trading engine contracts and Phase 4A core exports."""

from app.engine.contracts import (
    AccountSnapshot,
    OrderRequest,
    OrderSide,
    OrderType,
    PositionSnapshot,
    TradingEngine,
)
from app.engine.conversion import ConversionProvider, FixedRateProvider
from app.engine.engine import TradingEngineCore
from app.engine.errors import (
    EngineConfigError,
    EngineError,
    EngineErrorCode,
    NonMonotonicBarError,
)
from app.engine.margin import MarginModel, StandardMarginModel, get_margin_model
from app.engine.models import (
    AccountConfig,
    AccountMode,
    AccountState,
    ActionResult,
    CloseReason,
    EngineBar,
    EngineEvent,
    EquityPoint,
    EventType,
    InstrumentSpec,
    IntrabarPolicy,
    Order,
    OrderStatus,
    Position,
    PositionStatus,
)
from app.engine.pricing import SpreadModel, ZeroSpread
from app.engine.scenarios import ScenarioResult, run_scenario, run_scenario_file

__all__ = [
    "AccountConfig",
    "AccountMode",
    "AccountSnapshot",
    "AccountState",
    "ActionResult",
    "CloseReason",
    "ConversionProvider",
    "EngineBar",
    "EngineConfigError",
    "EngineError",
    "EngineErrorCode",
    "EngineEvent",
    "EquityPoint",
    "EventType",
    "FixedRateProvider",
    "InstrumentSpec",
    "IntrabarPolicy",
    "MarginModel",
    "NonMonotonicBarError",
    "Order",
    "OrderRequest",
    "OrderSide",
    "OrderStatus",
    "OrderType",
    "Position",
    "PositionSnapshot",
    "PositionStatus",
    "ScenarioResult",
    "SpreadModel",
    "StandardMarginModel",
    "TradingEngine",
    "TradingEngineCore",
    "ZeroSpread",
    "get_margin_model",
    "run_scenario",
    "run_scenario_file",
]
