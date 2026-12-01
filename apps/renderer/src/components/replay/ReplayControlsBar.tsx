import { useState } from 'react';
import type { SpeedMode, StepUnit, Timeframe } from '@trading-astra/shared-types';
import { REPLAY_SPEED_PRESETS, type ReplayStoreState } from '../../replay/replayStore';
import {
  formatReplayClockDisplay,
  parseDisplayDateTimeToUtcIso,
  utcIsoToDisplayDateTimeInput,
} from '../../replay/replayDateUtils';
import { ReplayShortcutsPopover } from './ReplayShortcutsPopover';

interface ReplayControlsBarProps {
  symbol: string;
  viewedTimeframe: Timeframe;
  displayTimezone: string;
  replay: ReplayStoreState;
  onEnterPickMode: () => void;
  onCancelPickMode: () => void;
  onResumeLast: () => void;
  onStartAtUtc: (utcIso?: string) => void;
  onPlayPause: () => void;
  onStepBack: () => void;
  onStepForward: () => void;
  onNextDay: () => void;
  onSeekUtc: (utcIso: string) => void;
  onChangeSpeed: (speed: number, speedMode: SpeedMode) => void;
  onChangeStepUnit: (unit: StepUnit) => void;
  onToggleAutoFollow: () => void;
  onToggleShortcuts: () => void;
  onExitReplay: () => void;
}

