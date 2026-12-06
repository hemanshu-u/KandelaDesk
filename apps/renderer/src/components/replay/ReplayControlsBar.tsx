import {
  CalendarClock,
  ChevronDown,
  Crosshair,
  FastForward,
  HelpCircle,
  History,
  Pause,
  Play,
  Scissors,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';
import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReplayState, SpeedMode, StepUnit, Timeframe } from '@trading-astra/shared-types';
import {
  formatReplayClockDisplay,
  getDisplayZoneShortLabel,
  parseDisplayDateTimeToUtcIso,
  utcIsoToDisplayDateTimeInput,
} from '../../replay/replayDateUtils';
import {
  REPLAY_SPEED_PRESETS,
  type ReplayStore,
  type ReplayStoreState,
} from '../../replay/replayStore';
import { ReplayShortcutsPopover } from './ReplayShortcutsPopover';

interface LiveReplayClockClusterProps {
  replayStore?: ReplayStore;
  fallbackReplayState: ReplayState | null;
  displayTimezone: string;
}

const subscribeNoop = () => () => {};

function LiveReplayClockCluster({
  replayStore,
  fallbackReplayState,
  displayTimezone,
}: LiveReplayClockClusterProps) {
  const subscribedState = useSyncExternalStore(
    replayStore ? replayStore.subscribe : subscribeNoop,
    () => (replayStore ? replayStore.getState().replayState : fallbackReplayState),
    () => fallbackReplayState,
  );
  const rs = replayStore ? subscribedState : fallbackReplayState;
  return (
    <div className="replay-cluster replay-clock-cluster">
      <span
        className="replay-clock-readout"
        data-testid="replay-clock"
        title={
          rs?.replay_time_utc
            ? `Open time of last revealed bar (engine close time: ${formatReplayClockDisplay(rs.replay_time_utc, displayTimezone)})`
            : 'No active replay session'
        }
      >
        {formatReplayClockDisplay(rs?.cursor_utc, displayTimezone)}
      </span>
      {rs?.native_resolution_at_cursor && (
        <span
          className="replay-native-badge"
          data-testid="replay-native-badge"
          title="Native stored bar resolution driving this replay position"
        >
          {rs.native_resolution_at_cursor}
        </span>
      )}
    </div>
  );
}

interface ReplayControlsBarProps {
  symbol: string | null;
  viewedTimeframe: Timeframe;
  displayTimezone: string;
  replay: ReplayStoreState;
  replayStore?: ReplayStore;
  sessionActive?: boolean;
  sessionReadOnly?: boolean;
  onEnterPickMode: () => void;
  onCancelPickMode: () => void;
  onResumeLast: () => void;
  onStartAtUtc: (utcIso: string) => void;
  onPlayPause: () => void;
  onStepBack: () => void;
  onStepForward: () => void;
  onNextDay: () => void;
  onSeekUtc: (utcIso: string) => void;
  onChangeSpeed: (speed: number, mode: SpeedMode) => void;
  onChangeStepUnit: (unit: StepUnit) => void;
  onToggleAutoFollow: () => void;
  onToggleShortcuts: () => void;
  onExitReplay: () => void;
}

type ReplayPopover = 'select_menu' | 'date_start' | 'jump' | null;

