# Trading Astra — Headless Trading Engine Reference (Phase 4A + 4B)

## Overview
`TradingEngineCore` (`backend/app/engine/`) is the deterministic, symbol-agnostic, headless execution and portfolio accounting engine used identically by future manual replay trading (4C), automated strategy backtests (Phase 14), and live/paper adapters (Phase 13).

Core invariants:
- **Zero symbol hardcoding:** All tick/pip/contract/lot/currency/margin parameters come strictly from registered `Instrument` entries (`InstrumentSpec`). Crypto vs non-crypto swap calendar rules derive solely from `Instrument.asset_class`.
- **Decimal precision everywhere:** Money (`balance`, `equity`, `used_margin`, `free_margin`, `realized_pnl`, `floating_pnl`, `commission_total`, `swap_total`, `spread_cost_total`, `slippage_cost_total`, `gross_realized_pnl`, `net_realized_pnl`), prices (quantized to `instrument.digits`), and volumes (`lot_min <= volume <= lot_max`, aligned to `lot_step`) use `decimal.Decimal` (`ROUND_HALF_UP`).
- **UTC internally:** Every timestamp is normalized to timezone-aware `UTC`. Per-symbol bars must arrive strictly monotonically (`bar.time_utc > last_bar_time[symbol]`).
- **Zero I/O & 100% deterministic:** No filesystem access, database queries, wall clock (`datetime.now`), or PRNG inside the engine. Serialization (`to_dict()` / `TradingEngineCore.from_dict()`) preserves exact mid-run state.
- **Zero-cost / Off-by-default Realism:** Every Phase 4B feature defaults to `Zero*` or disabled so default `AccountConfig` reproduces Phase 4A behavior identically.

## Package Layout (`backend/app/engine/`)
- [models.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/models.py) — `AccountConfig`, `AccountState`, `Order`, `Position`, `EngineEvent`, `EquityPoint`, `EngineBar`, `InstrumentSpec`, `ActionResult`, `TrailingStopConfig`, `BreakEvenRule`, and enums (`AccountMode`, `IntrabarPolicy`, `OrderStatus`, `PositionStatus`, `CloseReason`, `EventType`, `SpreadUnit`, `DistanceUnit`, `TimeInForce`, `MarginPriceBasis`, `StopOutOrder`, `ChallengeStatus`).
- [contracts.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/contracts.py) — Shared API contracts (`OrderSide`, `OrderType` including `stop_limit`, `OrderRequest`, `PositionSnapshot`, `AccountSnapshot`).
- [errors.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/errors.py) — `EngineErrorCode`, `EngineError`, `EngineConfigError`, `NonMonotonicBarError`.
- [pricing.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/pricing.py) — `SpreadModel` Protocol (`ZeroSpread` default, `FixedSpread`, `SessionSpread`, `DataSpread`), price/spread/distance quantization helpers, raw quote P&L, pip/tick helpers.
- [costs.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/costs.py) — `CommissionModel` (`ZeroCommission` default, `FixedPerLotCommission`, `PercentNotionalCommission`), `SlippageModel` (`ZeroSlippage` default, `FixedSlippage`, `RangeProportionalSlippage`), `SwapConfig`/`SwapRate`, `MarginCallConfig`, `StopOutConfig`.
- [risk.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/risk.py) — `RiskConfig` (`DailyLossBasis`, `DrawdownMode`, `BreachResponse`), `ChallengeConfig` (`ChallengeLockAction`, `ConsistencyRuleHook`, `MaxSingleDayProfitShareHook`).
- [conversion.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/conversion.py) — `ConversionProvider` Protocol and `FixedRateProvider` (identity, direct, exact rational inverse, USD-preferred multi-hop triangulation across user-entered pairs, loud `MISSING_CONVERSION_RATE` error).
- [margin.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/margin.py) — `MarginModel` Protocol and `StandardMarginModel`: `(volume * contract_size * mark_price) / leverage` converted to account currency (`MarginPriceBasis.CURRENT_PRICE` or `MarginPriceBasis.OPEN_PRICE`).
- [orders.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/orders.py) — Order/SL/TP/limit/stop validation and modification checks across bid/ask series.
- [fills.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/fills.py) — Pure bar-by-bar trigger evaluation, gap open detection, SL/TP triggers, and intrabar ambiguity resolution.
- [account.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/account.py) — `AccountLedger` maintaining exact derived equity, free margin, cost totals, margin/risk/challenge statuses, and `margin_level = equity / used_margin` (`None` when `used_margin == 0`).
- [events.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/events.py) — Monotonic `EventLog` (`1..N`) and interval-sampled `EquityRecorder`.
- [engine.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/engine.py) — `TradingEngineCore` orchestration, cached fast paths, swap rollovers, margin/risk/challenge stages, trailing/break-even, OCO/expiry, serialization.
- [scenarios.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/scenarios.py) — JSON scenario runner used by `backend/tests/scenarios/*.json`.

