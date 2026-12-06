import {
  Bell,
  Calendar,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  History,
  LayoutTemplate,
  LineChart,
  ListFilter,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pin,
  PinOff,
  RotateCcw,
  Settings2,
  Sun,
  Moon,
  X,
} from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import type {
  ChartTemplateColorsSchema,
  ChartTemplateLegendOptionsSchema,
  ChartTemplateSchema,
  DailyCandleAnchor,
  Instrument,
  Timeframe,
  TimeframeCoverageSummary,
  TradingSettingsSchema,
  UpdateDailyCandleAnchorRequest,
  UpdateTradingSettingsRequest,
} from '@trading-astra/shared-types';
import {
  ALL_TIMEFRAMES,
  DEFAULT_CHART_COLORS,
  DEFAULT_CHART_LEGEND,
  type ChartScaleMode,
} from '../../chart/types';
import { formatUtcInTimeZone, getTimeZoneDisplayLabel, COMMON_IANA_TIMEZONES } from '../../utils/timezone';
import { AnchorControl } from '../AnchorControl';
import { ChartTemplatesPopover } from './ChartTemplatesPopover';

type ActivePopover = 'tf' | 'date' | 'settings' | 'templates' | 'more' | null;

interface ChartToolbarProps {
  symbols: Instrument[];
  activeSymbol: string;
  activeTimeframe: Timeframe;
  pinnedTimeframes: readonly Timeframe[];
  coverageByTf: Map<Timeframe, TimeframeCoverageSummary>;
  visibleRangeSec: { from: number; to: number } | null;
  getTimeframeWindowStatus: (tf: Timeframe) => 'available' | 'partial' | 'unavailable';
  dailyCandleAnchor: DailyCandleAnchor;
  savingAnchor: boolean;
  displayTimezone: string;
  uiTheme: 'dark' | 'light';
  scaleMode: ChartScaleMode;
  autoScale: boolean;
  invertScale: boolean;
  hasFirstBar: boolean;
  symbolLocked?: boolean;
  replayActive: boolean;
  replayPanelOpen: boolean;
  replayAvailableTimeframes: readonly Timeframe[];
  replayNativeRes?: string;
  replayCursorUtc?: string;
  getReplayCursorUtc?: () => string | undefined;
  jumpDateInput: string;
  jumpTimeInput: string;
  calendarIsoValue: string;
  dateError: string | null;
  onSelectSymbol: (symbol: string) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onTogglePinTimeframe: (tf: Timeframe) => void;
  onToggleReplay: () => void;
  onChangeJumpDateText: (val: string) => void;
  onChangeJumpTimeText: (val: string) => void;
  onCalendarPick: (iso: string) => void;
  onSubmitJumpToDate: () => void;
  onJumpFirst: () => void;
  onJumpLast: () => void;
  onResetView: () => void;
  onChangeAnchor: (payload: UpdateDailyCandleAnchorRequest) => Promise<void>;
  onToggleAutoScale: () => void;
  onChangeScaleMode: (mode: ChartScaleMode) => void;
  onToggleInvert: () => void;
  onToggleTheme: () => void;
  onChangeDisplayTimezone: (tz: string) => void;
  onToggleUtc: () => void;
  indicatorCount?: number;
  indicatorsOpen?: boolean;
  onOpenIndicators?: () => void;
  alertCount?: number;
  alertUnreadCount?: number;
  alertsOpen?: boolean;
  onOpenAlerts?: () => void;
  tradingSettings?: TradingSettingsSchema;
  tradingActive?: boolean;
  onUpdateTradingSettings?: (patch: UpdateTradingSettingsRequest) => Promise<void>;
  chartTemplates?: ChartTemplateSchema[];
  activeTemplateId?: string | null;
  activeTemplateName?: string | null;
  chartTemplateBusy?: boolean;
  chartTemplateReadOnly?: boolean;
  chartColors?: ChartTemplateColorsSchema;
  chartLegend?: ChartTemplateLegendOptionsSchema;
  onSaveChartTemplate?: (name: string, isDefault: boolean) => Promise<void>;
  onApplyChartTemplate?: (templateId: string) => Promise<void>;
  onRenameChartTemplate?: (templateId: string, name: string) => Promise<void>;
  onSetDefaultChartTemplate?: (templateId: string) => Promise<void>;
  onDeleteChartTemplate?: (templateId: string) => Promise<void>;
  onUpdateChartColors?: (next: ChartTemplateColorsSchema) => void;
  onUpdateChartLegend?: (next: ChartTemplateLegendOptionsSchema) => void;
  watchlistOpen?: boolean;
  onToggleWatchlist?: () => void;
}

