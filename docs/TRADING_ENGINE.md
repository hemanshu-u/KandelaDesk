# Trading Astra — Headless Trading Engine Reference (Phase 4A)

## Overview
`TradingEngineCore` (`backend/app/engine/`) is the deterministic, symbol-agnostic, headless execution and portfolio accounting engine used identically by future manual replay trading (4C), automated strategy backtests (Phase 14), and live/paper adapters (Phase 13).

Core invariants:
- **Zero symbol hardcoding:** All tick/pip/contract/lot/currency/margin parameters come strictly from registered `Instrument` entries (`InstrumentSpec`).
- **Decimal precision everywhere:** Money (`balance`, `equity`, `used_margin`, `free_margin`, `realized_pnl`, `floating_pnl`), prices (quantized to `instrument.digits`), and volumes (`lot_min <= volume <= lot_max`, aligned to `lot_step`) use `decimal.Decimal` (`ROUND_HALF_UP`).
- **UTC internally:** Every timestamp is normalized to timezone-aware `UTC`. Per-symbol bars must arrive strictly monotonically (`bar.time_utc > last_bar_time[symbol]`).
- **Zero I/O & 100% deterministic:** No filesystem access, database queries, wall clock (`datetime.now`), or PRNG inside the engine. Serialization (`to_dict()` / `TradingEngineCore.from_dict()`) preserves exact mid-run state.

## Package Layout (`backend/app/engine/`)
- [models.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/models.py) — `AccountConfig`, `AccountState`, `Order`, `Position`, `EngineEvent`, `EquityPoint`, `EngineBar`, `InstrumentSpec`, `ActionResult`, enums (`AccountMode`, `IntrabarPolicy`, `OrderStatus`, `PositionStatus`, `CloseReason`, `EventType`).
- [contracts.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/contracts.py) — Shared API contracts (`OrderSide`, `OrderType` including `stop_limit`, `OrderRequest`, `PositionSnapshot`, `AccountSnapshot`).
- [errors.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/errors.py) — `EngineErrorCode`, `EngineError`, `EngineConfigError`, `NonMonotonicBarError`.
- [pricing.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/pricing.py) — `SpreadModel` Protocol (`ZeroSpread` default in 4A), price/lot quantization, raw quote P&L, pip/tick helpers.
- [conversion.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/conversion.py) — `ConversionProvider` Protocol and `FixedRateProvider` (identity, direct, exact rational inverse, USD-preferred multi-hop triangulation across user-entered pairs, loud `MISSING_CONVERSION_RATE` error).
- [margin.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/margin.py) — `MarginModel` Protocol and `StandardMarginModel`: `(volume * contract_size * mark_price) / leverage` converted to account currency.
- [orders.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/orders.py) — Order/SL/TP/limit/stop validation and modification checks.
- [fills.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/fills.py) — Pure bar-by-bar trigger evaluation, gap open detection, SL/TP triggers, and intrabar ambiguity resolution.
- [account.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/account.py) — `AccountLedger` maintaining exact derived equity, free margin, and `margin_level = equity / used_margin` (`None` when `used_margin == 0`).
- [events.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/events.py) — Monotonic `EventLog` (`1..N`) and interval-sampled `EquityRecorder`.
- [engine.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/engine.py) — `TradingEngineCore` orchestration, `_SymbolSlot` fast path, hedging/netting ledger ops, serialization.
- [scenarios.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/scenarios.py) — JSON scenario runner used by `backend/tests/scenarios/*.json`.

## Order Lifecycle & Complete Fill-Rule Matrix

| Case / Order Type | Trigger Condition on Bar `B` | Fill Price | Flags Set |
|---|---|---|---|
| **Same-Bar Rule** | Pending placed while at bar `B` | Never evaluates on `B` | Evaluates starting `B+1` |
| **Market BUY / SELL** | Submitted in `place_order` | Current close `ask` (BUY) / `bid` (SELL) | Immediate `FILLED` |
| **Buy Limit (`L_p`) — Gap** | `bar.open_ask <= L_p` | `bar.open_ask` | `gap_fill=True` |
| **Buy Limit (`L_p`) — Intrabar** | `bar.open_ask > L_p` and `bar.low_ask <= L_p` | `L_p` | `intrabar=True` |
| **Sell Limit (`L_p`) — Gap** | `bar.open_bid >= L_p` | `bar.open_bid` | `gap_fill=True` |
| **Sell Limit (`L_p`) — Intrabar** | `bar.open_bid < L_p` and `bar.high_bid >= L_p` | `L_p` | `intrabar=True` |
| **Buy Stop (`S_p`) — Gap** | `bar.open_ask >= S_p` | `bar.open_ask` (adverse slippage) | `gap_fill=True` |
| **Buy Stop (`S_p`) — Intrabar** | `bar.open_ask < S_p` and `bar.high_ask >= S_p` | `S_p` | `intrabar=True` |
| **Sell Stop (`S_p`) — Gap** | `bar.open_bid <= S_p` | `bar.open_bid` (adverse slippage) | `gap_fill=True` |
| **Sell Stop (`S_p`) — Intrabar** | `bar.open_bid > S_p` and `bar.low_bid <= S_p` | `S_p` | `intrabar=True` |
| **Stop-Limit (`S_p`, `L_p`) — Untriggered** | First checks `S_p` trigger -> sets `stop_triggered=True` + `ORDER_MODIFIED`. If trigger price satisfies limit ceiling/floor -> fills immediately at trigger. If gapped past limit -> stays `PENDING` (unless opposite excursion pulls back to `L_p`). Pullback ambiguity follows `IntrabarPolicy`. | Trigger px or `L_p` | `stop_triggered=True`, `ambiguous` if intrabar pullback unknown |
| **Stop-Limit (`stop_triggered=True`)** | On later bars, behaves identically to a `LIMIT` order at `L_p` across full OHLC | `open` (gap) or `L_p` | `gap_fill` or `intrabar` |