## Bar Bid/Ask Quotes & Asymmetric Execution Series

All historical bar OHLC prices represent **BID** prices; the engine derives **ASK** on each bar via the configured `SpreadModel`:
`ask = quantize_price(bid + spread, spec)`

| Side | Execution / Entry Price | Valuation (Mark) Price | Exit / SL / TP Trigger Series |
|---|---|---|---|
| **LONG (`BUY`)** | `ask` (`o_ask`, `limit_px`, `stop_px`, `c_ask`) | `bid` (`c_bid`) | **BID** series (`bar.low_bid`, `bar.high_bid`) |
| **SHORT (`SELL`)** | `bid` (`o_bid`, `limit_px`, `stop_px`, `c_bid`) | `ask` (`c_ask`) | **ASK** series (`bar.high_ask`, `bar.low_ask`) |

- **Slippage asymmetry:** Applied adversely (`+slip` on BUY fill/close-short, `-slip` on SELL fill/close-long) to **Market**, **Stop**, **Stop-Limit initial trigger**, **SL**, **Stop-Out**, **Risk-Rule**, **Manual close**, and **Reverse** executions — **never** to **Limit** fills or **TP** exits.

## Exact Pipeline Inside `process_bar(bar)`

To guarantee strict causality (zero look-ahead) and `1m` vs `1D` timeframe parity:
1. **Risk Day Boundary Rollover:** Advance cached trading-day start balance/equity & HWM when crossing `daily_anchor` (`O(1)` compare on intra-day bars).
2. **`0a.` Order Expiration:** Cancel pending `DAY` / `GTD` orders globally when `bar_time >= order.expire_time` (`OrderStatus.EXPIRED`, `EventType.ORDER_EXPIRED`) *before* any fills occur.
3. **`0b.` Overnight Swap Rollovers:** For pre-existing open positions whose `(last_swap_check_time, bar_time]` crossed anchor rollover(s) (default `America/New_York 17:00`), apply signed swap credit/debit (`1x`, `triple_swap_weekday`, skipping Sat/Sun for non-crypto, 7 days/week `1x` for `AssetClass.CRYPTO`). Newly opened same-bar positions pay `$0` at entry.
4. **`1.` Existing Open Position SL/TP Exits:** Evaluated using the **previous bar's** SL/TP before any trailing/break-even update.
5. **`2.` Pending Order Evaluation (+ OCO Disambiguation) & Same-Bar Exits:** Evaluates resting orders FIFO; if 2+ siblings in an `oco_group_id` trigger on the same bar, resolves one winner per `IntrabarPolicy` (`ambiguous=True`, incrementing `ambiguous_fills`) and OCO-cancels the siblings (`ORDER_OCO_CANCELLED`).
6. **`3.` Break-Even & Trailing Stop Update (No Look-Ahead):** Evaluates one-shot `BreakEvenRule` (`manual` or automatic) and ratchets active `TrailingStopConfig` from favorable extreme (`H_bid` for LONG, `L_ask` for SHORT; close price for intrabar new entries), taking effect starting **bar `N+1`**.
7. **`4.` Unified Intrabar Safety, Risk & Prop Challenge Scan:** Marks `[open, extreme_1, extreme_2, close]` in policy order without double-penalizing hedged legs:
   - Updates `MarginCallConfig` (hysteresis: arms at `<= level`, re-arms strictly `> level` or when flat).
   - Executes iterative `StopOutConfig` liquidation (`largest_loss_first` or `most_recent_first`) until `margin_level > stop_out.level` or flat (optionally cancelling resting pending orders).
   - Evaluates `RiskConfig` (`max_daily_loss`, static/trailing `max_total_drawdown`) and `ChallengeConfig` (loss breaches checked *before* profit target + `min_trading_days` + `ConsistencyRuleHook`, then `time_limit_days`).
