# Trading Astra — Analytics Formulas & Metric Definitions

> Added in **Phase 10 (Analytics & Journal)**. All statistics are computed deterministically and headlessly in Python (`decimal.Decimal`) inside [`backend/app/analytics/`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/calculator.py). The React renderer performs **zero** metric math and displays server-supplied formatted strings and pre-binned chart series.

---

## 1. Arithmetic Precision & Formatting Rules

- **Numeric Type:** All monetary values, P&L figures, cost shares, win rates, drawdowns, daily returns, Sharpe/Sortino intermediate terms, and R-multiples use Python `decimal.Decimal`.
- **Rounding Rule (`quant2` / `q2s`):** Formatted ratios, percentages, and monetary outputs quantize to `0.01` using `ROUND_HALF_UP`.
- **Zero-Loss / Undefined Denominator Handling:**
  - When there are no losing trades (`gross_loss_abs == 0`), `profit_factor` is `null`, `profit_factor_display` is `"n/a"`, and `profit_factor_infinite` is `true` if `gross_profit > 0`.
  - When `avg_loss` is `null` or `0`, `payoff_ratio` is `null` and `payoff_ratio_display` is `"n/a"`.
  - When `total_trades == 0`, summary counts default to `0` and ratios report `"0.00"` / `"n/a"` cleanly without exceptions.

---

## 2. Headline Summary Metrics

Computed from closed trades (`session_trades` or live rewind-adjusted `TradingRuntime` history) sorted by `(close_time_utc, position_id)` in [`metrics.py`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/metrics.py):

| Metric | Formula / Definition |
|---|---|
| `net_pnl` | $\sum_{i=1}^{N} \text{net\_pnl}_i$ |
| `gross_pnl` | $\sum_{i=1}^{N} \text{gross\_pnl}_i$ |
| `return_percent` | $(\text{net\_pnl} / \text{starting\_balance}) \times 100$ (or `0.00` if `starting_balance <= 0`) |
| `winning_trades` | Count of closed trades with $\text{net\_pnl}_i > 0$ |
| `losing_trades` | Count of closed trades with $\text{net\_pnl}_i < 0$ |
| `breakeven_trades` | Count of closed trades with $\text{net\_pnl}_i == 0$ |
| `win_rate_percent` | $(\text{winning\_trades} / N) \times 100$ |
| `profit_factor` | $\sum_{\text{win}} \text{net\_pnl} \; / \; \left|\sum_{\text{loss}} \text{net\_pnl}\right|$ (`"n/a"` if denominator $= 0$) |
| `expectancy_money` | $\text{net\_pnl} / N$ |
| `avg_win` / `avg_loss` | Mean net P&L across winners / mean signed net P&L across losers |
| `payoff_ratio` | $\text{avg\_win} / |\text{avg\_loss}|$ (`"n/a"` if no losses) |
| `avg_r`, `expectancy_r`, `best_r`, `worst_r` | Mean, max, and min over closed trades where `r_multiple` (from initial SL risk) is non-null (`r_trades_count`) |
| `max_consecutive_wins` / `losses` | Longest run of strictly winning (`> 0`) or losing (`< 0`) trades; breakeven resets both streaks to `0` |
| `avg_hold_seconds` | Arithmetic mean of $(\text{close\_time\_utc}_i - \text{open\_time\_utc}_i)$ rounded to nearest second (`min_hold_seconds`, `max_hold_seconds` also recorded) |
| `long_split` / `short_split` | Identical count, win rate, PF, expectancy, net/gross P&L, and `avg_r` metrics segmented by `side == "buy"` vs `"sell"` |

### Exposure / Time in Market

