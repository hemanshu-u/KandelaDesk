"""Currency conversion interfaces and deterministic FixedRateProvider."""

from __future__ import annotations

from collections import deque
from collections.abc import Mapping
from decimal import Decimal
from typing import Protocol, runtime_checkable

from app.engine.errors import EngineConfigError, EngineError, EngineErrorCode
from app.engine.models import ZERO, DecimalLike, coerce_decimal, decimal_to_str

_ONE = Decimal("1")


@runtime_checkable
class ConversionProvider(Protocol):
    """Converts quote-currency P&L and margin amounts into the account currency."""

    def has_rate(self, from_currency: str, to_currency: str) -> bool:
        """Return True if conversion from from_currency to to_currency is defined."""
        ...

    def get_rate(self, from_currency: str, to_currency: str) -> Decimal:
        """Return conversion multiplier: amount_to = amount_from * rate."""
        ...

    def convert(self, amount: Decimal, from_currency: str, to_currency: str) -> Decimal:
        """Convert amount from from_currency to to_currency without guessing missing rates."""
        ...

    def to_dict(self) -> dict[str, str]:
        """Serialize provider configuration cleanly."""
        ...


def parse_currency_pair(pair_key: str) -> tuple[str, str]:
    """Parse pair names like 'EURUSD', 'EUR/USD', 'EUR_USD', or 'USDT/USD' cleanly."""
    cleaned = pair_key.strip().upper()
    for sep in ("/", "_", "-"):
        if sep in cleaned:
            parts = [part.strip() for part in cleaned.split(sep)]
            if len(parts) != 2 or not parts[0] or not parts[1]:
                raise EngineConfigError(
                    EngineErrorCode.INVALID_CONFIG,
                    f"Malformed currency pair key {pair_key!r}.",
                )
            return parts[0], parts[1]

    if len(cleaned) == 6 and cleaned.isalpha():
        return cleaned[:3], cleaned[3:]

    if len(cleaned) > 3 and cleaned.endswith("USD"):
        return cleaned[:-3], "USD"

    raise EngineConfigError(
        EngineErrorCode.INVALID_CONFIG,
        f"Ambiguous currency pair key {pair_key!r}; use 'BASE/QUOTE' separator.",
    )


