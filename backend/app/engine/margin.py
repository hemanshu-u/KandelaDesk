"""Margin calculation abstraction (Phase 4A implements StandardMarginModel)."""

from __future__ import annotations

from decimal import Decimal
from typing import Protocol, runtime_checkable

from app.engine.contracts import OrderSide
from app.engine.conversion import ConversionProvider
from app.engine.errors import EngineError, EngineErrorCode
from app.engine.models import InstrumentSpec
from app.instruments.models import MarginMode


@runtime_checkable
class MarginModel(Protocol):
    """Computes required margin for a position or pending/market order."""

    mode: MarginMode

    def required_margin_quote(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        leverage: int,
    ) -> Decimal:
        """Compute unrounded margin requirement in instrument quote currency."""
        ...

    def required_margin_account(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        leverage: int,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Compute unrounded margin requirement in account currency."""
        ...


class StandardMarginModel:
    """Standard leveraged notional margin: (volume * contract_size * price) / leverage."""

    mode: MarginMode = MarginMode.STANDARD

    def required_margin_quote(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        leverage: int,
    ) -> Decimal:
        """Compute notional-divided-by-leverage margin in quote currency."""
        notional_quote = volume * spec.contract_size * price
        return notional_quote / Decimal(leverage)

    def required_margin_account(
        self,
        *,
        spec: InstrumentSpec,
        side: OrderSide,
        volume: Decimal,
        price: Decimal,
        leverage: int,
        account_currency: str,
        converter: ConversionProvider,
    ) -> Decimal:
        """Compute margin in account currency using converter."""
        margin_quote = self.required_margin_quote(
            spec=spec,
            side=side,
            volume=volume,
            price=price,
            leverage=leverage,
        )
        return converter.convert(margin_quote, spec.quote_currency, account_currency)


_DEFAULT_STANDARD_MODEL = StandardMarginModel()


def get_margin_model(mode: MarginMode) -> MarginModel:
    """Resolve a MarginModel instance for an instrument margin_mode."""
    if mode == MarginMode.STANDARD:
        return _DEFAULT_STANDARD_MODEL
    raise EngineError(
        EngineErrorCode.UNSUPPORTED_MARGIN_MODE,
        f"Margin mode {mode!r} is not implemented.",
    )