8. **`5.` Account Snapshot & Equity Recording.**

## Cost Accounting Identities

- `spread_cost` and `slippage_cost` are embedded in actual fill prices; prorated slices accumulate in `closed_spread_cost` and `closed_slippage_cost`.
- `pos.realized_pnl`: execution cash P&L from actual fill prices.
- `pos.gross_realized_pnl == pos.realized_pnl + pos.closed_spread_cost + pos.closed_slippage_cost` (cost-free execution P&L).
- `pos.net_realized_pnl == pos.realized_pnl - pos.commission + pos.swap`.
- Global ledger invariants on every step:
  - `equity == balance + floating_pnl`
  - `free_margin == equity - used_margin`
  - `balance - starting_balance == net_realized_pnl == realized_pnl - commission_total + swap_total`
  - On closed portfolios: `net_realized_pnl == gross_realized_pnl - spread_cost_total - slippage_cost_total - commission_total + swap_total`

## Order Automation & Lifecycle Rules
- **Order Expiry:** `GTC` (never expires), `DAY` (expires at next `daily_anchor` close), `GTD` (expires at explicit `expire_time` UTC across all symbols).
- **OCO (`link_orders`, `place_oco_orders`, `place_bracket`):** Filling any member cancels remaining pending siblings (`ORDER_OCO_CANCELLED`); optional `cancel_on_manual_cancel=True` propagates manual cancels.
- **Hedging vs Netting (`AccountMode`):** Hedging isolates positions independently; Netting merges same-side volume at quantized weighted-average `open_price` and closes/reduces/reverses atomically on opposite fills.

## Worked Numerical Examples (Phase 4A + 4B)

1. **Bid/Ask FixedSpread (`XAUUSD`, `spread = 0.50`, `1.00` lot, `100` contract size):**
   - Bar BID close = `2000.00`, ASK = `2000.50`. Market BUY fills @ `2000.50`, `spread_cost = 0.50 * 1.00 * 100 = $50.00`, opening `floating_pnl = -$50.00`.
   - Price moves up +`5.00` (`bid = 2005.00`). Manual close sells @ BID `2005.00`: `realized_pnl = $450.00`, `gross_realized_pnl = $500.00`, `net_realized_pnl = $450.00`.
2. **Round-Turn Commission & Partial Close (`FixedPerLotCommission = $10.00`, `half_open_half_close`):**
   - BUY `1.00` @ `2000.00` charges `$5.00` on open (`balance = $9,995.00`).
   - Close `0.40` @ `2010.00` realizes `+$400.00` and charges `0.40 * $5.00 = $2.00` (`balance = $10,393.00`, `commission_total = $7.00`).
   - Close remaining `0.60` @ `2010.00` realizes `+$600.00` and charges `$3.00` (`balance = $10,990.00`, `net_realized_pnl = +$990.00`).
3. **Break-Even With Cost Recovery (`commission=$5/side`, `swap=-$10.00`, `1.00` lot XAUUSD):**
   - Total costs = `$5 open + $5 close + $10 swap = $20.00` (`0.20` price move on `100` contract size).
   - `move_to_break_even(..., account_for_costs=True)` sets SL to `2000.00 + 0.20 = 2000.20`. Hitting SL yields `realized_pnl = +$20.00`, minus `$10` comm and `$10` swap -> **`net_realized_pnl = $0.00`**.