class FixedRateProvider:
    """User-entered fixed FX conversion rates with automatic inverse and 2-hop bridging.

    Suppose the account currency is USD and user specifies ``{"USDJPY": 150}``:
    - ``convert(15000, "JPY", "USD")`` divides by ``150`` (exact ``100``).
    - ``convert(100, "USD", "JPY")`` multiplies by ``150`` (exact ``15000``).

    If only entered pairs form a path (for example ``USDJPY=150`` and ``EURUSD=1.10``),
    deterministic shortest-path triangulation converts ``JPY -> USD -> EUR`` by preferring
    ``USD`` bridges first, then alphabetical bridges. Unconnected currencies always fail
    loudly with ``MISSING_CONVERSION_RATE``.
    """

    def __init__(self, rates: Mapping[str, DecimalLike] | None = None) -> None:
        self._raw_rates: dict[tuple[str, str], Decimal] = {}
        self._adj: dict[str, list[tuple[str, bool, Decimal]]] = {}
        self._path_cache: dict[tuple[str, str], list[tuple[bool, Decimal]]] = {}

        if rates:
            for pair_key, raw_rate in rates.items():
                base, quote = parse_currency_pair(pair_key)
                if base == quote:
                    raise EngineConfigError(
                        EngineErrorCode.INVALID_CONFIG,
                        f"Self-conversion pair {pair_key!r} is redundant.",
                    )
                rate = coerce_decimal(raw_rate, field_name=f"conversion_rates[{pair_key}]")
                if rate <= ZERO:
                    raise EngineConfigError(
                        EngineErrorCode.INVALID_CONFIG,
                        f"Conversion rate for {pair_key!r} must be positive, got {rate}.",
                    )
                self._raw_rates[(base, quote)] = rate

        self._rebuild_graph()

    def _rebuild_graph(self) -> None:
        adj: dict[str, list[tuple[str, bool, Decimal]]] = {}
        for (base, quote), rate in sorted(self._raw_rates.items()):
            # Edge (base -> quote): multiply by rate.
            adj.setdefault(base, []).append((quote, True, rate))
            # Inverse edge (quote -> base): divide directly to avoid rounding drift.
            adj.setdefault(quote, []).append((base, False, rate))

        # Order neighbors deterministically: USD bridge first, then alphabetical.
        for neighbors in adj.values():
            neighbors.sort(key=lambda item: (0 if item[0] == "USD" else 1, item[0]))

        self._adj = adj
        self._path_cache.clear()

    def _find_path(self, src: str, dst: str) -> list[tuple[bool, Decimal]] | None:
        key = (src, dst)
        cached = self._path_cache.get(key)
        if cached is not None:
            return cached

        # Fast check for direct or direct inverse
        direct = self._raw_rates.get((src, dst))
        if direct is not None:
            path = [(True, direct)]
            self._path_cache[key] = path
            return path
        inverse = self._raw_rates.get((dst, src))
        if inverse is not None:
            path = [(False, inverse)]
            self._path_cache[key] = path
            return path

        # Deterministic BFS for multi-hop entered rates (typically 2 hops, e.g. JPY -> USD -> EUR)
        if src not in self._adj or dst not in self._adj:
            return None

        queue: deque[tuple[str, list[tuple[bool, Decimal]]]] = deque([(src, [])])
        visited: set[str] = {src}
        while queue:
            curr, ops = queue.popleft()
            for nxt, is_mul, rate in self._adj.get(curr, ()):
                if nxt in visited:
                    continue
                next_ops = [*ops, (is_mul, rate)]
                if nxt == dst:
                    self._path_cache[key] = next_ops
                    return next_ops
                visited.add(nxt)
                queue.append((nxt, next_ops))

        return None

    def has_rate(self, from_currency: str, to_currency: str) -> bool:
        """Return True when from_currency can be converted deterministically to to_currency."""
        src = from_currency.strip().upper()
        dst = to_currency.strip().upper()
        if not src or not dst:
            return False
        if src == dst:
            return True
        return self._find_path(src, dst) is not None

    def get_rate(self, from_currency: str, to_currency: str) -> Decimal:
        """Return effective multiplier from from_currency to to_currency."""
        src = from_currency.strip().upper()
        dst = to_currency.strip().upper()
        if src == dst:
            return _ONE
        return self.convert(_ONE, src, dst)

    def convert(self, amount: Decimal, from_currency: str, to_currency: str) -> Decimal:
        """Convert amount from from_currency to to_currency with exact rational ordering."""
        src = from_currency.strip().upper()
        dst = to_currency.strip().upper()
        if src == dst:
            return amount

        path = self._find_path(src, dst)
        if path is None:
            raise EngineError(
                EngineErrorCode.MISSING_CONVERSION_RATE,
                f"Missing fixed conversion rate from {src} to {dst}.",
                details={"from_currency": src, "to_currency": dst},
            )

        if amount == ZERO:
            return ZERO

        numerator = amount
        denominator = _ONE
        for is_mul, rate in path:
            if is_mul:
                numerator *= rate
            else:
                denominator *= rate
        return numerator if denominator == _ONE else (numerator / denominator)

    def to_dict(self) -> dict[str, str]:
        """Serialize fixed rates in canonical 'BASE/QUOTE' -> string form."""
        return {
            f"{base}/{quote}": decimal_to_str(rate) or "0"
            for (base, quote), rate in sorted(self._raw_rates.items())
        }

    @classmethod
    def from_dict(cls, payload: dict[str, str]) -> FixedRateProvider:
        """Reconstruct FixedRateProvider from serialized dictionary."""
        return cls(rates=dict(payload))