function formatCoverageTooltip(
  tf: Timeframe,
  summary: TimeframeCoverageSummary | undefined,
  windowStatus: 'available' | 'partial' | 'unavailable',
  displayTimezone: string,
): string {
  if (!summary) return `${tf} coverage unknown`;
  const dotPrefix =
    windowStatus === 'partial' || windowStatus === 'unavailable'
      ? 'Partial or unavailable in the visible range — '
      : '';
  if (summary.status === 'unavailable') {
    const gap = (summary.unavailable_ranges ?? [])[0];
    if (gap) return `${dotPrefix}${tf} unavailable across symbol: ${gap.reason}`;
    return `${dotPrefix}${tf} is unavailable because finer stored data does not exist.`;
  }
  const fromStr = summary.available_from_utc
    ? formatUtcInTimeZone(summary.available_from_utc, displayTimezone, { includeSeconds: false })
    : '—';
  const toStr = summary.available_to_utc
    ? formatUtcInTimeZone(summary.available_to_utc, displayTimezone, { includeSeconds: false })
    : '—';
  const sources = (summary.finest_native_resolutions ?? []).join(', ') || 'native';
  return `${dotPrefix}${tf} stored range: ${fromStr} to ${toStr} (sources: ${sources}).`;
}

export const ChartToolbar = memo(function ChartToolbar({
  symbols,
  activeSymbol,
  activeTimeframe,
  pinnedTimeframes,
  coverageByTf,
  getTimeframeWindowStatus,
  dailyCandleAnchor,
  savingAnchor,
  displayTimezone,
  uiTheme,
  scaleMode,
  autoScale,
  invertScale,
  hasFirstBar,
  symbolLocked = false,
  replayActive,
  replayPanelOpen,
  replayAvailableTimeframes,
  replayNativeRes,
  replayCursorUtc,
  getReplayCursorUtc,
  jumpDateInput,
  jumpTimeInput,
  calendarIsoValue,
  dateError,
  onSelectSymbol,
  onSelectTimeframe,
  onTogglePinTimeframe,
  onToggleReplay,
  onChangeJumpDateText,
  onChangeJumpTimeText,
  onCalendarPick,
  onSubmitJumpToDate,
  onJumpFirst,
  onJumpLast,
  onResetView,
  onChangeAnchor,
  onToggleAutoScale,
  onChangeScaleMode,
  onToggleInvert,
  onToggleTheme,
  onChangeDisplayTimezone,
  onToggleUtc,
  indicatorCount = 0,
  indicatorsOpen = false,
  onOpenIndicators,
  alertCount = 0,
  alertUnreadCount = 0,
  alertsOpen = false,
  onOpenAlerts,
  tradingSettings,
  tradingActive = false,
  onUpdateTradingSettings,
  chartTemplates = [],
  activeTemplateId = null,
  activeTemplateName = null,
  chartTemplateBusy = false,
  chartTemplateReadOnly = false,
  chartColors = DEFAULT_CHART_COLORS,
  chartLegend = DEFAULT_CHART_LEGEND,
  onSaveChartTemplate,
  onApplyChartTemplate,
  onRenameChartTemplate,
  onSetDefaultChartTemplate,
  onDeleteChartTemplate,
  onUpdateChartColors,
  onUpdateChartLegend,
  watchlistOpen = false,
  onToggleWatchlist,
}: ChartToolbarProps) {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [openPopover, setOpenPopover] = useState<ActivePopover>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(0);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,
  );

  useEffect(() => {
    const el = toolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const updateWidth = (w: number) => {
      if (w > 0) setMeasuredWidth(Math.floor(w));
    };
    updateWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) updateWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!openPopover) return undefined;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (toolbarRef.current && target && !toolbarRef.current.contains(target)) {
        setOpenPopover(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover(null);
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openPopover]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const effectiveWidth =
    measuredWidth > 0
      ? measuredWidth
      : typeof window !== 'undefined' && window.innerWidth > 0
        ? window.innerWidth
        : 1280;

  // Collapse secondary items cleanly into "More" overflow menu at narrower widths instead of wrapping
  const hideEdgeJumps = effectiveWidth < 1180;
  const hidePlaceholdersAndReset = effectiveWidth < 1010;
  const hideDateInline = effectiveWidth < 840;
  const isCompactToolbar = effectiveWidth < 1180;
  const hasOverflowItems = hideEdgeJumps || hidePlaceholdersAndReset || hideDateInline;

  const isUtc = displayTimezone === 'UTC' || displayTimezone === 'Etc/UTC';
  const zoneOptions = COMMON_IANA_TIMEZONES.includes(displayTimezone)
    ? COMMON_IANA_TIMEZONES
    : [displayTimezone, ...COMMON_IANA_TIMEZONES];

  const handleToggleFullscreen = () => {
    if (typeof document === 'undefined') return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (typeof document.documentElement.requestFullscreen === 'function') {
      void document.documentElement.requestFullscreen().catch(() => {});
    }
  };

  const renderTimeframeButton = (tf: Timeframe) => {
    const cov = coverageByTf.get(tf);
    const isGloballyUnavailable = cov?.status === 'unavailable';
    const isReplayFinerUnavailable =
      replayActive &&
      replayAvailableTimeframes.length > 0 &&
      !replayAvailableTimeframes.includes(tf);
    const isTfDisabled = isGloballyUnavailable || isReplayFinerUnavailable;
    const windowStatus = getTimeframeWindowStatus(tf);
    const showOrangeDot = windowStatus === 'partial' || windowStatus === 'unavailable';
    const isActive = activeTimeframe === tf;
    const tooltipText = isReplayFinerUnavailable
      ? `Unavailable in replay at cursor: finest native resolution is ${replayNativeRes ?? 'coarser'}.`
      : formatCoverageTooltip(tf, cov, windowStatus, displayTimezone);

    return (
      <button
        key={tf}
        type="button"
        disabled={isTfDisabled}
        className={`tf-btn ${isActive ? 'active' : ''} ${isTfDisabled ? 'unavailable' : ''}`}
        title={tooltipText}
        onClick={() => onSelectTimeframe(tf)}
      >
        <span>{tf}</span>
        {showOrangeDot && (
          <span
            className="tf-partial-dot"
            title="Partial or unavailable in the visible range"
            aria-hidden="true"
          />
        )}
      </button>
    );
  };

  const activeIsUnpinned = !pinnedTimeframes.includes(activeTimeframe);
  const visibleTfs = activeIsUnpinned
    ? [...pinnedTimeframes, activeTimeframe]
    : [...pinnedTimeframes];

  const renderTemplatesPopover = () =>
    onSaveChartTemplate ? (
      <ChartTemplatesPopover
        templates={chartTemplates}
        activeTemplateId={activeTemplateId}
        busy={chartTemplateBusy}
        readOnly={chartTemplateReadOnly}
        chartColors={chartColors}
        chartLegend={chartLegend}
        scaleMode={scaleMode}
        autoScale={autoScale}
        invertScale={invertScale}
        indicatorCount={indicatorCount}
        onSaveTemplate={onSaveChartTemplate}
        onApplyTemplate={onApplyChartTemplate ?? (async () => {})}
        onRenameTemplate={onRenameChartTemplate ?? (async () => {})}
        onSetDefaultTemplate={onSetDefaultChartTemplate ?? (async () => {})}
        onDeleteTemplate={onDeleteChartTemplate ?? (async () => {})}
        onUpdateColors={onUpdateChartColors ?? (() => {})}
        onUpdateLegend={onUpdateChartLegend ?? (() => {})}
        onClose={() => setOpenPopover(null)}
      />
    ) : null;

  return (
    <div
      ref={toolbarRef}
      className={`chart-toolbar ${isCompactToolbar ? 'chart-toolbar-compact' : ''}`}
      data-slot="top-toolbar"
      role="toolbar"
      aria-label="Chart controls"
    >
      <div className="toolbar-cluster toolbar-left">
        {onToggleWatchlist && (
          <button
            type="button"
            data-testid="chart-watchlist-toggle"
            className={`tb-btn ${watchlistOpen ? 'active' : ''}`}
            aria-label="Toggle Watchlist"
            aria-pressed={watchlistOpen}
            title={watchlistOpen ? 'Hide Watchlist panel' : 'Show Watchlist panel'}
            onClick={onToggleWatchlist}
          >
            <ListFilter size={14} strokeWidth={1.75} aria-hidden="true" />
            <span className="tb-label-compact-hide">Watchlist</span>
          </button>
        )}

        <select
          aria-label="Chart symbol"
          className="toolbar-select chart-symbol-select"
          value={activeSymbol}
          disabled={symbolLocked}
          title={symbolLocked ? 'Symbol is locked while a backtest session is open' : undefined}
          onChange={(e) => onSelectSymbol(e.target.value)}
        >
          {symbols.map((inst) => (
            <option key={inst.symbol} value={inst.symbol}>
              {inst.symbol} — {inst.display_name}
            </option>
          ))}
        </select>

        <div className="toolbar-sep" aria-hidden="true" />

        <div className="tf-group" role="group" aria-label="Timeframes">
          {visibleTfs.map(renderTimeframeButton)}

          <div className="popover-anchor">
            <button
              type="button"
              className={`tb-btn tb-btn-icon-only ${openPopover === 'tf' ? 'active' : ''}`}
              onClick={() => setOpenPopover((p) => (p === 'tf' ? null : 'tf'))}
              aria-label="More timeframes"
              aria-expanded={openPopover === 'tf'}
              title="More timeframes & pin preferences"
            >
              <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>

            {openPopover === 'tf' && (
              <div
                className="tb-popover tb-tf-popover"
                role="dialog"
                aria-label="All timeframes and pin toggles"
              >
                <div className="popover-header">
                  <span className="popover-title">Timeframes</span>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setOpenPopover(null)}
                    aria-label="Close timeframes menu"
                  >
                    <X size={13} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
                <div className="tf-menu-list">
                  {ALL_TIMEFRAMES.map((tf) => {
                    const isPinned = pinnedTimeframes.includes(tf);
                    const isActive = activeTimeframe === tf;
                    const cov = coverageByTf.get(tf);
                    const isDisabled =
                      cov?.status === 'unavailable' ||
                      (replayActive &&
                        replayAvailableTimeframes.length > 0 &&
                        !replayAvailableTimeframes.includes(tf));
                    return (
                      <div key={tf} className={`tf-menu-row ${isActive ? 'active' : ''}`}>
                        <button
                          type="button"
                          className="tf-menu-select"
                          disabled={isDisabled}
                          onClick={() => {
                            onSelectTimeframe(tf);
                            setOpenPopover(null);
                          }}
                        >
                          <span>{tf}</span>
                        </button>
                        <button
                          type="button"
                          className={`icon-btn tf-pin-btn ${isPinned ? 'pinned' : ''}`}
                          onClick={() => onTogglePinTimeframe(tf)}
                          aria-label={isPinned ? `Unpin ${tf}` : `Pin ${tf}`}
                          title={isPinned ? `Unpin ${tf} from toolbar` : `Pin ${tf} to toolbar`}
                        >
                          {isPinned ? (
                            <PinOff size={13} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Pin size={13} strokeWidth={1.75} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="toolbar-sep" aria-hidden="true" />

        <button
          type="button"
          className={`tb-btn ${replayPanelOpen ? 'active' : ''}`}
          onClick={onToggleReplay}
          aria-pressed={replayPanelOpen}
          title={replayActive ? 'Show or hide Replay controls bar' : 'Bar-by-bar Replay Mode'}
        >
          <History size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>Replay</span>
        </button>

        {!hidePlaceholdersAndReset && (
          <>
            <button
              type="button"
              className={`tb-btn ${indicatorsOpen ? 'active' : ''}`}
              onClick={onOpenIndicators}
              disabled={!onOpenIndicators}
              aria-label="Indicators"
              aria-pressed={indicatorsOpen}
              title="Indicators (Alt+I)"
            >
              <LineChart size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Indicators{indicatorCount > 0 ? ` (${indicatorCount})` : ''}</span>
            </button>
            <button
              type="button"
              className={`tb-btn ${alertsOpen ? 'active' : ''}`}
              onClick={onOpenAlerts}
              disabled={!onOpenAlerts}
              aria-label="Alerts"
              aria-pressed={alertsOpen}
              title="Alerts (Alt+Shift+A)"
            >
              <Bell size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>
                Alerts{alertCount > 0 ? ` (${alertCount})` : ''}
              </span>
              {alertUnreadCount > 0 && (
                <span className="alert-toolbar-unread-dot" aria-label={`${alertUnreadCount} unread alerts`} />
              )}
            </button>
            {onSaveChartTemplate && (
              <div className="popover-anchor">
                <button
                  type="button"
                  className={`tb-btn ${openPopover === 'templates' ? 'active' : ''}`}
                  onClick={() => setOpenPopover((p) => (p === 'templates' ? null : 'templates'))}
                  aria-label="Chart templates"
                  aria-expanded={openPopover === 'templates'}
                  title={
                    activeTemplateName
                      ? `Chart Templates (active: ${activeTemplateName})`
                      : 'Chart Templates (save & apply appearance)'
                  }
                >
                  <LayoutTemplate size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span className="tpl-tb-label">
                    {activeTemplateName ? `Template: ${activeTemplateName}` : 'Templates'}
                  </span>
                </button>
                {openPopover === 'templates' && renderTemplatesPopover()}
              </div>
            )}
          </>
        )}
      </div>

      <div className="toolbar-cluster toolbar-right">
        <div className="popover-anchor">
          {!hideDateInline && (
            <button
              type="button"
              className={`tb-btn ${openPopover === 'date' ? 'active' : ''}`}
              onClick={() => setOpenPopover((p) => (p === 'date' ? null : 'date'))}
              aria-label="Go to date"
              aria-expanded={openPopover === 'date'}
              title="Jump to date & time"
            >
              <Calendar size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Go to Date</span>
            </button>
          )}

          {openPopover === 'date' && (
              <div
                className="tb-popover tb-date-popover"
                role="dialog"
                aria-label="Go to date and time"
              >
                <div className="popover-header">
                  <span className="popover-title">Go to Date</span>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setOpenPopover(null)}
                    aria-label="Close Go to Date"
                  >
                    <X size={13} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
                {(() => {
                  const cursorUtcValue = getReplayCursorUtc ? getReplayCursorUtc() : replayCursorUtc;
                  if (!replayActive || !cursorUtcValue) return null;
                  return (
                    <div className="popover-info-note">
                      Replay active ({formatUtcInTimeZone(cursorUtcValue, displayTimezone, { includeSeconds: false })} cursor): dates up to cursor route via Replay seek; future dates cannot be previewed.
                    </div>
                  );
                })()}
                <form
                  className="date-popover-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    onSubmitJumpToDate();
                  }}
                >
                  <label className="field-label" htmlFor="chart-goto-date">
                    Date (DD-MM-YYYY)
                  </label>
                  <div className="date-popover-row">
                    <input
                      id="chart-goto-date"
                      type="text"
                      inputMode="numeric"
                      placeholder="DD-MM-YYYY"
                      aria-label="Go to date (DD-MM-YYYY)"
                      className="chart-input chart-date-text mono"
                      value={jumpDateInput}
                      onChange={(e) => onChangeJumpDateText(e.target.value)}
                    />
                    <input
                      type="date"
                      aria-label="Calendar date picker"
                      className="chart-date-picker-native"
                      value={calendarIsoValue}
                      onChange={(e) => onCalendarPick(e.target.value)}
                      title="Pick date from calendar"
                    />
                  </div>
                  <label className="field-label" htmlFor="chart-goto-time">
                    Time ({displayTimezone === 'UTC' ? 'UTC' : 'Display TZ'})
                  </label>
                  <input
                    id="chart-goto-time"
                    type="time"
                    aria-label="Go to time (HH:MM)"
                    className="chart-input mono"
                    value={jumpTimeInput}
                    onChange={(e) => onChangeJumpTimeText(e.target.value)}
                  />
                  {dateError && (
                    <div className="val-down popover-err" role="alert">
                      {dateError}
                    </div>
                  )}
                  <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
                    <button type="submit" className="btn btn-compact btn-primary">
                      Go
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>

        {!hideEdgeJumps && (
          <>
            <button
              type="button"
              className="tb-btn tb-btn-icon-only"
              onClick={onJumpFirst}
              disabled={!hasFirstBar}
              aria-label="First"
              title="Jump to earliest stored candle"
            >
              <ChevronsLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="tb-btn tb-btn-icon-only"
              onClick={onJumpLast}
              disabled={replayActive}
              aria-label="Latest"
              title={
                replayActive
                  ? 'Latest history is hidden while Replay is active'
                  : 'Jump to latest candle'
              }
            >
              <ChevronsRight size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </>
        )}

        {!hidePlaceholdersAndReset && (
          <button
            type="button"
            className="tb-btn tb-btn-icon-only"
            onClick={onResetView}
            aria-label="Reset View"
            title="Reset zoom and auto-fit price scale"
          >
            <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}

        {hasOverflowItems && (
          <div className="popover-anchor">
            <button
              type="button"
              className={`tb-btn tb-btn-icon-only ${openPopover === 'more' ? 'active' : ''}`}
              onClick={() => setOpenPopover((p) => (p === 'more' ? null : 'more'))}
              aria-label="More chart controls"
              aria-expanded={openPopover === 'more'}
              title="More toolbar controls"
            >
              <MoreHorizontal size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>

            {openPopover === 'more' && (
              <div
                className="tb-popover tb-more-popover"
                role="dialog"
                aria-label="More chart controls"
              >
                <div className="popover-header">
                  <span className="popover-title">More Tools</span>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setOpenPopover(null)}
                    aria-label="Close more controls"
                  >
                    <X size={13} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
                <div className="overflow-menu-list">
                  {hideDateInline && (
                    <button
                      type="button"
                      className="overflow-menu-item"
                      onClick={() => setOpenPopover('date')}
                    >
                      <Calendar size={14} strokeWidth={1.75} aria-hidden="true" />
                      <span>Go to Date...</span>
                    </button>
                  )}
                  {hideEdgeJumps && (
                    <>
                      <button
                        type="button"
                        className="overflow-menu-item"
                        disabled={!hasFirstBar}
                        onClick={() => {
                          onJumpFirst();
                          setOpenPopover(null);
                        }}
                      >
                        <ChevronsLeft size={14} strokeWidth={1.75} aria-hidden="true" />
                        <span>Jump to First Bar</span>
                      </button>
                      <button
                        type="button"
                        className="overflow-menu-item"
                        disabled={replayActive}
                        onClick={() => {
                          onJumpLast();
                          setOpenPopover(null);
                        }}
                      >
                        <ChevronsRight size={14} strokeWidth={1.75} aria-hidden="true" />
                        <span>Jump to Latest</span>
                      </button>
                    </>
                  )}
                  {hidePlaceholdersAndReset && (
                    <>
                      <button
                        type="button"
                        className="overflow-menu-item"
                        onClick={() => {
                          onResetView();
                          setOpenPopover(null);
                        }}
                      >
                        <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
                        <span>Reset View</span>
                      </button>
                      <button
                        type="button"
                        className="overflow-menu-item"
                        disabled={!onOpenIndicators}
                        onClick={() => {
                          onOpenIndicators?.();
                          setOpenPopover(null);
                        }}
                        title="Indicators (Alt+I)"
                      >
                        <LineChart size={14} strokeWidth={1.75} aria-hidden="true" />
                        <span>Indicators{indicatorCount > 0 ? ` (${indicatorCount})` : ''}</span>
                      </button>
                      <button
                        type="button"
                        className="overflow-menu-item"
                        disabled={!onOpenAlerts}
                        onClick={() => {
                          onOpenAlerts?.();
                          setOpenPopover(null);
                        }}
                        title="Alerts (Alt+Shift+A)"
                      >
                        <Bell size={14} strokeWidth={1.75} aria-hidden="true" />
                        <span>Alerts{alertCount > 0 ? ` (${alertCount})` : ''}</span>
                      </button>
                      {onSaveChartTemplate && (
                        <button
                          type="button"
                          className="overflow-menu-item"
                          onClick={() => setOpenPopover('templates')}
                        >
                          <LayoutTemplate size={14} strokeWidth={1.75} aria-hidden="true" />
                          <span>Chart Templates...</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
            {hidePlaceholdersAndReset &&
              openPopover === 'templates' &&
              renderTemplatesPopover()}
          </div>
        )}

        <div className="popover-anchor">
          <button
            type="button"
            className={`tb-btn tb-btn-icon-only ${openPopover === 'settings' ? 'active' : ''}`}
            onClick={() => setOpenPopover((p) => (p === 'settings' ? null : 'settings'))}
            aria-label="Chart settings"
            aria-expanded={openPopover === 'settings'}
            title="Chart settings: Anchor, Price Scale, Theme, Timezone, Fullscreen"
          >
            <Settings2 size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>

          {openPopover === 'settings' && (
            <div
              className="tb-popover tb-settings-popover"
              role="dialog"
              aria-label="Chart settings menu"
            >
              <div className="popover-header">
                <span className="popover-title">Chart Settings</span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setOpenPopover(null)}
                  aria-label="Close chart settings"
                >
                  <X size={13} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>

              <div className="settings-menu-section">
                <div className="field-label">Price Scale</div>
                <div className="scale-group" role="group" aria-label="Price scale modes">
                  <button
                    type="button"
                    aria-pressed={autoScale}
                    className={`btn btn-compact ${autoScale ? 'btn-active' : ''}`}
                    onClick={onToggleAutoScale}
                  >
                    Auto
                  </button>
                  <button
                    type="button"
                    aria-pressed={scaleMode === 'normal'}
                    className={`btn btn-compact ${scaleMode === 'normal' ? 'btn-active' : ''}`}
                    onClick={() => onChangeScaleMode('normal')}
                  >
                    Reg
                  </button>
                  <button
                    type="button"
                    aria-pressed={scaleMode === 'log'}
                    className={`btn btn-compact ${scaleMode === 'log' ? 'btn-active' : ''}`}
                    onClick={() => onChangeScaleMode('log')}
                  >
                    Log
                  </button>
                  <button
                    type="button"
                    aria-pressed={scaleMode === 'percent'}
                    className={`btn btn-compact ${scaleMode === 'percent' ? 'btn-active' : ''}`}
                    onClick={() => onChangeScaleMode('percent')}
                  >
                    Pct
                  </button>
                  <button
                    type="button"
                    aria-pressed={invertScale}
                    className={`btn btn-compact ${invertScale ? 'btn-active' : ''}`}
                    onClick={onToggleInvert}
                  >
                    Invert
                  </button>
                </div>
              </div>

              <div className="settings-menu-section">
                <div className="field-label">Daily Candle Anchor</div>
                <AnchorControl
                  value={dailyCandleAnchor}
                  saving={savingAnchor}
                  compact
                  onChange={onChangeAnchor}
                />
              </div>

              <div className="settings-menu-section">
                <div className="field-label">Display Timezone</div>
                <div className="settings-row-inline">
                  <button
                    type="button"
                    aria-pressed={isUtc}
                    className={`btn btn-compact ${isUtc ? 'btn-active' : ''}`}
                    onClick={onToggleUtc}
                  >
                    {isUtc ? 'UTC' : 'Toggle UTC'}
                  </button>
                  <select
                    aria-label="Chart display timezone"
                    className="toolbar-select"
                    value={displayTimezone}
                    onChange={(e) => onChangeDisplayTimezone(e.target.value)}
                  >
                    {zoneOptions.map((tz) => (
                      <option key={tz} value={tz}>
                        {getTimeZoneDisplayLabel(tz)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {tradingSettings && onUpdateTradingSettings && (
                <div className="settings-menu-section" data-testid="chart-trade-overlay-settings">
                  <div className="field-label">
                    Drawing &amp; Trade Overlays{!tradingActive ? ' (session)' : ''}
                  </div>
                  <div className="overlay-settings-stack">
                    <label className="overlay-check-row">
                      <input
                        type="checkbox"
                        checked={tradingSettings.chart_show_trade_lines ?? true}
                        onChange={(e) =>
                          void onUpdateTradingSettings({
                            chart_show_trade_lines: e.target.checked,
                          })
                        }
                      />
                      <span>Position &amp; order lines</span>
                    </label>
                    <div className="overlay-label-mode-row">
                      <span>Labels:</span>
                      <div className="scale-group" role="group" aria-label="Position label mode">
                        {(['money', 'pips', 'both'] as const).map((m) => {
                          const isSelectedMode =
                            (tradingSettings.chart_trade_label_mode ?? 'both') === m;
                          return (
                            <button
                              key={m}
                              type="button"
                              aria-pressed={isSelectedMode}
                              className={`btn btn-compact ${isSelectedMode ? 'btn-active' : ''}`}
                              onClick={() =>
                                void onUpdateTradingSettings({ chart_trade_label_mode: m })
                              }
                            >
                              {m === 'money' ? 'Money' : m === 'pips' ? 'Pips' : 'Both'}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <label className="overlay-check-row">
                      <input
                        type="checkbox"
                        checked={tradingSettings.chart_show_trade_markers ?? true}
                        onChange={(e) =>
                          void onUpdateTradingSettings({
                            chart_show_trade_markers: e.target.checked,
                          })
                        }
                      />
                      <span>Trade-hit markers &amp; P&amp;L lines</span>
                    </label>
                    <label className="overlay-check-row">
                      <input
                        type="checkbox"
                        checked={tradingSettings.chart_show_pending_markers ?? false}
                        onChange={(e) =>
                          void onUpdateTradingSettings({
                            chart_show_pending_markers: e.target.checked,
                          })
                        }
                      />
                      <span>Pending order markers</span>
                    </label>
                    <label className="overlay-check-row">
                      <input
                        type="checkbox"
                        checked={tradingSettings.chart_show_total_pnl_chip ?? false}
                        onChange={(e) =>
                          void onUpdateTradingSettings({
                            chart_show_total_pnl_chip: e.target.checked,
                          })
                        }
                      />
                      <span>Total floating P&amp;L chip</span>
                    </label>
                  </div>
                </div>
              )}

              {onSaveChartTemplate && (
                <div className="settings-menu-section">
                  <div className="field-label">Chart Templates</div>
                  <button
                    type="button"
                    className="btn btn-compact"
                    style={{ width: '100%', justifyContent: 'space-between' }}
                    onClick={() => setOpenPopover('templates')}
                  >
                    <span>
                      {activeTemplateName
                        ? `Manage Templates (${activeTemplateName})`
                        : 'Save / Apply Chart Templates...'}
                    </span>
                    <LayoutTemplate size={13} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              )}

              <div className="settings-menu-section settings-menu-footer">
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={onToggleTheme}
                  aria-label={uiTheme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme'}
                >
                  {uiTheme === 'dark' ? (
                    <Sun size={13} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <Moon size={13} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>{uiTheme === 'dark' ? 'Light Theme' : 'Dark Theme'}</span>
                </button>

                <button
                  type="button"
                  aria-pressed={isFullscreen}
                  className={`btn btn-compact ${isFullscreen ? 'btn-active' : ''}`}
                  onClick={handleToggleFullscreen}
                  aria-label="Toggle fullscreen"
                >
                  {isFullscreen ? (
                    <Minimize2 size={13} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <Maximize2 size={13} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