4. **Overnight Swap & Wednesday Triple Swap (`NY 17:00` Anchor, `long_rate = -$10.00`):**
   - Mon `15:00 UTC` entry -> crosses Mon close (`1x`), Tue close (`1x`), Wed close (`3x` = `-$30`), Thu (`1x`), Fri (`1x`), skips Sat/Sun (`0x`) = `7` nights (`-$70.00`) upon Monday bar arrival (`21:00 UTC` EDT vs `22:00 UTC` EST). `BTCUSD` (`AssetClass.CRYPTO`) charges `1x` every calendar night including Saturday & Sunday (`7` nights/week).
5. **Cross-Currency Conversion (`USDJPY` on `EUR` account, `USDJPY=150`, `EURUSD=1.10`):**
   - `1.00` lot BUY `150.000 -> 151.000`: `+100,000 JPY / 150 / 1.10 = 606.06 EUR`. Missing rates reject immediately with `EngineErrorCode.MISSING_CONVERSION_RATE`.

## Phase 4B Default Values Reference (Core Engine)

All Phase 4B features on `AccountConfig` preserve exact Phase 4A zero-cost / off behavior by default:
- `spread_model`: `None` -> `ZeroSpread()`
- `commission_model`: `None` -> `ZeroCommission()`
- `slippage_model`: `None` -> `ZeroSlippage()`
- `swap_config`: `None` (`SwapConfig(enabled=False, triple_swap_weekday=2, charge_weekends=None)`)
- `margin_price_basis`: `MarginPriceBasis.CURRENT_PRICE` on `AccountConfig` (note: REST `POST /api/v1/trading/attach` defaults to `MarginPriceBasis.OPEN_PRICE` per ADR-042)
- `margin_call`: `None` (`MarginCallConfig(enabled=False, level=Decimal("1.00"))`)
- `stop_out`: `None` (`StopOutConfig(enabled=False, level=Decimal("0.50"), order=StopOutOrder.LARGEST_LOSS_FIRST, cancel_pending_orders=True)`)
- `risk`: `None` (`RiskConfig` defaults all caps to `None`, `daily_loss_basis=EQUITY`, `drawdown_mode=STATIC`, `breach_response=CLOSE_ALL_AND_LOCK`)
- `challenge`: `None` (`ChallengeConfig` defaults `enabled=True` when instantiated, caps `None`, `min_trading_days=0`, `breach_position_action=CLOSE_ALL`)
- `default_break_even`: `None`
- `default_trailing_stop`: `None`
- `AccountConfig` core defaults: `currency="USD"`, `leverage=100`, `mode=AccountMode.HEDGING`, `intrabar_policy=IntrabarPolicy.PESSIMISTIC`, `equity_sample_interval_seconds=3600`, `money_decimals=2`

## Phase 4C Runtime, Light Snapshots & Helpers Reference

### Light Snapshots (`snapshot_light()` / `restore_light()`)
- [LightEngineSnapshot](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/engine/calculations.py) stores only active open positions, resting pending orders, active OCO groups, scalar ledger/risk/swap state, per-symbol `last_bar` references, and integer truncation indices (`event_count`, `equity_count`, `order_history_count`, `position_history_count`).
- Memory and serialized byte size stay O(active positions/orders) rather than growing with closed trades or `event_log` length.

### TradingRuntime & Option A Rewind (`backend/app/trading/`)
- **Rewind Flow (`on_rewind`):** On any backward `step_back` or `seek` to cursor `T`:
  1. Partition journal entries at `cursor_utc <= T` (surviving) vs `> T` (discarded).
  2. If `T < baseline.cursor_utc`, rebuild clean starting engine at `target_bar`. Otherwise locate the latest thinned checkpoint with `cursor_utc <= T`, restore it via `engine.restore_light`, and restore matching active excursion telemetry (`MAE`/`MFE`).
  3. Stream native historical bars strictly in `(ckpt_pos, target_pos]` via `ReplayWindowStore.iter_bar_chunks` (zero future data).
  4. Re-execute any surviving journal commands in `(ckpt, T]` at their exact `cursor_utc` in `journal_seq` order as replay reaches each bar.
  5. Truncate future checkpoints/journal `> T`, emit `trading.rewound` & `trading.state`.