## Exit & Same-Bar SL/TP Rules

1. **Order of operations inside `process_bar(bar)`:**
   - First evaluate **already-open** positions on `bar.symbol` for SL/TP exits (gap at open `O` takes priority over intrabar extremes `H`/`L`).
   - Next evaluate resting **pending** orders on `bar.symbol` in FIFO creation order.
   - Finally, if a newly filled/opened position has `SL` or `TP`, check same-bar post-entry exits (`resolve_same_bar_entry_exit`).
2. **Intrabar Ambiguity (`IntrabarPolicy`):**
   When both `SL` and `TP` (or an entry trigger whose timing relative to `SL`/`TP` cannot be established solely from OHLC) collide on one bar, `ambiguous=True`, `policy_used`, and `AccountState.ambiguous_fills` increment:
   - `pessimistic` *(default)*: adverse outcome wins (`SL` beats `TP`; uncertain stop-entry SL triggers; uncertain limit-entry TP stays open unless bar close confirms it).
   - `optimistic`: favorable outcome wins (`TP` beats `SL`; uncertain stop-entry survives bar unless bar close violates SL).
   - `ohlc_path`: assumes `O <= C => O -> L -> H -> C` (low visited before high) and `O > C => O -> H -> L -> C` (high visited before low). Close-level violations remain strictly unavoidable regardless of policy.

## Hedging vs Netting Rules

- **`AccountMode.HEDGING` *(default)*:** Every fill opens a distinct `Position` (`pos-000001`, ...). Opposite sides coexist cleanly with independent margin and independent SL/TP.
- **`AccountMode.NETTING`:** One net open `Position` max per symbol:
  - **Same side fill:** Combines volume and recalculates `open_price = quantize_price((V1*P1 + V2*P2) / (V1+V2), digits)`. Updates SL/TP if supplied on new order; emits `POSITION_MODIFIED`.
  - **Opposite smaller fill (`V_new < V_old`):** Partially closes `V_new` lots at fill price (`CloseReason.CLOSED_BY_NETTING`), realizing P&L on balance and emitting `POSITION_PARTIALLY_CLOSED` + `BALANCE_CHANGED`.
  - **Opposite equal fill (`V_new == V_old`):** Closes the position cleanly (`CloseReason.CLOSED_BY_NETTING`).
  - **Opposite larger fill (`V_new > V_old`):** Closes the existing position (`CLOSED_BY_NETTING`) and immediately opens a new opposite `Position` for `V_new - V_old` lots at `fill_price`. Free-margin pre-checks evaluate projected net equity minus residual margin atomically.

## Worked Numerical Examples

1. **XAUUSD Long (`USD` account, leverage `100`):**
   - Spec (`presets.json`): `contract_size=100`, `digits=2`, `pip_size=0.1`.
   - `1.00` lot BUY @ `2000.00` -> `2010.00`: `(2010 - 2000) * 1.00 * 100 = +$1,000.00`. Margin at `2000.00`: `(1.00 * 100 * 2000) / 100 = $2,000.00`.
   - `0.01` lot BUY @ `2000.00` -> `2010.00`: `(2010 - 2000) * 0.01 * 100 = +$10.00`. Margin at `2000.00`: `$20.00`.
2. **EURUSD Long (`USD` account, leverage `100`):**
   - Spec (`presets.json`): `contract_size=100000`, `digits=5`, `pip_size=0.0001`.
   - `1.00` lot `+10 pips` (`1.10000` -> `1.10100`): `+0.00100 * 1.00 * 100000 = +$100.00`. Margin at `1.10000`: `$1,100.00`.
3. **USDJPY Long (`EUR` account, leverage `100`, fixed rates `USDJPY=150`, `EUR/USD=1.10`):**
   - `1.00` lot BUY `150.000` -> `151.000`: `+100,000 JPY` -> `100000 / 150 / 1.10 = 606.06 EUR`.
   - Margin at `150.000`: `150,000 JPY / 150 / 1.10 = 909.09 EUR`.
   - Trading an instrument in `CHF` without an entered `CHF` rate immediately rejects with `EngineErrorCode.MISSING_CONVERSION_RATE`.
