# Replay Engine (Phase 3)

This package is intentionally a contract-only placeholder in Phase 0.

## Responsibility
- Owns `ReplayClock` state: current simulation timestamp (UTC), playback state (`stopped`, `playing`, `paused`), speed multiplier, and deterministic stepping (`step_forward`, `step_back`, `seek`).
- Coordinates bar emission with the trading engine and frontend via `replay.*` WebSocket events.
- Must remain headless (no UI dependencies).

## Implemented in Phase 0
- `contracts.py`: `ReplayClock` Protocol and state/speed types only.