export function ReplayControlsBar({
  symbol,
  viewedTimeframe,
  displayTimezone,
  replay,
  onEnterPickMode,
  onCancelPickMode,
  onResumeLast,
  onStartAtUtc,
  onPlayPause,
  onStepBack,
  onStepForward,
  onNextDay,
  onSeekUtc,
  onChangeSpeed,
  onChangeStepUnit,
  onToggleAutoFollow,
  onToggleShortcuts,
  onExitReplay,
}: ReplayControlsBarProps) {
  const rs = replay.replayState;
  const [dateTimeText, setDateTimeText] = useState<string>(() =>
    utcIsoToDisplayDateTimeInput(
      rs?.cursor_utc ?? replay.lastPosition?.cursor_utc,
      displayTimezone,
    ),
  );
  const [inputError, setInputError] = useState<string | null>(null);

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseDisplayDateTimeToUtcIso(dateTimeText, displayTimezone);
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    setInputError(null);
    if (replay.active && rs) {
      onSeekUtc(parsed.isoUtc);
    } else {
      onStartAtUtc(parsed.isoUtc);
    }
  };

  if (!replay.active || !rs) {
    return (
      <div className="replay-bar replay-bar-idle" role="region" aria-label="Replay Launcher">
        <span className="replay-mode-pill">Bar Replay</span>

        {replay.pickStartMode ? (
          <button
            type="button"
            className="btn btn-compact btn-active"
            onClick={onCancelPickMode}
          >
            Cancel Bar Pick (Esc)
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-compact btn-primary"
            onClick={onEnterPickMode}
            title="Click a candlestick on the chart to cut history and start replay"
          >
            Pick Bar on Chart
          </button>
        )}

        <form className="replay-jump-form" onSubmit={handleJumpSubmit}>
          <label className="replay-jump-label" htmlFor="replay-start-input">
            Start ({displayTimezone === 'UTC' ? 'UTC' : 'Display TZ'}):
          </label>
          <input
            id="replay-start-input"
            type="text"
            className="input-control replay-jump-input"
            value={dateTimeText}
            onChange={(e) => {
              setDateTimeText(e.target.value);
              if (inputError) setInputError(null);
            }}
            placeholder="DD-MM-YYYY HH:MM"
            aria-label="Replay start date and time DD-MM-YYYY HH:MM"
          />
          <button type="submit" className="btn btn-compact" disabled={replay.busy}>
            Start Replay
          </button>
        </form>

        <button
          type="button"
          className="btn btn-compact"
          onClick={() => onStartAtUtc(undefined)}
          disabled={replay.busy}
          title={`Start replay from beginning of ${symbol}`}
        >
          From Start
        </button>

        {replay.lastPosition && (
          <button
            type="button"
            className="btn btn-compact"
            onClick={onResumeLast}
            disabled={replay.busy}
            title="Resume from your last saved replay cursor"
          >
            Resume from {formatReplayClockDisplay(replay.lastPosition.cursor_utc, displayTimezone)}
          </button>
        )}

        {inputError && <span className="val-down replay-inline-err">{inputError}</span>}
      </div>
    );
  }

  const speedValue =
    rs.speed_mode === 'timeframe_per_sec' ? 'tf_1' : `bars_${rs.speed}`;

  return (
    <div className="replay-bar replay-bar-active" role="region" aria-label="Replay Controls">
      <div className="replay-status-cluster">
        <span className={`replay-mode-pill status-${rs.status}`}>
          REPLAY · {rs.status.toUpperCase()}
        </span>
        <span className="replay-clock-readout" data-testid="replay-clock">
          {formatReplayClockDisplay(rs.replay_time_utc, displayTimezone)}
        </span>
        <span
          className="replay-native-badge"
          title="Finest native resolution at the current replay cursor"
          data-testid="replay-native-badge"
        >
          Native: {rs.native_resolution_at_cursor}
        </span>
      </div>

      <div className="replay-transport-cluster">
        <button
          type="button"
          className="btn btn-compact"
          onClick={onStepBack}
          title="Step back 1 unit (Left arrow)"
          aria-label="Step Back"
        >
          ◀ Step
        </button>
        <button
          type="button"
          className={`btn btn-compact ${rs.status === 'playing' ? 'btn-active' : 'btn-primary'}`}
          onClick={onPlayPause}
          title="Play / Pause (Space)"
          aria-label={rs.status === 'playing' ? 'Pause' : 'Play'}
        >
          {rs.status === 'playing' ? '❚❚ Pause' : '▶ Play'}
        </button>
        <button
          type="button"
          className="btn btn-compact"
          onClick={onStepForward}
          title="Step forward 1 unit (Right arrow)"
          aria-label="Step Forward"
        >
          Step ▶
        </button>
        <button
          type="button"
          className="btn btn-compact"
          onClick={onNextDay}
          title="Jump to next trading day open (Shift+Right)"
        >
          Next Day
        </button>
      </div>

      <div className="replay-mode-cluster">
        <div className="toggle-pill-group" role="group" aria-label="Step unit">
          <button
            type="button"
            className={`btn btn-compact ${rs.step_unit === 'native' ? 'btn-active' : ''}`}
            onClick={() => onChangeStepUnit('native')}
            title={`Step by finest native bar (${rs.native_resolution_at_cursor})`}
          >
            Native ({rs.native_resolution_at_cursor})
          </button>
          <button
            type="button"
            className={`btn btn-compact ${rs.step_unit === 'timeframe' ? 'btn-active' : ''}`}
            onClick={() => onChangeStepUnit('timeframe')}
            title={`Step by 1 viewed candle (${viewedTimeframe})`}
          >
            Candle ({viewedTimeframe})
          </button>
        </div>

        <label className="replay-speed-label">
          <span>Speed</span>
          <select
            className="select-control replay-speed-select"
            value={speedValue}
            aria-label="Replay speed"
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'tf_1') {
                onChangeSpeed(1, 'timeframe_per_sec');
              } else if (v.startsWith('bars_')) {
                const parsed = Number(v.slice(5));
                if (Number.isFinite(parsed) && parsed > 0) {
                  onChangeSpeed(parsed, 'bars_per_sec');
                }
              }
            }}
          >
            {REPLAY_SPEED_PRESETS.map((spd) => (
              <option key={spd} value={`bars_${spd}`}>
                {spd} bars/s
              </option>
            ))}
            <option value="tf_1">1 candle/s</option>
          </select>
        </label>
      </div>

      <form className="replay-jump-form" onSubmit={handleJumpSubmit}>
        <input
          type="text"
          className="input-control replay-jump-input"
          value={dateTimeText}
          onChange={(e) => {
            setDateTimeText(e.target.value);
            if (inputError) setInputError(null);
          }}
          placeholder="DD-MM-YYYY HH:MM"
          aria-label="Seek date and time DD-MM-YYYY HH:MM"
        />
        <button type="submit" className="btn btn-compact" disabled={replay.busy}>
          Jump
        </button>
      </form>

      <div className="replay-util-cluster">
        <button
          type="button"
          className={`btn btn-compact ${replay.autoFollow ? 'btn-active' : ''}`}
          onClick={onToggleAutoFollow}
          title="Keep chart scrolled to the replay edge as new bars arrive"
        >
          Follow
        </button>
        <div className="replay-shortcuts-wrap">
          <button
            type="button"
            className={`btn btn-compact ${replay.shortcutsOpen ? 'btn-active' : ''}`}
            onClick={onToggleShortcuts}
            aria-label="Replay keyboard shortcuts"
            title="Keyboard shortcuts"
          >
            ?
          </button>
          {replay.shortcutsOpen && <ReplayShortcutsPopover onClose={onToggleShortcuts} />}
        </div>
        <button
          type="button"
          className="btn btn-compact"
          onClick={onExitReplay}
          title="Exit Replay mode cleanly"
        >
          Exit Replay
        </button>
      </div>

      {inputError && <span className="val-down replay-inline-err">{inputError}</span>}
    </div>
  );
}
