"""Field-level Decimal & market coverage validation for creating trading sessions."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from app.candles.planner import plan_finest_native_slices
from app.candles.service import CandleService
from app.core.errors import FieldValidationError
from app.core.timeframes import Timeframe, ensure_utc, format_iso_utc, parse_iso_utc
from app.db.repositories import DataCatalogRepository
from app.engine import (
    AccountConfig,
    AccountMode,
    EngineError,
    FixedRateProvider,
    IntrabarPolicy,
    MarginPriceBasis,
)
from app.engine.models import ZERO, coerce_decimal
from app.instruments.models import Instrument
from app.instruments.registry import SqliteInstrumentRegistry
from app.providers.base import DataProvider
from app.trading.config_builder import build_account_config_from_attach
from app.trading.schemas import (
    ChallengeConfigInput,
    CommissionConfigInput,
    MarginCallConfigInput,
    RiskConfigInput,
    SlippageConfigInput,
    SpreadConfigInput,
    StopOutConfigInput,
    SwapConfigInput,
    TradingAttachRequest,
)


@dataclass(frozen=True, slots=True)
class SessionValidationWarning:
    """Non-blocking warning surfaced to Wizard when range has short duration or gaps."""

    code: str
    message: str
    details: dict[str, Any]


@dataclass(frozen=True, slots=True)
class ValidatedSessionCreation:
    """Validated session creation bundle with canonical UTC bounds and AccountConfig."""

    name: str
    strategy_name: str
    notes: str
    tags: list[str]
    symbol: str
    instrument: Instrument
    date_range_start_utc: datetime
    date_range_end_utc: datetime
    replay_start_utc: datetime
    timeframe: Timeframe
    data_version: int
    account_config: AccountConfig
    account_config_dict: dict[str, Any]
    cost_config_dict: dict[str, Any]
    risk_config_dict: dict[str, Any]
    challenge_config_dict: dict[str, Any]
    conversion_rates_str: dict[str, str]
    warnings: list[SessionValidationWarning]


def _add_err(
    errors: dict[str, dict[str, str]],
    field: str,
    code: str,
    message: str,
) -> None:
    if field not in errors:
        errors[field] = {"code": code, "message": message}


async def inspect_range_warnings(
    *,
    provider: DataProvider,
    catalog: DataCatalogRepository,
    symbol: str,
    start_utc: datetime,
    end_utc: datetime,
    min_recommended_days: int = 7,
) -> list[SessionValidationWarning]:
    """Compute non-fatal range coverage warnings (gaps or short backtest horizon)."""
    warnings: list[SessionValidationWarning] = []
    span_days = (end_utc - start_utc).total_seconds() / 86_400.0
    if span_days < float(min_recommended_days):
        warnings.append(
            SessionValidationWarning(
                code="SHORT_DATE_RANGE",
                message=(
                    f"Selected date range is only {span_days:.1f} days "
                    f"(recommended >= {min_recommended_days} days for meaningful statistics)."
                ),
                details={"days": round(span_days, 2), "recommended_days": min_recommended_days},
            )
        )

    segments = await provider.get_resolution_coverage(symbol)
    slices = plan_finest_native_slices(segments, min_utc=start_utc)
    clipped: list[tuple[datetime, datetime]] = []
    for slc in slices:
        if slc.start_utc > end_utc:
            continue
        clipped.append((max(slc.start_utc, start_utc), min(slc.end_utc_excl, end_utc)))
    uncovered_gaps = 0
    for idx in range(1, len(clipped)):
        if clipped[idx][0] > clipped[idx - 1][1]:
            uncovered_gaps += 1

    issues = catalog.list_issues(symbol=symbol)
    gap_issues_in_range = 0
    for iss in issues:
        itype = str(iss.get("type", ""))
        if not itype.startswith("gap_") or itype in {
            "gap_expected_weekend",
            "gap_expected_holiday",
        }:
            continue
        raw_start = iss.get("start_utc")
        raw_end = iss.get("end_utc")
        if raw_start is None:
            continue
        iss_start = parse_iso_utc(str(raw_start))
        iss_end = parse_iso_utc(str(raw_end)) if raw_end is not None else iss_start
        if iss_start <= end_utc and iss_end >= start_utc:
            gap_issues_in_range += 1

    if uncovered_gaps > 0 or gap_issues_in_range > 0:
        total_gaps = uncovered_gaps + gap_issues_in_range
        warnings.append(
            SessionValidationWarning(
                code="CROSSES_DATA_GAPS",
                message=(
                    f"Selected range for {symbol} crosses {total_gaps} known data gap(s); "
                    "replay will classify and skip missing intervals honestly."
                ),
                details={
                    "uncovered_segments": uncovered_gaps,
                    "recorded_gap_issues": gap_issues_in_range,
                },
            )
        )
    return warnings


async def validate_session_create(
    *,
    registry: SqliteInstrumentRegistry,
    catalog: DataCatalogRepository,
    provider: DataProvider,
    candle_service: CandleService,
    name: str,
    strategy_name: str,
    notes: str,
    tags: list[str],
    symbol: str,
    date_range_start_utc: datetime,
    date_range_end_utc: datetime,
    replay_start_utc: datetime | None,
    timeframe: Timeframe,
    starting_balance: str | int | float,
    currency: str,
    leverage: int,
    mode: AccountMode,
    intrabar_policy: IntrabarPolicy,
    margin_price_basis: MarginPriceBasis,
    conversion_rates: dict[str, str | int | float],
    spread: SpreadConfigInput | None,
    commission: CommissionConfigInput | None,
    slippage: SlippageConfigInput | None,
    swap: SwapConfigInput | None,
    margin_call: MarginCallConfigInput | None,
    stop_out: StopOutConfigInput | None,
    risk: RiskConfigInput | None,
    challenge: ChallengeConfigInput | None,
    wipeout_floor: str | int | float | None,
) -> ValidatedSessionCreation:
    """Validate complete session creation payload with field-level error codes."""
    errors: dict[str, dict[str, str]] = {}

    cleaned_strategy = strategy_name.strip()
    if not cleaned_strategy:
        _add_err(
            errors,
            "strategy_name",
            "SESSION_STRATEGY_REQUIRED",
            "Strategy name is required.",
        )

    cleaned_name = name.strip()
    if not cleaned_name:
        _add_err(
            errors,
            "name",
            "SESSION_NAME_REQUIRED",
            "Session name must not be empty.",
        )

    cleaned_symbol = symbol.strip().upper()
    inst = registry.get(cleaned_symbol) if cleaned_symbol else None
    has_data = catalog.has_data_for_symbol(inst.symbol) if inst is not None else False
    if inst is None:
        _add_err(
            errors,
            "symbol",
            "SESSION_UNKNOWN_SYMBOL",
            f"Instrument {cleaned_symbol or symbol!r} is not registered.",
        )
    elif not has_data:
        _add_err(
            errors,
            "symbol",
            "SESSION_SYMBOL_NO_DATA",
            f"Instrument {inst.symbol} has no imported market data.",
        )

    try:
        start_utc = ensure_utc(date_range_start_utc, assume_utc_if_naive=False)
    except Exception:
        _add_err(
            errors,
            "date_range_start_utc",
            "SESSION_INVALID_DATE_RANGE",
            "Invalid date_range_start_utc.",
        )
        start_utc = datetime(1970, 1, 1, tzinfo=date_range_start_utc.tzinfo)

    try:
        end_utc = ensure_utc(date_range_end_utc, assume_utc_if_naive=False)
    except Exception:
        _add_err(
            errors,
            "date_range_end_utc",
            "SESSION_INVALID_DATE_RANGE",
            "Invalid date_range_end_utc.",
        )
        end_utc = start_utc

    if start_utc >= end_utc:
        _add_err(
            errors,
            "date_range_end_utc",
            "SESSION_INVALID_DATE_RANGE",
            "Range end must be strictly after range start.",
        )

    rep_start_utc = (
        ensure_utc(replay_start_utc, assume_utc_if_naive=False)
        if replay_start_utc is not None
        else start_utc
    )
    if rep_start_utc < start_utc or rep_start_utc > end_utc:
        _add_err(
            errors,
            "replay_start_utc",
            "SESSION_REPLAY_START_OUT_OF_RANGE",
            "Replay start timestamp must fall within the chosen date range.",
        )

    # Range inside symbol's stored bounds + contains >= 1 active bar
    data_version = 1
    warnings: list[SessionValidationWarning] = []
    if inst is not None and has_data and start_utc < end_utc:
        rng = await candle_service.get_range(inst.symbol)
        data_version = rng.data_version
        if rng.first_bar_utc is None or rng.last_bar_utc is None:
            _add_err(
                errors,
                "symbol",
                "SESSION_SYMBOL_NO_DATA",
                f"No stored market bars available for {inst.symbol}.",
            )
        else:
            segments = await provider.get_resolution_coverage(inst.symbol)
            finest_at_end = sorted(
                (s for s in segments if s.is_active),
                key=lambda s: s.end_utc,
            )
            step_s = 60
            if finest_at_end and finest_at_end[-1].native_resolution.duration_seconds:
                step_s = finest_at_end[-1].native_resolution.duration_seconds
            strict_end_close = rng.last_bar_utc + timedelta(seconds=step_s)
            if start_utc < rng.first_bar_utc:
                _add_err(
                    errors,
                    "date_range_start_utc",
                    "SESSION_RANGE_OUTSIDE_DATA",
                    (
                        f"Range start {format_iso_utc(start_utc)} is earlier than available "
                        f"{inst.symbol} data ({format_iso_utc(rng.first_bar_utc)})."
                    ),
                )
            if end_utc > strict_end_close:
                _add_err(
                    errors,
                    "date_range_end_utc",
                    "SESSION_RANGE_OUTSIDE_DATA",
                    (
                        f"Range end {format_iso_utc(end_utc)} exceeds available "
                        f"{inst.symbol} data ({format_iso_utc(strict_end_close)})."
                    ),
                )
            if "date_range_start_utc" not in errors and "date_range_end_utc" not in errors:
                bounded_rng = await candle_service.get_range(
                    inst.symbol,
                    min_utc=start_utc,
                    as_of_utc=end_utc + timedelta(seconds=step_s),
                )
                if bounded_rng.first_bar_utc is None or bounded_rng.last_bar_utc is None:
                    _add_err(
                        errors,
                        "date_range_start_utc",
                        "SESSION_RANGE_OUTSIDE_DATA",
                        f"No market bars exist for {inst.symbol} inside the selected date range.",
                    )
                else:
                    warnings = await inspect_range_warnings(
                        provider=provider,
                        catalog=catalog,
                        symbol=inst.symbol,
                        start_utc=start_utc,
                        end_utc=end_utc,
                    )

    # Balance
    parsed_balance: Decimal | None = None
    try:
        parsed_balance = coerce_decimal(starting_balance, field_name="starting_balance")
        if not parsed_balance.is_finite() or parsed_balance <= ZERO:
            raise ValueError("balance <= 0")
    except Exception:
        _add_err(
            errors,
            "starting_balance",
            "SESSION_INVALID_BALANCE",
            "Starting balance must be a positive decimal number.",
        )

    # Leverage
    if not (1 <= int(leverage) <= 5000):
        _add_err(
            errors,
            "leverage",
            "SESSION_INVALID_LEVERAGE",
            "Leverage must be an integer between 1 and 5000.",
        )

    # Currency 3..5 ASCII letters
    cleaned_currency = currency.strip().upper()
    if not (
        3 <= len(cleaned_currency) <= 5
        and cleaned_currency.isascii()
        and cleaned_currency.isalpha()
    ):
        _add_err(
            errors,
            "currency",
            "SESSION_INVALID_CURRENCY",
            "Account currency must be 3 to 5 letters (for example USD, EUR, INR).",
        )

    # Conversion rates
    normalized_rates_str: dict[str, str] = {}
    parsed_rates: dict[str, Decimal] = {}
    for pair, raw_val in conversion_rates.items():
        pair_clean = pair.strip()
        if not pair_clean:
            continue
        try:
            d_val = coerce_decimal(raw_val, field_name=f"conversion_rates[{pair_clean}]")
            if not d_val.is_finite() or d_val <= ZERO:
                raise ValueError("rate <= 0")
            parsed_rates[pair_clean] = d_val
            normalized_rates_str[pair_clean] = str(d_val)
        except Exception:
            _add_err(
                errors,
                "conversion_rates",
                "SESSION_INVALID_CONVERSION_RATE",
                f"Conversion rate for {pair_clean!r} must be a positive decimal.",
            )

    if (
        inst is not None
        and "currency" not in errors
        and "conversion_rates" not in errors
        and cleaned_currency != inst.quote_currency.upper()
    ):
        fx_provider = FixedRateProvider(parsed_rates)
        try:
            fx_provider.get_rate(inst.quote_currency, cleaned_currency)
        except Exception:
            _add_err(
                errors,
                "conversion_rates",
                "SESSION_CONVERSION_RATE_REQUIRED",
                (
                    f"Fixed conversion rate is required between quote currency "
                    f"{inst.quote_currency} and account currency {cleaned_currency}."
                ),
            )

    # Optional wipeout floor
    parsed_wipeout: str | None = None
    if wipeout_floor is not None:
        try:
            wf_dec = coerce_decimal(wipeout_floor, field_name="wipeout_floor")
            if not wf_dec.is_finite() or wf_dec < ZERO or (
                parsed_balance is not None and wf_dec >= parsed_balance
            ):
                raise ValueError("bad floor")
            parsed_wipeout = str(wf_dec)
        except Exception:
            _add_err(
                errors,
                "wipeout_floor",
                "SESSION_INVALID_WIPEOUT_FLOOR",
                "Wipeout balance floor must be >= 0 and below starting balance.",
            )

    if errors:
        raise FieldValidationError(
            "Session configuration failed validation.",
            field_errors=errors,
        )

    assert inst is not None
    # Validate full 4A/4B engine configuration construction identically to Trading API
    anchor = None
    attach_req = TradingAttachRequest(
        replay_id="validation_probe",
        starting_balance=str(parsed_balance),
        currency=cleaned_currency,
        leverage=int(leverage),
        mode=mode,
        intrabar_policy=intrabar_policy,
        margin_price_basis=margin_price_basis,
        conversion_rates=normalized_rates_str,
        spread=spread,
        commission=commission,
        slippage=slippage,
        swap=swap,
        margin_call=margin_call,
        stop_out=stop_out,
        risk=risk,
        challenge=challenge,
        daily_anchor=anchor,
        label=cleaned_name,
    )
    try:
        account_cfg = build_account_config_from_attach(attach_req)
    except (EngineError, ValueError) as exc:
        msg = exc.message if isinstance(exc, EngineError) else str(exc)
        raise FieldValidationError(
            msg,
            field_errors={
                "account_config": {"code": "SESSION_INVALID_ENGINE_CONFIG", "message": msg}
            },
        ) from exc

    account_dict = {
        "starting_balance": str(account_cfg.starting_balance),
        "currency": account_cfg.currency,
        "leverage": account_cfg.leverage,
        "mode": account_cfg.mode.value,
        "intrabar_policy": account_cfg.intrabar_policy.value,
        "margin_price_basis": account_cfg.margin_price_basis.value,
        "label": cleaned_name,
        "wipeout_floor": parsed_wipeout,
    }
    cost_dict = {
        "spread": spread.model_dump(mode="json") if spread is not None else None,
        "commission": commission.model_dump(mode="json") if commission is not None else None,
        "slippage": slippage.model_dump(mode="json") if slippage is not None else None,
        "swap": swap.model_dump(mode="json") if swap is not None else None,
        "margin_call": margin_call.model_dump(mode="json") if margin_call is not None else None,
        "stop_out": stop_out.model_dump(mode="json") if stop_out is not None else None,
    }
    risk_dict = risk.model_dump(mode="json") if risk is not None else {}
    challenge_dict = challenge.model_dump(mode="json") if challenge is not None else {}

    cleaned_tags: list[str] = []
    seen_tags: set[str] = set()
    for raw_tag in tags:
        t = raw_tag.strip()
        if t and t.lower() not in seen_tags:
            seen_tags.add(t.lower())
            cleaned_tags.append(t)

    return ValidatedSessionCreation(
        name=cleaned_name,
        strategy_name=cleaned_strategy,
        notes=notes.strip(),
        tags=cleaned_tags,
        symbol=inst.symbol,
        instrument=inst,
        date_range_start_utc=start_utc,
        date_range_end_utc=end_utc,
        replay_start_utc=rep_start_utc,
        timeframe=timeframe,
        data_version=data_version,
        account_config=account_cfg,
        account_config_dict=account_dict,
        cost_config_dict=cost_dict,
        risk_config_dict=risk_dict,
        challenge_config_dict=challenge_dict,
        conversion_rates_str=normalized_rates_str,
        warnings=warnings,
    )
