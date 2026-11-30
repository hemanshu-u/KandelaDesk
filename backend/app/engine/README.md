# Trading Engine (Phase 4)

This package is intentionally a contract-only placeholder in Phase 0.

## Responsibility
- Single headless simulation and execution engine shared by:
  - Manual replay trading (Phase 6)
  - Automated strategy execution (Phase 14)
  - Paper/live execution adapters (Phase 13)
- Owns order lifecycle (market, limit, stop, SL/TP), position accounting, margin/lot validation via `Instrument`, realized/unrealized PnL, and equity curve updates.
- Never hardcodes instrument specs; always queries `InstrumentRegistry`.

## Implemented in Phase 0
- `contracts.py`: `TradingEngine` Protocol and order/account/position contract models only.