- **Time Convention:** `EngineEvent.time_utc` continues recording the **bar OPEN UTC** timestamp (or initial order/trade action bar open) identically to Phase 4A/4B. All `/api/v1/trading/events`, `/equity`, `/orders` history, and WS `trading.event` / `trading.update` frames include an additive `bar_close_utc` field (`open + native_resolution` via anchor) for UI display clarity.
- **Pre-Trade Helpers & Telemetry (`calculations.py`, `TradingRuntime`):**
  - `calculate_risk_size`: computes lot size from `risk_percent` (on `balance` or `equity`) or fixed `risk_amount`, using SL distance (`price`/`pips`/`ticks`/`points` or `entry_price` + `sl_price`), converting `quote_currency -> account_currency` via `ConversionProvider`, flooring (`ROUND_FLOOR`) to `lot_step`, clamping to `[lot_min, lot_max]` with `clamp_note`, and reporting exact risk amount and pip value.
  - `preview_order` & `preview_position_modify`: zero-side-effect margin impact, free margin after, margin level after, estimated open commission, estimated spread cost, SL/TP P&L in account currency, R:R ratio, pip value, and exact validation rejection code/reason.
  - Runtime excursion telemetry tracks `initial_sl`, `initial_risk_money`, `mfe_money`, `mae_money`, `mfe_price`, `mae_price`, and `r_multiple` across open and closed trades.

## Phase 5 Session Persistence & Lifecycle Notes
- Shared config builders live in [config_builder.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/trading/config_builder.py), powering both `/api/v1/trading/attach` and Phase 5 `SessionManager.create_session` / `open_session` (`margin_price_basis="open_price"` default, `intrabar_policy="pessimistic"` default).
- `TradingRuntime` supports read-only freezing (`read_only` property + `set_read_only()` persisted across checkpoints), blocking commands while still attaching via `TradingManager.attach_restored(...)` so ended sessions preserve complete ledger/trade telemetry on read-only chart inspection.
- Exact `Decimal` session summaries (`net_pnl`, `return_percent`, `win_rate_percent`, `profit_factor`, `max_drawdown_money/percent`, costs breakdown, and `<= 500`-point downsampled equity curves) are computed in [summary.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/sessions/summary.py) with money crossed over HTTP/JSON strictly as strings.

## Phase 6A UI & Trading API Extensions
- **Pre-Trade & Bulk Endpoints ([trading.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/api/trading.py)):**
  - `POST /api/v1/trading/sl-tp-convert`: pure backend converter translating SL/TP inputs (`price`, `pips`, `ticks`, `points`, `money`, `percent_balance`, `rr`) against the current entry price, instrument limits (`digits`, `tick_size`, `pip_size`, `pip_value_per_lot`), and account balance so the UI computes zero P&L or pip conversion math locally.
  - `POST /api/v1/trading/orders/cancel-all`: atomic pending-order clear journaled alongside existing `close_all(filter="all"|"winners"|"losers")` bulk actions.
  - Extended `GET /api/v1/trading/history` with `symbol`, `outcome`, `side`, `close_reason`, `sort_by`, `sort_desc`, `limit`, `offset`, plus server-computed `totals` over the entire matching set for virtualized paging.
- **Additive Quote Stream & Per-Session Ticket Prefs:**
  - `WsTradingUpdatePayload` includes optional `quote_bid`, `quote_ask`, `quote_spread_price`, `quote_spread_pips` synchronized on every tick `seq`.
  - `PUT /api/v1/settings/trading` persists global execution prefs (`one_click_trading=False`, `confirm_order_ticket=True`, `default_lot="0.01"`, panel/dock defaults, audio alerts OFF by default, and custom non-colliding hotkey map); session `chart_state.ticket_prefs` restores per-session last lot, SL/TP unit selectors, and risk mode across close & reopen.
