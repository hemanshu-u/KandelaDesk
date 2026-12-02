"""Export FastAPI OpenAPI schema plus core Pydantic contract schemas to JSON."""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path
from typing import Any

from pydantic.json_schema import models_json_schema

from app.alerts.schemas import (
    AlertCreateRequest,
    AlertDeleteResponse,
    AlertEvaluateRequest,
    AlertEvaluateResponse,
    AlertEventsAckRequest,
    AlertEventsAckResponse,
    AlertEventSchema,
    AlertListResponse,
    AlertPriceField,
    AlertRuleSchema,
    AlertScopeType,
    AlertSoundCue,
    AlertSourceKind,
    AlertTargetKind,
    AlertTriggerMode,
    AlertUpdateRequest,
    WsAlertStatePayload,
    WsAlertTriggeredPayload,
)
from app.api.schemas import TradingSettingsSchema
from app.candles.models import (
    Candle,
    ColumnarCandles,
    CoverageSpan,
    SymbolRangeInfo,
    TimeframeCoverageSummary,
    UnavailableRange,
)
from app.core.anchors import DailyCandleAnchor
from app.core.config import Settings
from app.core.contracts import AlertConditionType, AlertRule
from app.core.logging import close_logging
from app.core.timeframes import Timeframe
from app.drawings.schemas import (
    ChartDrawingSchema,
    DrawingAnchorSchema,
    DrawingBatchItem,
    DrawingBatchOpKind,
    DrawingBatchRequest,
    DrawingBatchResponse,
    DrawingClearScopeResponse,
    DrawingCreateRequest,
    DrawingDeleteResponse,
    DrawingListResponse,
    DrawingScopeType,
    DrawingToolDefaultSchema,
    DrawingToolDefaultsResponse,
    DrawingToolType,
    DrawingUpdateRequest,
    UpdateDrawingToolDefaultRequest,
)
from app.engine import (
    AccountMode,
    BreachResponse,
    ChallengeStatus,
    CloseReason,
    CommissionMode,
    DailyLossBasis,
    DistanceUnit,
    DrawdownMode,
    EngineErrorCode,
    IntrabarPolicy,
    MarginPriceBasis,
    OrderStatus,
    PositionStatus,
    RoundTurnTiming,
    SpreadUnit,
    StopOutOrder,
    SwapUnit,
    TimeInForce,
)
from app.engine.contracts import (
    AccountSnapshot,
    OrderRequest,
    OrderSide,
    OrderType,
    PositionSnapshot,
)
from app.engine.risk import ChallengeLockAction
from app.indicators.schemas import (
    ChartIndicatorSchema,
    IndicatorCatalogResponse,
    IndicatorComputeItem,
    IndicatorComputeRequest,
    IndicatorComputeResponse,
    IndicatorComputeSeriesData,
    IndicatorCreateRequest,
    IndicatorDefinitionSchema,
    IndicatorDeleteResponse,
    IndicatorGuideLineSpec,
    IndicatorListResponse,
    IndicatorOutputSpec,
    IndicatorParamKind,
    IndicatorParamSpec,
    IndicatorPlacement,
    IndicatorScopeType,
    IndicatorSeriesType,
    IndicatorSourceField,
    IndicatorTickPoint,
    IndicatorUpdateRequest,
)
from app.ingestion.models import (
    BarTimestampConvention,
    ColumnMapping,
    DetectedSegmentPreview,
    FileInspectionResult,
    ImportFileConfig,
    ImportJobRequest,
    ImportJobSummary,
    MonthlyTimezoneMatch,
    PreviewRow,
    TimestampFormat,
    TimezoneVerificationReport,
)
from app.instruments.models import AssetClass, Instrument, MarginMode, TradingHoursHint
from app.main import create_app
from app.providers.models import (
    Bar,
    ProviderCapabilities,
    QualityBreakdown,
    ResolutionCoverageSegment,
)
from app.replay.contracts import (
    GapKind,
    ReplayClockState,
    ReplayStatus,
    SpeedMode,
    StepUnit,
)
from app.replay.models import (
    GapEncountered,
    ReplayEvent,
    ReplayLastPosition,
    ReplayState,
    ResolutionTransition,
    RevealedBar,
    SnapNotice,
)
from app.sessions.models import (
    SessionEndReason,
    SessionEquityPoint,
    SessionRecord,
    SessionSortField,
    SessionStatus,
    SessionSummary,
    SessionTemplateRecord,
    SessionTradeRecord,
)
from app.sessions.schemas import (
    SessionActiveResponse,
    SessionCreateResponse,
    SessionDashboardStats,
    SessionDetailResponse,
    SessionEndResponse,
    SessionListResponse,
    SessionOpenResponse,
    SessionQuotePreview,
    SessionRangeCheckResponse,
    SessionSaveResponse,
    SessionTemplateListResponse,
    SessionValidationWarningSchema,
    WsSessionEndOfRangePayload,
    WsSessionFinishedPayload,
    WsSessionStatePayload,
)
from app.trading.models import RuntimeStatus
from app.trading.schemas import (
    AccountStateSchema,
    CancelAllOrdersRequest,
    ChallengeRulesStateSchema,
    CloseAllPositionsRequest,
    EquityPointItem,
    OrderSchema,
    PositionSchema,
    RiskCalcResponse,
    RiskRulesStateSchema,
    TradingEventItem,
    TradingHistoryResponse,
    TradingHistoryTotalsSchema,
    TradingPreviewResponse,
    TradingQuoteResponse,
    TradingRulesStateSchema,
    TradingSlTpConvertRequest,
    TradingSlTpConvertResponse,
    TradingStateResponse,
)
from app.validation.models import IssueSeverity, IssueType
from app.ws.schemas import (
    WsDataImportProgressPayload,
    WsEchoPayload,
    WsEnvelope,
    WsHeartbeatPayload,
    WsPongPayload,
    WsReplayEventPayload,
    WsReplayStatePayload,
    WsReplayTickPayload,
    WsTradingEventPayload,
    WsTradingProgressPayload,
    WsTradingRewoundPayload,
    WsTradingStatePayload,
    WsTradingUpdatePayload,
)