export const ReplayControlsBar = memo(function ReplayControlsBar({
  symbol,
  viewedTimeframe,
  displayTimezone,
  replay,
  replayStore,
  sessionActive = false,
  sessionReadOnly = false,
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
  const barRef = useRef<HTMLDivElement | null>(null);
  const [barWidth, setBarWidth] = useState<number>(0);
  const [openPopover, setOpenPopover] = useState<ReplayPopover>(null);
  const [dateInput, setDateInput] = useState<string>('');
  const [jumpInput, setJumpInput] = useState<string>('');
  const [formErr, setFormErr] = useState<string | null>(null);

  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const syncWidth = (w: number) => {
      const floored = Math.floor(w);
      if (floored > 0) setBarWidth(floored);
    };
    syncWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) syncWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isCompactBar = barWidth > 0 && barWidth < 860;
  const isTightBar = barWidth > 0 && barWidth < 740;

  useEffect(() => {
    if (!openPopover) return undefined;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (barRef.current && target && !barRef.current.contains(target)) {
        setOpenPopover(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenPopover(null);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [openPopover]);

  const speedSelectValue = String(rs?.speed ?? 1);
  const zoneShort = getDisplayZoneShortLabel(displayTimezone, rs?.cursor_utc);
  const isPlaying = rs?.status === 'playing';
  const isEnded = rs?.status === 'ended';
  const isPausedByDataChange = Boolean(replay.pausedByDataChange);
  const transportDisabled = !rs || replay.busy;
  const mutatingDisabled = transportDisabled || sessionReadOnly;

  const statusPill = (() => {
    if (replay.pickStartMode) {
      return { text: 'Click a candle', cls: 'status-picking' };
    }
    if (sessionReadOnly) {
      return { text: 'Read-Only', cls: 'status-ended' };
    }
    if (isPausedByDataChange) {
      return { text: 'Data changed — paused', cls: 'status-paused' };
    }
    if (!rs) {
      return { text: 'Ready', cls: 'status-idle' };
    }
    if (rs.status === 'ended') {
      return { text: 'Ended', cls: 'status-ended' };
    }
    if (rs.status === 'playing') {
      return { text: 'Playing', cls: 'status-playing' };
    }
    return { text: 'Paused', cls: 'status-paused' };
  })();

  const handleOpenDateStart = () => {
    setFormErr(null);
    if (!dateInput && rs?.cursor_utc) {
      setDateInput(utcIsoToDisplayDateTimeInput(rs.cursor_utc, displayTimezone));
    } else if (!dateInput && replay.lastPosition?.cursor_utc) {
      setDateInput(
        utcIsoToDisplayDateTimeInput(replay.lastPosition.cursor_utc, displayTimezone),
      );
    }
    setOpenPopover('date_start');
  };

  const handleSubmitDateStart = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseDisplayDateTimeToUtcIso(dateInput, displayTimezone);
    if (!parsed.ok) {
      setFormErr(parsed.error);
      return;
    }
    setFormErr(null);
    setOpenPopover(null);
    onStartAtUtc(parsed.isoUtc);
  };

  const handleSubmitJump = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseDisplayDateTimeToUtcIso(jumpInput, displayTimezone);
    if (!parsed.ok) {
      setFormErr(parsed.error);
      return;
    }
    setFormErr(null);
    setOpenPopover(null);
    onSeekUtc(parsed.isoUtc);
  };

  const resumeLabel = replay.lastPosition
    ? `Resume (${formatReplayClockDisplay(replay.lastPosition.cursor_utc, displayTimezone)})`
    : null;

  return (
    <div
      ref={barRef}
      className={`replay-bar ${rs ? 'replay-bar-active' : 'replay-bar-idle'} ${
        isCompactBar ? 'replay-bar-compact' : ''
      } ${isTightBar ? 'replay-bar-tight' : ''}`}
      data-slot="replay-bar"
      aria-label="Bar replay controls"
    >
      <div className="replay-cluster replay-start-cluster">
        <div className="replay-split-btn popover-anchor">
          <button
            type="button"
            className={`rb-btn rb-btn-select ${replay.pickStartMode ? 'active' : ''}`}
            disabled={!symbol || replay.busy}
            onClick={() => {
              setOpenPopover(null);
              if (replay.pickStartMode) {
                onCancelPickMode();
              } else {
                onEnterPickMode();
              }
            }}
            title={
              replay.pickStartMode
                ? 'Cancel bar selection (Esc)'
                : sessionReadOnly
                  ? 'Pick a candle on chart to scrub visually'
                  : sessionActive
                    ? 'Pick a candle on chart to jump or rewind replay'
                    : 'Pick replay start candle on chart'
            }
          >
            <Scissors size={13} strokeWidth={1.75} aria-hidden="true" />
            <span className="rb-label-select-bar">
              {replay.pickStartMode ? 'Cancel pick' : 'Select bar'}
            </span>
          </button>
          <button
            type="button"
            className={`rb-btn rb-btn-chevron ${openPopover === 'select_menu' ? 'active' : ''}`}
            disabled={!symbol || replay.busy}
            aria-label="Select bar options"
            aria-expanded={openPopover === 'select_menu' || openPopover === 'date_start'}
            onClick={() => {
              setFormErr(null);
              setOpenPopover((p) => (p === 'select_menu' ? null : 'select_menu'));
            }}
            title={sessionActive ? 'Replay jump options' : 'Replay start options'}
          >
            <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>

          {openPopover === 'select_menu' && (
            <div
              className="rb-popover rb-popover-start"
              role="menu"
              aria-label="Replay start options"
            >
              <button
                type="button"
                role="menuitem"
                className="rb-menu-item"
                onClick={() => {
                  setOpenPopover(null);
                  onEnterPickMode();
                }}
              >
                <Scissors size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>Select bar on chart</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="rb-menu-item"
                onClick={handleOpenDateStart}
              >
                <CalendarClock size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>Select date and time</span>
              </button>
              {!sessionActive && resumeLabel && (
                <button
                  type="button"
                  role="menuitem"
                  className="rb-menu-item"
                  onClick={() => {
                    setOpenPopover(null);
                    onResumeLast();
                  }}
                >
                  <History size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{resumeLabel}</span>
                </button>
              )}
            </div>
          )}

          {openPopover === 'date_start' && (
            <div
              className="rb-popover rb-popover-form"
              role="dialog"
              aria-label="Start replay at date and time"
            >
              <div className="popover-header">
                <span className="popover-title">
                  {sessionActive ? `Jump to (${zoneShort})` : `Start at (${zoneShort})`}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setOpenPopover(null)}
                  aria-label="Close start date form"
                >
                  <X size={13} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
              <form className="rb-form" onSubmit={handleSubmitDateStart}>
                <input
                  type="text"
                  className="chart-input mono"
                  aria-label={`Replay start (${zoneShort})`}
                  placeholder="DD-MM-YYYY HH:MM"
                  value={dateInput}
                  onChange={(e) => {
                    setDateInput(e.target.value);
                    if (formErr) setFormErr(null);
                  }}
                />
                {formErr && (
                  <div className="val-down popover-err" role="alert">
                    {formErr}
                  </div>
                )}
                <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
                  <button type="submit" className="btn btn-compact btn-primary">
                    {sessionActive ? 'Jump Replay' : 'Start Replay'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>

        <span
          className={`replay-mode-pill ${statusPill.cls}`}
          data-testid="replay-status-pill"
          title={
            isPausedByDataChange
              ? 'Stored data changed — replay paused safely. Review or resume when ready.'
              : undefined
          }
        >
          {statusPill.text}
        </span>
      </div>

      <div className="rb-sep" aria-hidden="true" />

      <div className="replay-cluster replay-transport-cluster">
        <button
          type="button"
          className="rb-btn rb-btn-icon"
          disabled={mutatingDisabled}
          onClick={onStepBack}
          aria-label="Step back 1"
          title={sessionReadOnly ? 'Ended session is read-only' : 'Step back (Left arrow)'}
        >
          <SkipBack size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`rb-btn rb-btn-play ${isPlaying ? 'active' : ''}`}
          disabled={!rs || sessionReadOnly}
          onClick={onPlayPause}
          aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
          title={
            sessionReadOnly
              ? 'Ended session is read-only'
              : isEnded
                ? 'Replay reached latest stored candle'
                : 'Play / Pause (Space)'
          }
        >
          {isPlaying ? (
            <Pause size={14} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Play size={14} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          className="rb-btn rb-btn-icon"
          disabled={mutatingDisabled || isEnded}
          onClick={onStepForward}
          aria-label="Step forward 1"
          title={sessionReadOnly ? 'Ended session is read-only' : 'Step forward (Right arrow)'}
        >
          <SkipForward size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="rb-btn rb-btn-icon"
          disabled={mutatingDisabled || isEnded}
          onClick={onNextDay}
          aria-label="Next day open"
          title={sessionReadOnly ? 'Ended session is read-only' : 'Jump to next trading day open'}
        >
          <FastForward size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="rb-sep" aria-hidden="true" />

      <div className="replay-cluster replay-timing-cluster">
        <select
          className="rb-select"
          aria-label="Replay speed"
          disabled={!rs || sessionReadOnly}
          value={speedSelectValue}
          onChange={(e) => {
            const val = Number(e.target.value);
            if (Number.isFinite(val)) {
              onChangeSpeed(val, rs?.speed_mode ?? 'bars_per_sec');
            }
          }}
          title="Replay playback speed (bars/sec, + / -)"
        >
          {REPLAY_SPEED_PRESETS.map((spd) => (
            <option key={spd} value={String(spd)}>
              {spd} bars/s
            </option>
          ))}
        </select>

        <div
          className="rb-unit-segmented"
          role="group"
          aria-label="Step unit"
          title={`Step unit (viewed timeframe ${viewedTimeframe})`}
        >
          <button
            type="button"
            className={`rb-unit-btn ${(rs?.step_unit ?? 'native') === 'native' ? 'active' : ''}`}
            disabled={!rs || sessionReadOnly}
            onClick={() => onChangeStepUnit('native')}
            aria-pressed={(rs?.step_unit ?? 'native') === 'native'}
            title="Step 1 stored native bar (1m)"
          >
            1 bar
          </button>
          <button
            type="button"
            className={`rb-unit-btn ${rs?.step_unit === 'timeframe' ? 'active' : ''}`}
            disabled={!rs || sessionReadOnly}
            onClick={() => onChangeStepUnit('timeframe')}
            aria-pressed={rs?.step_unit === 'timeframe'}
            title={`Step 1 displayed ${viewedTimeframe} candle`}
          >
            1 candle
          </button>
        </div>
      </div>

      <div className="rb-sep" aria-hidden="true" />

      <LiveReplayClockCluster
        replayStore={replayStore}
        fallbackReplayState={rs}
        displayTimezone={displayTimezone}
      />

      <div className="replay-cluster replay-util-cluster">
        <div className="popover-anchor">
          <button
            type="button"
            className={`rb-btn ${openPopover === 'jump' ? 'active' : ''}`}
            disabled={transportDisabled}
            aria-label="Jump replay cursor"
            aria-expanded={openPopover === 'jump'}
            onClick={() => {
              setFormErr(null);
              setOpenPopover((p) => {
                if (p === 'jump') return null;
                if (rs?.cursor_utc) {
                  setJumpInput(utcIsoToDisplayDateTimeInput(rs.cursor_utc, displayTimezone));
                }
                return 'jump';
              });
            }}
            title="Jump to date & time inside stored range"
          >
            <CalendarClock size={13} strokeWidth={1.75} aria-hidden="true" />
            <span className="rb-label-optional">Jump</span>
          </button>

          {openPopover === 'jump' && (
            <div
              className="rb-popover rb-popover-form rb-popover-right"
              role="dialog"
              aria-label="Jump replay to date and time"
            >
              <div className="popover-header">
                <span className="popover-title">Jump Replay ({zoneShort})</span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setOpenPopover(null)}
                  aria-label="Close jump popover"
                >
                  <X size={13} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
              <form className="rb-form" onSubmit={handleSubmitJump}>
                <input
                  type="text"
                  className="chart-input mono"
                  aria-label={`Jump to (${zoneShort})`}
                  placeholder="DD-MM-YYYY HH:MM"
                  value={jumpInput}
                  onChange={(e) => {
                    setJumpInput(e.target.value);
                    if (formErr) setFormErr(null);
                  }}
                />
                {formErr && (
                  <div className="val-down popover-err" role="alert">
                    {formErr}
                  </div>
                )}
                <div className="actions-row" style={{ justifyContent: 'space-between' }}>
                  <button
                    type="button"
                    className="btn btn-compact"
                    disabled={mutatingDisabled}
                    onClick={() => {
                      setOpenPopover(null);
                      onNextDay();
                    }}
                  >
                    Next Day
                  </button>
                  <button type="submit" className="btn btn-compact btn-primary">
                    Jump
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>

        <button
          type="button"
          className={`rb-btn ${replay.autoFollow ? 'active' : ''}`}
          disabled={!rs}
          aria-pressed={replay.autoFollow}
          aria-label="Follow replay cursor"
          onClick={onToggleAutoFollow}
          title={
            replay.autoFollow
              ? 'Auto-follow ON: click to keep chart position fixed'
              : 'Auto-follow OFF (manual pan preserved): click to follow new bars'
          }
        >
          <Crosshair size={13} strokeWidth={1.75} aria-hidden="true" />
          <span className="rb-label-optional">Follow</span>
        </button>

        <div className="replay-shortcuts-wrap">
          <button
            type="button"
            className={`rb-btn rb-btn-icon ${replay.shortcutsOpen ? 'active' : ''}`}
            onClick={onToggleShortcuts}
            aria-label="Replay keyboard shortcuts"
            aria-expanded={replay.shortcutsOpen}
            title="Replay keyboard shortcuts"
          >
            <HelpCircle size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <ReplayShortcutsPopover open={replay.shortcutsOpen} onClose={onToggleShortcuts} />
        </div>

        <button
          type="button"
          className="rb-btn rb-btn-icon rb-btn-exit"
          disabled={sessionActive}
          onClick={onExitReplay}
          aria-label="Exit replay"
          title={
            sessionActive
              ? 'Use Session -> Back to Dashboard to close a session'
              : 'Exit replay and return to live chart history (Esc)'
          }
        >
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});
