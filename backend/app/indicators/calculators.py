"""Headless, zero-UI-dependency indicator math calculators and O(1) incremental states."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections import deque
from dataclasses import dataclass, field
from typing import Any

from app.core.errors import FieldValidationError
from app.indicators.schemas import (
    IndicatorComputeSeriesData,
    IndicatorDefinitionSchema,
    IndicatorGuideLineSpec,
    IndicatorOutputSpec,
    IndicatorParamKind,
    IndicatorParamSpec,
    IndicatorPlacement,
    IndicatorSeriesType,
    IndicatorSourceField,
)

SOURCE_OPTIONS = [s.value for s in IndicatorSourceField]


def _extract_source(
    source: str, o: float, h: float, low_px: float, c: float
) -> float:
    if source == "open":
        return o
    if source == "high":
        return h
    if source == "low":
        return low_px
    if source == "hl2":
        return (h + low_px) * 0.5
    if source == "hlc3":
        return (h + low_px + c) / 3.0
    if source == "ohlc4":
        return (o + h + low_px + c) * 0.25
    return c


def _hex_with_alpha(color: str, alpha: float) -> str:
    safe = max(0.05, min(1.0, alpha))
    cleaned = color.strip()
    if cleaned.startswith("#"):
        raw = cleaned[1:]
        if len(raw) == 3:
            raw = "".join(ch + ch for ch in raw)
        if len(raw) == 6:
            try:
                r = int(raw[0:2], 16)
                g = int(raw[2:4], 16)
                b = int(raw[4:6], 16)
                return f"rgba({r}, {g}, {b}, {safe:.2f})"
            except ValueError:
                return cleaned
    return cleaned


def _validate_color(value: Any, default: str, name: str) -> str:
    if not isinstance(value, str):
        return default
    cleaned = value.strip()
    if not cleaned:
        return default
    if not (cleaned.startswith("#") and len(cleaned) in (4, 7)):
        raise FieldValidationError(
            f"Invalid color for {name!r}: expected hex color such as #38bdf8.",
            details={"field": name},
        )
    return cleaned.lower()


@dataclass
class _PendingBar:
    time_sec: int
    open_px: float
    high_px: float
    low_px: float
    close_px: float
    volume: float | None


@dataclass
class IndicatorIncrementalState:
    """Base incremental state holding committed closed history plus optional forming bar."""

    indicator_id: str
    params: dict[str, Any]
    last_bar_time: int | None = None
    pending_bar: _PendingBar | None = None


class IndicatorCalculator(ABC):
    """Contract for built-in (and future Phase 14) headless technical indicators."""

    definition: IndicatorDefinitionSchema

    def normalize_params_and_styles(
        self,
        raw_params: dict[str, Any] | None,
        raw_styles: dict[str, Any] | None,
        custom_name: str | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any], str]:
        """Validate/normalize inputs + styles using declarative `params_schema`."""
        merged_in: dict[str, Any] = {}
        if raw_params:
            merged_in.update(raw_params)
        if raw_styles:
            merged_in.update(raw_styles)

        params_out: dict[str, Any] = {}
        styles_out: dict[str, Any] = {}

        for spec in self.definition.params_schema:
            val = merged_in.get(spec.name, spec.default)
            norm = self._coerce_param(spec, val)
            if spec.group == "style":
                styles_out[spec.name] = norm
            else:
                params_out[spec.name] = norm

        resolved_name = (
            custom_name.strip()
            if custom_name and custom_name.strip()
            else self.format_display_label(params_out, styles_out)
        )
        return params_out, styles_out, resolved_name

    @staticmethod
    def _coerce_param(spec: IndicatorParamSpec, value: Any) -> Any:
        field_details = {"field": spec.name}
        if spec.kind == IndicatorParamKind.INT:
            if isinstance(value, bool):
                raise FieldValidationError(
                    f"{spec.name} must be an integer.", details=field_details
                )
            try:
                iv = int(value)
            except (TypeError, ValueError) as exc:
                raise FieldValidationError(
                    f"{spec.name} must be an integer.", details=field_details
                ) from exc
            if spec.min_val is not None and iv < int(spec.min_val):
                raise FieldValidationError(
                    f"{spec.name} must be >= {int(spec.min_val)}.", details=field_details
                )
            if spec.max_val is not None and iv > int(spec.max_val):
                raise FieldValidationError(
                    f"{spec.name} must be <= {int(spec.max_val)}.", details=field_details
                )
            return iv

        if spec.kind == IndicatorParamKind.FLOAT:
            if isinstance(value, bool):
                raise FieldValidationError(f"{spec.name} must be a number.", details=field_details)
            try:
                fv = float(value)
            except (TypeError, ValueError) as exc:
                raise FieldValidationError(
                    f"{spec.name} must be a number.", details=field_details
                ) from exc
            if spec.min_val is not None and fv < spec.min_val:
                raise FieldValidationError(
                    f"{spec.name} must be >= {spec.min_val}.", details=field_details
                )
            if spec.max_val is not None and fv > spec.max_val:
                raise FieldValidationError(
                    f"{spec.name} must be <= {spec.max_val}.", details=field_details
                )
            return fv

        if spec.kind == IndicatorParamKind.BOOL:
            return bool(value)

        if spec.kind == IndicatorParamKind.SOURCE:
            sv = str(value).strip().lower()
            allowed = spec.options or SOURCE_OPTIONS
            if sv not in allowed:
                raise FieldValidationError(
                    f"Unsupported source {value!r} for {spec.name}.", details=field_details
                )
            return sv

        if spec.kind == IndicatorParamKind.COLOR:
            return _validate_color(value, str(spec.default), spec.name)

        return value

    def format_display_label(
        self, params: dict[str, Any], _styles: dict[str, Any]
    ) -> str:
        """Build human-readable legend title (e.g. `EMA 20`)."""
        del _styles
        return f"{self.definition.short_name} ({params})"

    @abstractmethod
    def warmup_bars(self, params: dict[str, Any]) -> int:
        """Minimum historical bars needed before visible start for convergence."""

    @abstractmethod
    def init_and_compute(
        self,
        *,
        indicator_id: str,
        times: list[int],
        opens: list[float],
        highs: list[float],
        lows: list[float],
        closes: list[float],
        volumes: list[float | None],
        forming_last: bool,
        params: dict[str, Any],
        styles: dict[str, Any],
        slice_start: int = 0,
    ) -> tuple[IndicatorComputeSeriesData, IndicatorIncrementalState]:
        """Compute over full warmup+visible arrays, slice to visible window, return tail state."""

    @abstractmethod
    def step_bar(
        self,
        state: IndicatorIncrementalState,
        *,
        time_sec: int,
        open_px: float,
        high_px: float,
        low_px: float,
        close_px: float,
        volume: float | None,
        forming: bool,
    ) -> tuple[dict[str, float | None], dict[str, str | None]]:
        """Update/advance O(1) incremental state for one revealed or forming bar."""


# ---------------------------------------------------------------------------
# 1. Volume Indicator (histogram + optional SMA overlay)
# ---------------------------------------------------------------------------


@dataclass
class _VolumeState(IndicatorIncrementalState):
    ma_ring: deque[float] = field(default_factory=deque)
    ma_sum: float = 0.0


class VolumeIndicator(IndicatorCalculator):
    """Candle Volume histogram with directional up/down color and optional SMA overlay."""

    definition = IndicatorDefinitionSchema(
        indicator_type="volume",
        name="Volume",
        short_name="Vol",
        category="volume",
        description="Directional bar volume histogram with optional Volume SMA.",
        placement=IndicatorPlacement.PANE,
        params_schema=[
            IndicatorParamSpec(
                name="show_ma",
                label="Volume MA",
                kind=IndicatorParamKind.BOOL,
                default=False,
                group="inputs",
            ),
            IndicatorParamSpec(
                name="ma_length",
                label="MA Length",
                kind=IndicatorParamKind.INT,
                default=20,
                group="inputs",
                min_val=2,
                max_val=200,
                step=1,
            ),
            IndicatorParamSpec(
                name="up_color",
                label="Up Color",
                kind=IndicatorParamKind.COLOR,
                default="#22c55e",
                group="style",
            ),
            IndicatorParamSpec(
                name="down_color",
                label="Down Color",
                kind=IndicatorParamKind.COLOR,
                default="#ef4444",
                group="style",
            ),
            IndicatorParamSpec(
                name="ma_color",
                label="MA Line Color",
                kind=IndicatorParamKind.COLOR,
                default="#f59e0b",
                group="style",
            ),
            IndicatorParamSpec(
                name="opacity",
                label="Bar Opacity",
                kind=IndicatorParamKind.FLOAT,
                default=0.65,
                group="style",
                min_val=0.1,
                max_val=1.0,
                step=0.05,
            ),
        ],
        outputs_schema=[
            IndicatorOutputSpec(
                key="volume",
                label="Volume",
                series_type=IndicatorSeriesType.HISTOGRAM,
                default_color="#22c55e",
                line_width=1,
                pane_height_default=84,
            ),
            IndicatorOutputSpec(
                key="volume_ma",
                label="Vol MA",
                series_type=IndicatorSeriesType.LINE,
                default_color="#f59e0b",
                line_width=1,
                pane_height_default=84,
            ),
        ],
        guide_lines=[],
    )

    def format_display_label(self, params: dict[str, Any], _styles: dict[str, Any]) -> str:
        del _styles
        if params.get("show_ma"):
            return f"Volume {params.get('ma_length', 20)}"
        return "Volume"

    def warmup_bars(self, params: dict[str, Any]) -> int:
        if not params.get("show_ma", True):
            return 0
        return max(int(params.get("ma_length", 20)) - 1, 0)

    def _commit_closed_volume(self, st: _VolumeState, vol: float | None, ma_len: int) -> None:
        if vol is None:
            return
        if len(st.ma_ring) >= ma_len:
            st.ma_sum -= st.ma_ring.popleft()
        st.ma_ring.append(vol)
        st.ma_sum += vol

    def _eval_provisional(
        self,
        st: _VolumeState,
        *,
        open_px: float,
        close_px: float,
        volume: float | None,
        cfg: dict[str, Any],
    ) -> tuple[dict[str, float | None], dict[str, str | None]]:
        show_ma = bool(cfg.get("show_ma", True))
        ma_len = int(cfg.get("ma_length", 20))
        up_color = _hex_with_alpha(
            str(cfg.get("up_color", "#22c55e")), float(cfg.get("opacity", 0.65))
        )
        down_color = _hex_with_alpha(
            str(cfg.get("down_color", "#ef4444")), float(cfg.get("opacity", 0.65))
        )

        vals: dict[str, float | None] = {"volume": volume}
        cols: dict[str, str | None] = {
            "volume": (
                (up_color if close_px >= open_px else down_color) if volume is not None else None
            )
        }
        if show_ma:
            if volume is not None:
                if len(st.ma_ring) >= ma_len:
                    prov_sum = st.ma_sum - st.ma_ring[0] + volume
                    vals["volume_ma"] = prov_sum / ma_len
                elif len(st.ma_ring) + 1 == ma_len:
                    vals["volume_ma"] = (st.ma_sum + volume) / ma_len
                else:
                    vals["volume_ma"] = None
            else:
                vals["volume_ma"] = None
            cols["volume_ma"] = str(cfg.get("ma_color", "#f59e0b"))
        return vals, cols

    def init_and_compute(
        self,
        *,
        indicator_id: str,
        times: list[int],
        opens: list[float],
        highs: list[float],
        lows: list[float],
        closes: list[float],
        volumes: list[float | None],
        forming_last: bool,
        params: dict[str, Any],
        styles: dict[str, Any],
        slice_start: int = 0,
    ) -> tuple[IndicatorComputeSeriesData, IndicatorIncrementalState]:
        cfg = {**params, **styles}
        show_ma = bool(cfg.get("show_ma", True))
        ma_len = int(cfg.get("ma_length", 20))
        st = _VolumeState(indicator_id=indicator_id, params=cfg)

        vol_out: list[float | None] = []
        vol_col: list[str | None] = []
        ma_out: list[float | None] = []

        n = len(times)
        for i in range(n):
            is_last_forming = forming_last and i == n - 1
            v_dict, c_dict = self.step_bar(
                st,
                time_sec=times[i],
                open_px=opens[i],
                high_px=highs[i],
                low_px=lows[i],
                close_px=closes[i],
                volume=volumes[i],
                forming=is_last_forming,
            )
            vol_out.append(v_dict["volume"])
            vol_col.append(c_dict["volume"])
            if show_ma:
                ma_out.append(v_dict.get("volume_ma"))

        vis_vol = vol_out[slice_start:]
        vis_col = vol_col[slice_start:]
        values: dict[str, list[float | None]] = {"volume": vis_vol}
        colors: dict[str, list[str | None]] = {"volume": vis_col}
        latest: dict[str, float | None] = {"volume": vis_vol[-1] if vis_vol else None}

        if show_ma:
            vis_ma = ma_out[slice_start:]
            values["volume_ma"] = vis_ma
            latest["volume_ma"] = vis_ma[-1] if vis_ma else None

        # Ensure ma_len matches parameter usage in incremental step
        _ = ma_len
        return (
            IndicatorComputeSeriesData(
                values=values,
                colors=colors,
                display_label=self.format_display_label(params, styles),
                latest_values=latest,
            ),
            st,
        )

    def step_bar(
        self,
        state: IndicatorIncrementalState,
        *,
        time_sec: int,
        open_px: float,
        high_px: float,
        low_px: float,
        close_px: float,
        volume: float | None,
        forming: bool,
    ) -> tuple[dict[str, float | None], dict[str, str | None]]:
        st = state
        assert isinstance(st, _VolumeState)
        ma_len = int(st.params.get("ma_length", 20))

        if st.last_bar_time is not None and time_sec < st.last_bar_time:
            return {"volume": None}, {"volume": None}

        if (
            st.last_bar_time is not None
            and time_sec > st.last_bar_time
            and st.pending_bar is not None
        ):
            self._commit_closed_volume(st, st.pending_bar.volume, ma_len)
            st.pending_bar = None

        vals, cols = self._eval_provisional(
            st, open_px=open_px, close_px=close_px, volume=volume, cfg=st.params
        )
        st.last_bar_time = time_sec
        if forming:
            st.pending_bar = _PendingBar(
                time_sec=time_sec,
                open_px=open_px,
                high_px=high_px,
                low_px=low_px,
                close_px=close_px,
                volume=volume,
            )
        else:
            st.pending_bar = None
            self._commit_closed_volume(st, volume, ma_len)
        return vals, cols


# ---------------------------------------------------------------------------
# 2. EMA (Exponential Moving Average overlay)
# ---------------------------------------------------------------------------


@dataclass
class _EmaState(IndicatorIncrementalState):
    closed_count: int = 0
    seed_sum: float = 0.0
    closed_ema: float | None = None


class EmaIndicator(IndicatorCalculator):
    """SMA-seeded Exponential Moving Average overlaid on main price pane."""

    definition = IndicatorDefinitionSchema(
        indicator_type="ema",
        name="Exponential Moving Average",
        short_name="EMA",
        category="trend",
        description="Exponential Moving Average (SMA-seeded) plotted over chart candles.",
        placement=IndicatorPlacement.OVERLAY,
        params_schema=[
            IndicatorParamSpec(
                name="length",
                label="Length",
                kind=IndicatorParamKind.INT,
                default=20,
                group="inputs",
                min_val=1,
                max_val=500,
                step=1,
            ),
            IndicatorParamSpec(
                name="source",
                label="Source",
                kind=IndicatorParamKind.SOURCE,
                default="close",
                group="inputs",
                options=SOURCE_OPTIONS,
            ),
            IndicatorParamSpec(
                name="color",
                label="Line Color",
                kind=IndicatorParamKind.COLOR,
                default="#38bdf8",
                group="style",
            ),
            IndicatorParamSpec(
                name="line_width",
                label="Line Width",
                kind=IndicatorParamKind.INT,
                default=2,
                group="style",
                min_val=1,
                max_val=4,
                step=1,
            ),
        ],
        outputs_schema=[
            IndicatorOutputSpec(
                key="ema",
                label="EMA",
                series_type=IndicatorSeriesType.LINE,
                default_color="#38bdf8",
                line_width=2,
            )
        ],
        guide_lines=[],
    )

    def format_display_label(self, params: dict[str, Any], _styles: dict[str, Any]) -> str:
        del _styles
        return f"EMA {params.get('length', 20)} {params.get('source', 'close')}"

    def warmup_bars(self, params: dict[str, Any]) -> int:
        length = int(params.get("length", 20))
        return min(1000, max(length * 4, length + 80))

    @staticmethod
    def _eval_next(st: _EmaState, src_val: float, length: int) -> tuple[float | None, bool, float]:
        next_count = st.closed_count + 1
        if st.closed_ema is None:
            next_sum = st.seed_sum + src_val
            if next_count == length:
                ema_val = next_sum / float(length)
                return ema_val, True, ema_val
            return None, False, next_sum
        k = 2.0 / (float(length) + 1.0)
        ema_val = src_val * k + st.closed_ema * (1.0 - k)
        return ema_val, True, ema_val

    def _commit_closed_bar(self, st: _EmaState, bar: _PendingBar, length: int, source: str) -> None:
        src = _extract_source(source, bar.open_px, bar.high_px, bar.low_px, bar.close_px)
        ema_val, became_ready, accum = self._eval_next(st, src, length)
        st.closed_count += 1
        if became_ready:
            st.closed_ema = ema_val
        else:
            st.seed_sum = accum

    def init_and_compute(
        self,
        *,
        indicator_id: str,
        times: list[int],
        opens: list[float],
        highs: list[float],
        lows: list[float],
        closes: list[float],
        volumes: list[float | None],
        forming_last: bool,
        params: dict[str, Any],
        styles: dict[str, Any],
        slice_start: int = 0,
    ) -> tuple[IndicatorComputeSeriesData, IndicatorIncrementalState]:
        cfg = {**params, **styles}
        st = _EmaState(indicator_id=indicator_id, params=cfg)
        out: list[float | None] = []

        n = len(times)
        for i in range(n):
            v_dict, _ = self.step_bar(
                st,
                time_sec=times[i],
                open_px=opens[i],
                high_px=highs[i],
                low_px=lows[i],
                close_px=closes[i],
                volume=volumes[i],
                forming=(forming_last and i == n - 1),
            )
            out.append(v_dict["ema"])

        vis = out[slice_start:]
        return (
            IndicatorComputeSeriesData(
                values={"ema": vis},
                colors={},
                display_label=self.format_display_label(params, styles),
                latest_values={"ema": vis[-1] if vis else None},
            ),
            st,
        )

    def step_bar(
        self,
        state: IndicatorIncrementalState,
        *,
        time_sec: int,
        open_px: float,
        high_px: float,
        low_px: float,
        close_px: float,
        volume: float | None,
        forming: bool,
    ) -> tuple[dict[str, float | None], dict[str, str | None]]:
        st = state
        assert isinstance(st, _EmaState)
        length = int(st.params.get("length", 20))
        source = str(st.params.get("source", "close"))

        if st.last_bar_time is not None and time_sec < st.last_bar_time:
            return {"ema": None}, {}

        if (
            st.last_bar_time is not None
            and time_sec > st.last_bar_time
            and st.pending_bar is not None
        ):
            self._commit_closed_bar(st, st.pending_bar, length, source)
            st.pending_bar = None

        src = _extract_source(source, open_px, high_px, low_px, close_px)
        ema_val, became_ready, accum = self._eval_next(st, src, length)
        st.last_bar_time = time_sec

        if forming:
            st.pending_bar = _PendingBar(
                time_sec=time_sec,
                open_px=open_px,
                high_px=high_px,
                low_px=low_px,
                close_px=close_px,
                volume=volume,
            )
        else:
            st.pending_bar = None
            st.closed_count += 1
            if became_ready:
                st.closed_ema = ema_val
            else:
                st.seed_sum = accum
        return {"ema": ema_val}, {}


# ---------------------------------------------------------------------------
# 3. RSI (Wilder's Relative Strength Index + optional SMA overlay)
# ---------------------------------------------------------------------------


@dataclass
class _RsiState(IndicatorIncrementalState):
    closed_bars: int = 0
    prev_closed_src: float | None = None
    gain_sum: float = 0.0
    loss_sum: float = 0.0
    avg_gain: float | None = None
    avg_loss: float | None = None
    ma_ring: deque[float] = field(default_factory=deque)
    ma_sum: float = 0.0


class RsiIndicator(IndicatorCalculator):
    """Wilder's Relative Strength Index plotted in a dedicated oscillator sub-pane."""

    definition = IndicatorDefinitionSchema(
        indicator_type="rsi",
        name="Relative Strength Index",
        short_name="RSI",
        category="momentum",
        description="Wilder's RSI oscillator with overbought/oversold guides and optional MA.",
        placement=IndicatorPlacement.PANE,
        params_schema=[
            IndicatorParamSpec(
                name="length",
                label="Length",
                kind=IndicatorParamKind.INT,
                default=14,
                group="inputs",
                min_val=2,
                max_val=200,
                step=1,
            ),
            IndicatorParamSpec(
                name="source",
                label="Source",
                kind=IndicatorParamKind.SOURCE,
                default="close",
                group="inputs",
                options=SOURCE_OPTIONS,
            ),
            IndicatorParamSpec(
                name="show_ma",
                label="Show RSI MA",
                kind=IndicatorParamKind.BOOL,
                default=False,
                group="inputs",
            ),
            IndicatorParamSpec(
                name="ma_length",
                label="MA Length",
                kind=IndicatorParamKind.INT,
                default=14,
                group="inputs",
                min_val=2,
                max_val=200,
                step=1,
            ),
            IndicatorParamSpec(
                name="color",
                label="RSI Color",
                kind=IndicatorParamKind.COLOR,
                default="#a855f7",
                group="style",
            ),
            IndicatorParamSpec(
                name="line_width",
                label="Line Width",
                kind=IndicatorParamKind.INT,
                default=2,
                group="style",
                min_val=1,
                max_val=4,
                step=1,
            ),
            IndicatorParamSpec(
                name="overbought",
                label="Overbought",
                kind=IndicatorParamKind.FLOAT,
                default=70.0,
                group="style",
                min_val=50.0,
                max_val=95.0,
                step=1.0,
            ),
            IndicatorParamSpec(
                name="oversold",
                label="Oversold",
                kind=IndicatorParamKind.FLOAT,
                default=30.0,
                group="style",
                min_val=5.0,
                max_val=50.0,
                step=1.0,
            ),
            IndicatorParamSpec(
                name="ma_color",
                label="MA Color",
                kind=IndicatorParamKind.COLOR,
                default="#f59e0b",
                group="style",
            ),
        ],
        outputs_schema=[
            IndicatorOutputSpec(
                key="rsi",
                label="RSI",
                series_type=IndicatorSeriesType.LINE,
                default_color="#a855f7",
                line_width=2,
                pane_height_default=110,
            ),
            IndicatorOutputSpec(
                key="rsi_ma",
                label="RSI MA",
                series_type=IndicatorSeriesType.LINE,
                default_color="#f59e0b",
                line_width=1,
                pane_height_default=110,
            ),
        ],
        guide_lines=[
            IndicatorGuideLineSpec(
                value=70.0, label="OB", color="#ef4444", dashed=True, param_key="overbought"
            ),
            IndicatorGuideLineSpec(value=50.0, label="Mid", color="#64748b", dashed=True),
            IndicatorGuideLineSpec(
                value=30.0, label="OS", color="#22c55e", dashed=True, param_key="oversold"
            ),
        ],
        price_scale_min=0.0,
        price_scale_max=100.0,
    )

    def format_display_label(self, params: dict[str, Any], _styles: dict[str, Any]) -> str:
        del _styles
        return f"RSI {params.get('length', 14)} {params.get('source', 'close')}"

    def warmup_bars(self, params: dict[str, Any]) -> int:
        length = int(params.get("length", 14))
        ma_len = int(params.get("ma_length", 14)) if params.get("show_ma") else 0
        return min(1000, max(length * 6, length + ma_len + 100))

    @staticmethod
    def _wilder_to_rsi(avg_gain: float, avg_loss: float) -> float:
        if avg_gain <= 0.0 and avg_loss <= 0.0:
            return 50.0
        if avg_loss <= 0.0:
            return 100.0
        if avg_gain <= 0.0:
            return 0.0
        rs = avg_gain / avg_loss
        return 100.0 - (100.0 / (1.0 + rs))

    def _eval_next(
        self, st: _RsiState, src_val: float, length: int
    ) -> tuple[float | None, float | None, float | None]:
        """Return `(rsi, next_avg_gain, next_avg_loss)` cleanly without mutating state."""
        if st.prev_closed_src is None:
            return None, None, None
        delta = src_val - st.prev_closed_src
        gain = delta if delta > 0.0 else 0.0
        loss = -delta if delta < 0.0 else 0.0

        if st.avg_gain is None or st.avg_loss is None:
            diff_count = st.closed_bars
            if diff_count == length:
                ag = (st.gain_sum + gain) / float(length)
                al = (st.loss_sum + loss) / float(length)
                return self._wilder_to_rsi(ag, al), ag, al
            return None, None, None

        ag = (st.avg_gain * float(length - 1) + gain) / float(length)
        al = (st.avg_loss * float(length - 1) + loss) / float(length)
        return self._wilder_to_rsi(ag, al), ag, al

    def _commit_closed_bar(
        self, st: _RsiState, bar: _PendingBar, length: int, ma_len: int, source: str
    ) -> None:
        src = _extract_source(source, bar.open_px, bar.high_px, bar.low_px, bar.close_px)
        rsi_val, ag, al = self._eval_next(st, src, length)
        if st.prev_closed_src is not None and st.avg_gain is None:
            delta = src - st.prev_closed_src
            st.gain_sum += delta if delta > 0.0 else 0.0
            st.loss_sum += -delta if delta < 0.0 else 0.0
        if ag is not None and al is not None:
            st.avg_gain = ag
            st.avg_loss = al
        st.prev_closed_src = src
        st.closed_bars += 1
        if rsi_val is not None:
            if len(st.ma_ring) >= ma_len:
                st.ma_sum -= st.ma_ring.popleft()
            st.ma_ring.append(rsi_val)
            st.ma_sum += rsi_val

    def init_and_compute(
        self,
        *,
        indicator_id: str,
        times: list[int],
        opens: list[float],
        highs: list[float],
        lows: list[float],
        closes: list[float],
        volumes: list[float | None],
        forming_last: bool,
        params: dict[str, Any],
        styles: dict[str, Any],
        slice_start: int = 0,
    ) -> tuple[IndicatorComputeSeriesData, IndicatorIncrementalState]:
        cfg = {**params, **styles}
        show_ma = bool(cfg.get("show_ma", False))
        st = _RsiState(indicator_id=indicator_id, params=cfg)
        rsi_out: list[float | None] = []
        ma_out: list[float | None] = []

        n = len(times)
        for i in range(n):
            v_dict, _ = self.step_bar(
                st,
                time_sec=times[i],
                open_px=opens[i],
                high_px=highs[i],
                low_px=lows[i],
                close_px=closes[i],
                volume=volumes[i],
                forming=(forming_last and i == n - 1),
            )
            rsi_out.append(v_dict["rsi"])
            if show_ma:
                ma_out.append(v_dict.get("rsi_ma"))

        vis_rsi = rsi_out[slice_start:]
        values: dict[str, list[float | None]] = {"rsi": vis_rsi}
        latest: dict[str, float | None] = {"rsi": vis_rsi[-1] if vis_rsi else None}
        if show_ma:
            vis_ma = ma_out[slice_start:]
            values["rsi_ma"] = vis_ma
            latest["rsi_ma"] = vis_ma[-1] if vis_ma else None

        return (
            IndicatorComputeSeriesData(
                values=values,
                colors={},
                display_label=self.format_display_label(params, styles),
                latest_values=latest,
            ),
            st,
        )

    def step_bar(
        self,
        state: IndicatorIncrementalState,
        *,
        time_sec: int,
        open_px: float,
        high_px: float,
        low_px: float,
        close_px: float,
        volume: float | None,
        forming: bool,
    ) -> tuple[dict[str, float | None], dict[str, str | None]]:
        st = state
        assert isinstance(st, _RsiState)
        length = int(st.params.get("length", 14))
        source = str(st.params.get("source", "close"))
        show_ma = bool(st.params.get("show_ma", False))
        ma_len = int(st.params.get("ma_length", 14))

        if st.last_bar_time is not None and time_sec < st.last_bar_time:
            return {"rsi": None}, {}

        if (
            st.last_bar_time is not None
            and time_sec > st.last_bar_time
            and st.pending_bar is not None
        ):
            self._commit_closed_bar(st, st.pending_bar, length, ma_len, source)
            st.pending_bar = None

        src = _extract_source(source, open_px, high_px, low_px, close_px)
        rsi_val, ag, al = self._eval_next(st, src, length)

        out: dict[str, float | None] = {"rsi": rsi_val}
        if show_ma:
            if rsi_val is not None:
                if len(st.ma_ring) >= ma_len:
                    out["rsi_ma"] = (st.ma_sum - st.ma_ring[0] + rsi_val) / float(ma_len)
                elif len(st.ma_ring) + 1 == ma_len:
                    out["rsi_ma"] = (st.ma_sum + rsi_val) / float(ma_len)
                else:
                    out["rsi_ma"] = None
            else:
                out["rsi_ma"] = None

        st.last_bar_time = time_sec
        if forming:
            st.pending_bar = _PendingBar(
                time_sec=time_sec,
                open_px=open_px,
                high_px=high_px,
                low_px=low_px,
                close_px=close_px,
                volume=volume,
            )
        else:
            st.pending_bar = None
            self._commit_closed_bar(
                st,
                _PendingBar(
                    time_sec=time_sec,
                    open_px=open_px,
                    high_px=high_px,
                    low_px=low_px,
                    close_px=close_px,
                    volume=volume,
                ),
                length,
                ma_len,
                source,
            )
        return out, {}