def build_combined_openapi_schema() -> dict[str, Any]:
    """Build the OpenAPI 3.1 document including all Phase 0 shared contract schemas."""
    with tempfile.TemporaryDirectory() as tmp:
        try:
            app = create_app(
                Settings(data_dir=Path(tmp) / "schema_export", dev_mode=False),
                console_logging=False,
            )
            schema = app.openapi()
        finally:
            close_logging()

    contract_models = [
        (DailyCandleAnchor, "validation"),
        (Candle, "validation"),
        (ColumnarCandles, "validation"),
        (CoverageSpan, "validation"),
        (UnavailableRange, "validation"),
        (TimeframeCoverageSummary, "validation"),
        (SymbolRangeInfo, "validation"),
        (Instrument, "validation"),
        (TradingHoursHint, "validation"),
        (Bar, "validation"),
        (ProviderCapabilities, "validation"),
        (QualityBreakdown, "validation"),
        (ResolutionCoverageSegment, "validation"),
        (ColumnMapping, "validation"),
        (PreviewRow, "validation"),
        (DetectedSegmentPreview, "validation"),
        (FileInspectionResult, "validation"),
        (MonthlyTimezoneMatch, "validation"),
        (TimezoneVerificationReport, "validation"),
        (ImportFileConfig, "validation"),
        (ImportJobRequest, "validation"),
        (ImportJobSummary, "validation"),
        (WsEnvelope, "validation"),
        (WsHeartbeatPayload, "validation"),
        (WsPongPayload, "validation"),
        (WsEchoPayload, "validation"),
        (WsDataImportProgressPayload, "validation"),
        (WsReplayStatePayload, "validation"),
        (WsReplayTickPayload, "validation"),
        (WsReplayEventPayload, "validation"),
        (WsTradingStatePayload, "validation"),
        (WsTradingUpdatePayload, "validation"),
        (WsTradingEventPayload, "validation"),
        (WsTradingRewoundPayload, "validation"),
        (WsTradingProgressPayload, "validation"),
        (WsSessionStatePayload, "validation"),
        (WsSessionEndOfRangePayload, "validation"),
        (WsSessionFinishedPayload, "validation"),
        (SessionRecord, "validation"),
        (SessionSummary, "validation"),
        (SessionTradeRecord, "validation"),
        (SessionEquityPoint, "validation"),
        (SessionTemplateRecord, "validation"),
        (SessionDashboardStats, "validation"),
        (SessionQuotePreview, "validation"),
        (SessionValidationWarningSchema, "validation"),
        (SessionRangeCheckResponse, "validation"),
        (SessionCreateResponse, "validation"),
        (SessionListResponse, "validation"),
        (SessionDetailResponse, "validation"),
        (SessionOpenResponse, "validation"),
        (SessionSaveResponse, "validation"),
        (SessionEndResponse, "validation"),
        (SessionActiveResponse, "validation"),
        (SessionTemplateListResponse, "validation"),
        (AccountStateSchema, "validation"),
        (OrderSchema, "validation"),
        (PositionSchema, "validation"),
        (TradingEventItem, "validation"),
        (EquityPointItem, "validation"),
        (RiskRulesStateSchema, "validation"),
        (ChallengeRulesStateSchema, "validation"),
        (TradingRulesStateSchema, "validation"),
        (TradingStateResponse, "validation"),
        (TradingHistoryTotalsSchema, "validation"),
        (TradingHistoryResponse, "validation"),
        (TradingPreviewResponse, "validation"),
        (TradingSlTpConvertRequest, "validation"),
        (TradingSlTpConvertResponse, "validation"),
        (CancelAllOrdersRequest, "validation"),
        (CloseAllPositionsRequest, "validation"),
        (RiskCalcResponse, "validation"),
        (TradingQuoteResponse, "validation"),
        (TradingSettingsSchema, "validation"),
        (ReplayClockState, "validation"),
        (ReplayState, "validation"),
        (ReplayLastPosition, "validation"),
        (RevealedBar, "validation"),
        (ReplayEvent, "validation"),
        (GapEncountered, "validation"),
        (ResolutionTransition, "validation"),
        (SnapNotice, "validation"),
        (OrderRequest, "validation"),
        (PositionSnapshot, "validation"),
        (AccountSnapshot, "validation"),
        (AlertRule, "validation"),
        (DrawingAnchorSchema, "validation"),
        (ChartDrawingSchema, "validation"),
        (DrawingCreateRequest, "validation"),
        (DrawingUpdateRequest, "validation"),
        (DrawingBatchItem, "validation"),
        (DrawingBatchRequest, "validation"),
        (DrawingListResponse, "validation"),
        (DrawingBatchResponse, "validation"),
        (DrawingDeleteResponse, "validation"),
        (DrawingClearScopeResponse, "validation"),
        (DrawingToolDefaultSchema, "validation"),
        (UpdateDrawingToolDefaultRequest, "validation"),
        (DrawingToolDefaultsResponse, "validation"),
        (IndicatorParamSpec, "validation"),
        (IndicatorOutputSpec, "validation"),
        (IndicatorGuideLineSpec, "validation"),
        (IndicatorDefinitionSchema, "validation"),
        (IndicatorCatalogResponse, "validation"),
        (ChartIndicatorSchema, "validation"),
        (IndicatorListResponse, "validation"),
        (IndicatorCreateRequest, "validation"),
        (IndicatorUpdateRequest, "validation"),
        (IndicatorDeleteResponse, "validation"),
        (IndicatorComputeSeriesData, "validation"),
        (IndicatorComputeItem, "validation"),
        (IndicatorComputeRequest, "validation"),
        (IndicatorComputeResponse, "validation"),
        (IndicatorTickPoint, "validation"),
        (AlertRuleSchema, "validation"),
        (AlertEventSchema, "validation"),
        (AlertListResponse, "validation"),
        (AlertCreateRequest, "validation"),
        (AlertUpdateRequest, "validation"),
        (AlertDeleteResponse, "validation"),
        (AlertEventsAckRequest, "validation"),
        (AlertEventsAckResponse, "validation"),
        (AlertEvaluateRequest, "validation"),
        (AlertEvaluateResponse, "validation"),
        (WsAlertTriggeredPayload, "validation"),
        (WsAlertStatePayload, "validation"),
    ]
    _, top_level = models_json_schema(
        contract_models,  # type: ignore[arg-type]
        ref_template="#/components/schemas/{model}",
    )
    components = schema.setdefault("components", {})
    schemas = components.setdefault("schemas", {})
    for name, model_schema in top_level.get("$defs", {}).items():
        schemas.setdefault(name, model_schema)

    # Also register standalone string enums referenced by contracts or TypeScript helpers.
    enum_types = {
        "Timeframe": [t.value for t in Timeframe],
        "AssetClass": [a.value for a in AssetClass],
        "MarginMode": [m.value for m in MarginMode],
        "TimestampFormat": [f.value for f in TimestampFormat],
        "BarTimestampConvention": [c.value for c in BarTimestampConvention],
        "IssueSeverity": [s.value for s in IssueSeverity],
        "IssueType": [t.value for t in IssueType],
        "ReplayStatus": [s.value for s in ReplayStatus],
        "StepUnit": [s.value for s in StepUnit],
        "SpeedMode": [s.value for s in SpeedMode],
        "GapKind": [s.value for s in GapKind],
        "OrderSide": [s.value for s in OrderSide],
        "OrderType": [t.value for t in OrderType],
        "OrderStatus": [s.value for s in OrderStatus],
        "PositionStatus": [s.value for s in PositionStatus],
        "CloseReason": [r.value for r in CloseReason],
        "AccountMode": [m.value for m in AccountMode],
        "IntrabarPolicy": [p.value for p in IntrabarPolicy],
        "MarginPriceBasis": [b.value for b in MarginPriceBasis],
        "TimeInForce": [t.value for t in TimeInForce],
        "SpreadUnit": [u.value for u in SpreadUnit],
        "DistanceUnit": [u.value for u in DistanceUnit],
        "CommissionMode": [m.value for m in CommissionMode],
        "RoundTurnTiming": [r.value for r in RoundTurnTiming],
        "SwapUnit": [u.value for u in SwapUnit],
        "StopOutOrder": [o.value for o in StopOutOrder],
        "ChallengeStatus": [c.value for c in ChallengeStatus],
        "DailyLossBasis": [d.value for d in DailyLossBasis],
        "DrawdownMode": [d.value for d in DrawdownMode],
        "BreachResponse": [b.value for b in BreachResponse],
        "ChallengeLockAction": [a.value for a in ChallengeLockAction],
        "EngineErrorCode": [e.value for e in EngineErrorCode],
        "RuntimeStatus": [r.value for r in RuntimeStatus],
        "SessionStatus": [s.value for s in SessionStatus],
        "SessionEndReason": [r.value for r in SessionEndReason],
        "SessionSortField": [f.value for f in SessionSortField],
        "AlertConditionType": [c.value for c in AlertConditionType],
        "AlertScopeType": [s.value for s in AlertScopeType],
        "AlertSourceKind": [s.value for s in AlertSourceKind],
        "AlertTargetKind": [t.value for t in AlertTargetKind],
        "AlertPriceField": [f.value for f in AlertPriceField],
        "AlertTriggerMode": [m.value for m in AlertTriggerMode],
        "AlertSoundCue": [c.value for c in AlertSoundCue],
        "DrawingScopeType": [s.value for s in DrawingScopeType],
        "DrawingToolType": [t.value for t in DrawingToolType],
        "DrawingBatchOpKind": [k.value for k in DrawingBatchOpKind],
        "IndicatorScopeType": [s.value for s in IndicatorScopeType],
        "IndicatorPlacement": [p.value for p in IndicatorPlacement],
        "IndicatorParamKind": [k.value for k in IndicatorParamKind],
        "IndicatorSourceField": [s.value for s in IndicatorSourceField],
        "IndicatorSeriesType": [s.value for s in IndicatorSeriesType],
    }
    for enum_name, values in enum_types.items():
        schemas.setdefault(enum_name, {"type": "string", "enum": values})

    return schema


def main() -> None:
    """Write combined OpenAPI schema JSON to the output file path passed on argv."""
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python -m app.core.schema_export <output_path>")
    output_path = Path(sys.argv[1]).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    schema = build_combined_openapi_schema()
    output_path.write_text(json.dumps(schema, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