To avoid overcounting simultaneous hedging positions above `100%`, [`_compute_exposure_seconds`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/metrics.py#L92-L119) merges overlapping intervals across all closed trades $(t_{\text{open}}, t_{\text{close}})$ plus currently open intervals $(t_{\text{open}}, t_{\text{cursor}})$:

$$\text{time\_in\_market\_seconds} = \sum_{(a,b) \in \text{merge}(\mathcal{I})} (b - a)$$

$$\text{exposure\_percent} = \min\!\left(100,\; \frac{\text{time\_in\_market\_seconds}}{\text{effective\_end\_utc} - \text{period\_start\_utc}} \times 100\right)$$

---

## 3. Costs & Execution Attribution

Computed in [`compute_summary_metrics`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/metrics.py#L302-L336):

- `commission`, `spread`, `slippage`, and signed `swap` are summed across closed trades (falling back to session account summary spread/slippage totals for pre-Phase-10 legacy sessions where per-trade columns defaulted to zero).
- Positive swap is a financing credit; swap cost drag is defined as:
  $$\text{swap\_drag} = \begin{cases} -\text{swap} & \text{if } \text{swap} < 0 \\ 0 & \text{otherwise} \end{cases}$$
- $\text{total\_costs} = \text{commission} + \text{spread} + \text{slippage} + \text{swap\_drag}$
- `share_of_gross_pnl_percent` $= (\text{total\_costs} / |\text{gross\_pnl}|) \times 100$ (`null` if $\text{gross\_pnl} == 0$)
- `share_of_gross_profit_percent` $= (\text{total\_costs} / \sum_{i:\text{gross}_i > 0} \text{gross\_pnl}_i) \times 100$
- Per-component percentages (`commission_share_percent`, `swap_share_percent`, `spread_share_percent`, `slippage_share_percent`) express each component's share of `total_costs`.
- `ambiguous_fill_count` tracks closed trades/fills flagged as intrabar OHLC tie-break ambiguous.

---

## 4. MAE / MFE Excursion Statistics

Across closed trades that have non-null intrabar excursion telemetry (`trades_with_excursion`):

- `avg_mae_money`, `max_mae_money`: average and worst absolute Maximum Adverse Excursion before close.
- `avg_mfe_money`, `max_mfe_money`: average and best absolute Maximum Favorable Excursion before close.
- Sub-averages `avg_mae_winners`, `avg_mae_losers`, `avg_mfe_winners`, `avg_mfe_losers` segment excursions by winning vs losing trades.

---

## 5. Risk, Drawdown, Periodic Returns & Sharpe / Sortino

Implemented strictly on the **un-downsampled** equity curve inside [`risk.py`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/risk.py):

### Maximum Drawdown Depth, Duration & Recovery

Walking every equity point $(t_k, E_k)$ chronologically starting from peak balance $P = \text{starting\_balance}$:

- When $E_k < P$: current drawdown money is $P - E_k$ and percentage is $((P - E_k) / P) \times 100$.
- Whenever $E_k \ge P$, the current drawdown episode recovers at $t_k$:
  - Peak-to-recovery episode span $= t_{\text{recovery}} - t_{\text{peak}}$ (`longest_drawdown_duration_seconds` tracks the longest episode overall).
  - For the global maximum drawdown (`max_drawdown_money`), `max_drawdown_duration_seconds` spans $t_{\text{peak}} \to t_{\text{recovery}}$ (or $t_{\text{last}}$ if still unrecovered, `is_recovered = false`), and `max_drawdown_recovery_seconds` spans $t_{\text{trough}} \to t_{\text{recovery}}$.

### Daily Equity Returns, Sharpe & Sortino

- Equity points are bucketed by local calendar date in `display_timezone` (e.g., `Asia/Kolkata`, keeping the day's final equity value $E_d$).
- Daily simple returns across active equity days $d_1, \dots, d_M$ (`E_{0} = \text{starting\_balance}`):
  $$r_d = \frac{E_d - E_{d-1}}{E_{d-1}}, \qquad e_d = r_d - \frac{r_{f,\text{annual}}}{252}$$
- **Method (`sharpe_sortino_method`):** `"daily_simple_returns_sample_ddof1_annualized_sqrt252"`
  - Sample standard deviation (`ddof = 1`, denominator $M - 1$):
    $$s_{\text{total}} = \sqrt{\frac{\sum_{d=1}^{M} (e_d - \bar{e})^2}{M - 1}}, \qquad \text{Sharpe} = \frac{\bar{e}}{s_{\text{total}}} \sqrt{252}$$
  - Sortino downside semi-deviation over strictly negative excess returns relative to the daily risk-free threshold:
    $$s_{\text{down}} = \sqrt{\frac{\sum_{d:\,e_d < 0} e_d^2}{M - 1}}, \qquad \text{Sortino} = \frac{\bar{e}}{s_{\text{down}}} \sqrt{252}$$
- **Approximation & Guardrails:**
  - Requires `M >= 2` active days and strictly positive denominator variance; otherwise displays `"n/a"`.
  - Sets `sharpe_sortino_approximate = true` whenever `M < 30` active trading days and attaches an explicit UI badge/note.

### Periodic P&L & Monthly Grid

- `daily_pnl`, `weekly_pnl` (`YYYY-Www` ISO calendar weeks), and `monthly_pnl` (`YYYY-MM`) aggregate day-over-day equity deltas relative to the start-of-period equity in `display_timezone`.
- `monthly_grid` emits 12 cells per year alongside `ytd_pnl` and `ytd_return_percent` (compounded vs the year's opening equity).

---

## 6. Dimensional Breakdowns

Implemented in [`breakdowns.py`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/breakdowns.py); every bucket reports `trades`, `winning_trades`, `losing_trades`, `win_rate_percent`, `net_pnl`, `gross_pnl`, `profit_factor_display`, and `expectancy_money`:

1. **`by_hour` (`00`..`23`)** — Evaluated in `display_timezone` (`open_time_utc.astimezone(ZoneInfo(display_timezone))`), automatically adapting across EST/EDT or other DST transitions.
2. **`by_weekday` (`Mon`..`Sun`)** — Evaluated on trade entry timestamp in `display_timezone`.
3. **`by_month` (`YYYY-MM`)** — Evaluated on trade entry timestamp in `display_timezone`.
4. **`by_trading_session`** — Evaluated strictly in **UTC** (`HH:MM` `[start_utc, end_utc)`) against `open_time_utc`, configurable in **Settings -> Analytics & Trade Journal** (defaults: Asia `00:00–07:00`, London `07:00–13:00`, New York `13:00–21:00`, plus `"Off-Session"` for trades outside configured windows; wrap-around `start > end` supported).
5. **`by_side`** — `Long` (`buy`) vs `Short` (`sell`).
6. **`by_close_reason`** — Normalized `close_reason` (`manual`, `tp`, `sl`, `stop_out`, `end_of_data`, etc.).
7. **`by_lot_bucket`** — `<= 0.05`, `0.06 - 0.20`, `0.21 - 0.50`, `0.51 - 1.00`, `> 1.00`.
8. **`by_holding_bucket`** — `< 5m` (`[0, 300)`s), `5m - 30m`, `30m - 2h`, `2h - 12h`, `12h - 24h`, `> 24h`.

---

## 7. Chart Series, Downsampling & Multi-Session Normalization

Implemented in [`series.py`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/series.py) and [`service.py`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/service.py):

- **Envelope Downsampling:** Long equity/drawdown series (`> max_equity_points`, default `600`, max API param `5000`) are downsampled via `_select_envelope_indices`, which guarantees preservation of the first point, last point, global peak equity point, deepest drawdown trough point, and bucket min/max extrema.
- **Rolling Metrics (`max_points = 400`):** Sliding window over closed trades with $W = \min(20,\; \max(5,\; \lfloor N / 4 \rfloor))$ for $N \ge 8$ (or $W = N$ for $N < 8$), reporting `win_rate_percent`, `expectancy_money`, and `expectancy_r`.
- **P&L Distribution:** Equal-width histogram across net P&L range (up to 12 bins), recording total count, winners, and losers per bin.
- **Session Comparison Normalization (`/api/v1/analytics/compare`):** Curves align to percentage return from each session's `starting_balance`, allowing fair multi-account overlays (`best` / `worst` metric cell highlighting uses strict unrounded numeric comparison with higher-is-better or lower-is-better polarity).
- **Analytics Cache Invalidation:** Results are cached keyed by `(session_id, history_version, display_timezone, settings_hash, max_equity_points)` in [`cache.py`](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/analytics/cache.py) and automatically invalidated on any trade mutation, replay step, Option A rewind, display timezone change, or analytics settings update.
