import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Play,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AccountMode,
  ChallengeConfigInput,
  CommissionConfigInput,
  CommissionMode,
  DailyLossBasis,
  DrawdownMode,
  Instrument,
  IntrabarPolicy,
  MarginCallConfigInput,
  MarginPriceBasis,
  RiskConfigInput,
  SessionCreateRequest,
  SessionOpenResponse,
  SessionRangeCheckResponse,
  SessionTemplateRecord,
  SessionValidationWarningSchema,
  SlippageConfigInput,
  SpreadConfigInput,
  SpreadUnit,
  StopOutConfigInput,
  StopOutOrder,
  SwapConfigInput,
  SwapUnit,
  SymbolLibrarySummary,
  Timeframe,
} from '@kandeladesk/shared-types';
import { KandelaApiClient, KandelaApiError } from '../../api/client';
import {
  parseDisplayDateTimeToUtcIso,
  utcIsoToDisplayDateTimeInput,
} from '../../replay/replayDateUtils';
import { formatUtcInTimeZone } from '../../utils/timezone';
import { SYNTHETIC_SAMPLE_NOTICE, isSyntheticSymbolLabel } from '../../utils/syntheticSample';
import {
  DEFAULT_WIZARD_SETTINGS,
  loadWizardLastUsedPrefs,
  saveWizardLastUsedPrefs,
  type WizardTemplateSettings,
} from '../../utils/wizardPrefs';

interface NewSessionWizardProps {
  apiClient: KandelaApiClient;
  displayTimezone: string;
  existingStrategies: string[];
  onClose: () => void;
  onSessionOpened: (
    openResponse: SessionOpenResponse,
    createWarnings: SessionValidationWarningSchema[],
  ) => void;
  onGoToData: () => void;
  onNotify: (variant: 'info' | 'warning' | 'error', title: string, detail?: string) => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5;
type RangePreset = '1m' | '3m' | '1y' | 'full' | 'custom';

const STEP_LABELS: ReadonlyArray<{ step: WizardStep; title: string }> = [
  { step: 1, title: 'Strategy & Symbol' },
  { step: 2, title: 'Date Range & Start' },
  { step: 3, title: 'Account & Mode' },
  { step: 4, title: 'Realism & Risk' },
  { step: 5, title: 'Review & Start' },
];

const TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '30m', '1H', '4H', '1D'];
const CURRENCY_PRESETS = ['USD', 'EUR', 'GBP', 'INR', 'JPY'] as const;
const LEVERAGE_PRESETS = [30, 100, 200, 500] as const;

function ddMmYyyyToday(tz: string): string {
  const formatted = formatUtcInTimeZone(new Date(), tz, {
    includeSeconds: false,
    includeZone: false,
  });
  const datePart = formatted.split(' ')[0] ?? '';
  const parts = datePart.split('-');
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return '01-01-2026';
}

function ddMmYyyyTimeToIsoDate(ddMmYyyyHm: string): string {
  const dateOnly = ddMmYyyyHm.trim().split(/\s+/)[0] ?? '';
  const m = dateOnly.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) return '';
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function mergeIsoDateWithExistingTime(isoDate: string, existingDdMmYyyyHm: string): string {
  const m = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return existingDdMmYyyyHm;
  const timePart = existingDdMmYyyyHm.trim().split(/\s+/)[1] ?? '00:00';
  return `${m[3]}-${m[2]}-${m[1]} ${timePart}`;
}

function computePresetBounds(
  preset: Exclude<RangePreset, 'custom'>,
  dataStartIso: string,
  dataEndIso: string,
): { startIso: string; endIso: string } {
  const minMs = Date.parse(dataStartIso);
  const maxMs = Date.parse(dataEndIso);
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || minMs >= maxMs) {
    return { startIso: dataStartIso, endIso: dataEndIso };
  }
  if (preset === 'full') {
    return { startIso: dataStartIso, endIso: dataEndIso };
  }
  const days = preset === '1m' ? 30 : preset === '3m' ? 90 : 365;
  const candidateStartMs = Math.max(minMs, maxMs - days * 86_400_000);
  if (candidateStartMs >= maxMs) {
    return { startIso: dataStartIso, endIso: dataEndIso };
  }
  return {
    startIso: new Date(candidateStartMs).toISOString(),
    endIso: dataEndIso,
  };
}

function fieldToStep(field: string): WizardStep {
  if (
    field === 'strategy_name' ||
    field === 'name' ||
    field === 'symbol' ||
    field === 'timeframe'
  ) {
    return 1;
  }
  if (
    field === 'date_range_start_utc' ||
    field === 'date_range_end_utc' ||
    field === 'replay_start_utc'
  ) {
    return 2;
  }
  if (
    field === 'starting_balance' ||
    field === 'currency' ||
    field === 'leverage' ||
    field === 'mode' ||
    field === 'conversion_rates'
  ) {
    return 3;
  }
  return 4;
}

export function NewSessionWizard({
  apiClient,
  displayTimezone,
  existingStrategies,
  onClose,
  onSessionOpened,
  onGoToData,
  onNotify,
}: NewSessionWizardProps) {
  const initialPrefs = useMemo(() => loadWizardLastUsedPrefs(), []);

  const [step, setStep] = useState<WizardStep>(1);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [libraryItems, setLibraryItems] = useState<SymbolLibrarySummary[]>([]);
  const [instrumentsBySymbol, setInstrumentsBySymbol] = useState<Record<string, Instrument>>({});
  const [templates, setTemplates] = useState<SessionTemplateRecord[]>([]);

  // Step 1 state
  const [strategyName, setStrategyName] = useState(initialPrefs.strategy_name ?? '');
  const [sessionName, setSessionName] = useState('');
  const [nameManuallyEdited, setNameManuallyEdited] = useState(false);
  const [symbol, setSymbol] = useState('');
  const [timeframe, setTimeframe] = useState<Timeframe>(
    initialPrefs.timeframe ?? DEFAULT_WIZARD_SETTINGS.timeframe,
  );
  const [notes, setNotes] = useState('');
  const [tagsText, setTagsText] = useState('');

  // Step 2 state
  const [rangePreset, setRangePreset] = useState<RangePreset>('3m');
  const [rangeStartText, setRangeStartText] = useState('');
  const [rangeEndText, setRangeEndText] = useState('');
  const [customReplayStart, setCustomReplayStart] = useState(false);
  const [replayStartText, setReplayStartText] = useState('');
  const [rangeCheck, setRangeCheck] = useState<SessionRangeCheckResponse | null>(null);
  const [checkingRange, setCheckingRange] = useState(false);
  const [overviewBars, setOverviewBars] = useState<Array<{ time: number; close: number }>>([]);

  // Step 3 state
  const [startingBalance, setStartingBalance] = useState(
    initialPrefs.starting_balance ?? DEFAULT_WIZARD_SETTINGS.starting_balance,
  );
  const [currency, setCurrency] = useState(
    initialPrefs.currency ?? DEFAULT_WIZARD_SETTINGS.currency,
  );
  const [leverage, setLeverage] = useState<number>(
    initialPrefs.leverage ?? DEFAULT_WIZARD_SETTINGS.leverage,
  );
  const [mode, setMode] = useState<AccountMode>(
    initialPrefs.mode ?? DEFAULT_WIZARD_SETTINGS.mode,
  );
  const [conversionRateValue, setConversionRateValue] = useState<string>(() => {
    const rates = initialPrefs.conversion_rates ?? {};
    const firstKey = Object.keys(rates)[0];
    return firstKey ? String(rates[firstKey] ?? '') : '';
  });

  // Step 4 state (Advanced collapsed by default)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [intrabarPolicy, setIntrabarPolicy] = useState<IntrabarPolicy>(
    initialPrefs.intrabar_policy ?? DEFAULT_WIZARD_SETTINGS.intrabar_policy,
  );
  const [marginPriceBasis, setMarginPriceBasis] = useState<MarginPriceBasis>(
    initialPrefs.margin_price_basis ?? DEFAULT_WIZARD_SETTINGS.margin_price_basis,
  );

  // Spread
  const [spreadType, setSpreadType] = useState<'zero' | 'fixed' | 'data'>(
    initialPrefs.spread?.type === 'fixed'
      ? 'fixed'
      : initialPrefs.spread?.type === 'data'
        ? 'data'
        : 'zero',
  );
  const [spreadAmount, setSpreadAmount] = useState(
    String(initialPrefs.spread?.amount ?? initialPrefs.spread?.fallback_amount ?? '0'),
  );
  const [spreadUnit, setSpreadUnit] = useState<SpreadUnit>(
    (initialPrefs.spread?.unit as SpreadUnit | undefined) ?? 'pips',
  );

  // Commission
  const [commType, setCommType] = useState<'zero' | 'fixed_per_lot' | 'percent_of_notional'>(
    initialPrefs.commission?.type ?? 'zero',
  );
  const [commAmount, setCommAmount] = useState(
    String(initialPrefs.commission?.amount ?? initialPrefs.commission?.percent ?? '0'),
  );
  const [commMode, setCommMode] = useState<CommissionMode>(
    initialPrefs.commission?.mode ?? 'per_lot_per_side',
  );

  // Slippage
  const [slipType, setSlipType] = useState<'zero' | 'fixed' | 'range_proportional'>(
    initialPrefs.slippage?.type ?? 'zero',
  );
  const [slipAmount, setSlipAmount] = useState(
    String(initialPrefs.slippage?.amount ?? initialPrefs.slippage?.fraction ?? '0'),
  );
  const [slipUnit, setSlipUnit] = useState<SpreadUnit>(
    (initialPrefs.slippage?.unit as SpreadUnit | undefined) ?? 'pips',
  );

  // Swap
  const [swapEnabled, setSwapEnabled] = useState(Boolean(initialPrefs.swap?.enabled));
  const [swapLong, setSwapLong] = useState(
    String(initialPrefs.swap?.default_rate?.long_rate ?? '0'),
  );
  const [swapShort, setSwapShort] = useState(
    String(initialPrefs.swap?.default_rate?.short_rate ?? '0'),
  );
  const [swapUnit, setSwapUnit] = useState<SwapUnit>(
    initialPrefs.swap?.default_rate?.unit ?? 'money_per_lot',
  );

  // Margin call & stop-out
  const [mcEnabled, setMcEnabled] = useState(Boolean(initialPrefs.margin_call?.enabled));
  const [mcLevelPct, setMcLevelPct] = useState(
    String(Number(initialPrefs.margin_call?.level ?? '1.0') * 100),
  );
  const [soEnabled, setSoEnabled] = useState(Boolean(initialPrefs.stop_out?.enabled));
  const [soLevelPct, setSoLevelPct] = useState(
    String(Number(initialPrefs.stop_out?.level ?? '0.5') * 100),
  );
  const [soOrder, setSoOrder] = useState<StopOutOrder>(
    initialPrefs.stop_out?.order ?? 'largest_loss_first',
  );

  // Risk rules
  const [riskEnabled, setRiskEnabled] = useState(Boolean(initialPrefs.risk));
  const [riskMaxPositions, setRiskMaxPositions] = useState(
    initialPrefs.risk?.max_open_positions ? String(initialPrefs.risk.max_open_positions) : '',
  );
  const [riskMaxLotPerOrder, setRiskMaxLotPerOrder] = useState(
    initialPrefs.risk?.max_lot_per_order ? String(initialPrefs.risk.max_lot_per_order) : '',
  );
  const [riskMaxDailyLoss, setRiskMaxDailyLoss] = useState(
    initialPrefs.risk?.max_daily_loss ? String(initialPrefs.risk.max_daily_loss) : '',
  );
  const [riskDailyBasis, setRiskDailyBasis] = useState<DailyLossBasis>(
    initialPrefs.risk?.daily_loss_basis ?? 'equity',
  );
  const [riskMaxTotalDd, setRiskMaxTotalDd] = useState(
    initialPrefs.risk?.max_total_drawdown ? String(initialPrefs.risk.max_total_drawdown) : '',
  );
  const [riskDrawdownMode, setRiskDrawdownMode] = useState<DrawdownMode>(
    initialPrefs.risk?.drawdown_mode ?? 'static',
  );

  // Challenge & wipeout
  const [challengeEnabled, setChallengeEnabled] = useState(
    Boolean(initialPrefs.challenge?.enabled),
  );
  const [challengeTarget, setChallengeTarget] = useState(
    initialPrefs.challenge?.profit_target ? String(initialPrefs.challenge.profit_target) : '',
  );
  const [challengeMaxDaily, setChallengeMaxDaily] = useState(
    initialPrefs.challenge?.max_daily_loss ? String(initialPrefs.challenge.max_daily_loss) : '',
  );
  const [challengeMaxTotal, setChallengeMaxTotal] = useState(
    initialPrefs.challenge?.max_total_loss ? String(initialPrefs.challenge.max_total_loss) : '',
  );
  const [challengeMinDays, setChallengeMinDays] = useState(
    String(initialPrefs.challenge?.min_trading_days ?? 0),
  );
  const [wipeoutFloor, setWipeoutFloor] = useState(initialPrefs.wipeout_floor ?? '');

  // Template saving UI
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [saveTplName, setSaveTplName] = useState('');
  const [saveTplDefault, setSaveTplDefault] = useState(false);
  const [savingTpl, setSavingTpl] = useState(false);

  // Validation & submit state
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedLibrary = useMemo(
    () => libraryItems.find((item) => item.symbol === symbol) ?? null,
    [libraryItems, symbol],
  );

  const selectedInstrument = useMemo(() => {
    if (!symbol) return null;
    return instrumentsBySymbol[symbol] ?? selectedLibrary?.instrument ?? null;
  }, [instrumentsBySymbol, selectedLibrary, symbol]);

  const cleanCurrency = currency.trim().toUpperCase() || 'USD';
  const quoteCurrency = selectedInstrument?.quote_currency?.toUpperCase() ?? 'USD';
  const needsConversionRate = cleanCurrency !== quoteCurrency;
  const effectiveSessionName = nameManuallyEdited
    ? sessionName
    : `${strategyName.trim() || 'Strategy'} - ${symbol || 'Symbol'} - ${ddMmYyyyToday(displayTimezone)}`;

  const syncRangeFromLibraryItem = (item: SymbolLibrarySummary, preset: RangePreset) => {
    if (!item.start_utc || !item.end_utc) return;
    const effectivePreset = preset === 'custom' ? '3m' : preset;
    const bounds = computePresetBounds(effectivePreset, item.start_utc, item.end_utc);
    const startDisp = utcIsoToDisplayDateTimeInput(bounds.startIso, displayTimezone);
    const endDisp = utcIsoToDisplayDateTimeInput(bounds.endIso, displayTimezone);
    setRangeStartText(startDisp);
    setRangeEndText(endDisp);
    if (!customReplayStart) {
      setReplayStartText(startDisp);
    }
  };

  const applyTemplateSettings = useCallback((cfg: Partial<WizardTemplateSettings>) => {
    if (cfg.strategy_name !== undefined) setStrategyName(cfg.strategy_name);
    if (cfg.timeframe) setTimeframe(cfg.timeframe);
    if (cfg.starting_balance) setStartingBalance(String(cfg.starting_balance));
    if (cfg.currency) setCurrency(String(cfg.currency));
    if (cfg.leverage !== undefined) setLeverage(Number(cfg.leverage) || 100);
    if (cfg.mode) setMode(cfg.mode);
    if (cfg.intrabar_policy) setIntrabarPolicy(cfg.intrabar_policy);
    if (cfg.margin_price_basis) setMarginPriceBasis(cfg.margin_price_basis);
    if (cfg.conversion_rates) {
      const firstKey = Object.keys(cfg.conversion_rates)[0];
      if (firstKey) {
        setConversionRateValue(String(cfg.conversion_rates[firstKey] ?? ''));
      }
    }
    if (cfg.spread) {
      setSpreadType(
        cfg.spread.type === 'fixed' ? 'fixed' : cfg.spread.type === 'data' ? 'data' : 'zero',
      );
      setSpreadAmount(String(cfg.spread.amount ?? cfg.spread.fallback_amount ?? '0'));
      if (cfg.spread.unit) setSpreadUnit(cfg.spread.unit);
    }
    if (cfg.commission) {
      setCommType(cfg.commission.type ?? 'zero');
      setCommAmount(String(cfg.commission.amount ?? cfg.commission.percent ?? '0'));
      if (cfg.commission.mode) setCommMode(cfg.commission.mode);
    }
    if (cfg.slippage) {
      setSlipType(cfg.slippage.type ?? 'zero');
      setSlipAmount(String(cfg.slippage.amount ?? cfg.slippage.fraction ?? '0'));
      if (cfg.slippage.unit) setSlipUnit(cfg.slippage.unit);
    }
    if (cfg.swap?.enabled) {
      setSwapEnabled(true);
      setSwapLong(String(cfg.swap.default_rate?.long_rate ?? '0'));
      setSwapShort(String(cfg.swap.default_rate?.short_rate ?? '0'));
      if (cfg.swap.default_rate?.unit) setSwapUnit(cfg.swap.default_rate.unit);
    }
    if (cfg.margin_call?.enabled) {
      setMcEnabled(true);
      setMcLevelPct(String(Number(cfg.margin_call.level ?? '1.0') * 100));
    }
    if (cfg.stop_out?.enabled) {
      setSoEnabled(true);
      setSoLevelPct(String(Number(cfg.stop_out.level ?? '0.5') * 100));
      if (cfg.stop_out.order) setSoOrder(cfg.stop_out.order);
    }
    if (cfg.risk) {
      setRiskEnabled(true);
      setRiskMaxPositions(
        cfg.risk.max_open_positions ? String(cfg.risk.max_open_positions) : '',
      );
      setRiskMaxLotPerOrder(cfg.risk.max_lot_per_order ? String(cfg.risk.max_lot_per_order) : '');
      setRiskMaxDailyLoss(cfg.risk.max_daily_loss ? String(cfg.risk.max_daily_loss) : '');
      setRiskMaxTotalDd(
        cfg.risk.max_total_drawdown ? String(cfg.risk.max_total_drawdown) : '',
      );
    }
    if (cfg.challenge?.enabled) {
      setChallengeEnabled(true);
      setChallengeTarget(cfg.challenge.profit_target ? String(cfg.challenge.profit_target) : '');
      setChallengeMaxDaily(
        cfg.challenge.max_daily_loss ? String(cfg.challenge.max_daily_loss) : '',
      );
      setChallengeMaxTotal(
        cfg.challenge.max_total_loss ? String(cfg.challenge.max_total_loss) : '',
      );
      setChallengeMinDays(String(cfg.challenge.min_trading_days ?? 0));
    }
    if (cfg.wipeout_floor) {
      setWipeoutFloor(String(cfg.wipeout_floor));
    }
  }, []);

  // Load library symbols, instruments & saved templates
  const initialTzRef = useState(() => displayTimezone)[0];
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [libRes, instRes, tplRes] = await Promise.all([
          apiClient.listLibrary(),
          apiClient.listInstruments(),
          apiClient.listSessionTemplates(),
        ]);
        if (cancelled) return;
        const availableSymbols = (libRes.symbols ?? []).filter((s) => s.total_rows > 0);
        setLibraryItems(availableSymbols);
        const bySym: Record<string, Instrument> = {};
        for (const item of instRes.instruments) {
          bySym[item.instrument.symbol] = item.instrument;
        }
        setInstrumentsBySymbol(bySym);
        const tplList = tplRes.templates ?? [];
        setTemplates(tplList);

        const defaultTpl = tplList.find((t) => t.is_default);
        if (defaultTpl?.config) {
          applyTemplateSettings(defaultTpl.config as Partial<WizardTemplateSettings>);
        }
        const firstSymbol = availableSymbols[0];
        if (firstSymbol && firstSymbol.start_utc && firstSymbol.end_utc) {
          setSymbol(firstSymbol.symbol);
          const bounds = computePresetBounds('3m', firstSymbol.start_utc, firstSymbol.end_utc);
          const startDisp = utcIsoToDisplayDateTimeInput(bounds.startIso, initialTzRef);
          const endDisp = utcIsoToDisplayDateTimeInput(bounds.endIso, initialTzRef);
          setRangeStartText(startDisp);
          setRangeEndText(endDisp);
          setReplayStartText(startDisp);
        } else if (firstSymbol) {
          setSymbol(firstSymbol.symbol);
        }
      } catch (err) {
        if (!cancelled) {
          onNotify(
            'error',
            'Failed to load market library',
            err instanceof Error ? err.message : String(err),
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingMeta(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiClient, applyTemplateSettings, initialTzRef, onNotify]);

  // Esc key closes wizard modal
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, submitting]);

  // Fetch daily overview chart bars for Step 2 sparkline highlight
  useEffect(() => {
    if (!symbol) {
      return;
    }
    let cancelled = false;
    void apiClient
      .getChartCandles({ symbol, timeframe: '1D', limit: 400 })
      .then((res) => {
        if (cancelled) return;
        const times = res.time ?? [];
        const closes = res.close ?? [];
        const pts: Array<{ time: number; close: number }> = [];
        for (let i = 0; i < times.length; i += 1) {
          const t = times[i];
          const c = closes[i];
          if (typeof t === 'number' && typeof c === 'number' && Number.isFinite(c)) {
            pts.push({ time: t, close: c });
          }
        }
        setOverviewBars(pts);
      })
      .catch(() => {
        if (!cancelled) setOverviewBars([]);
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient, symbol]);

  const buildWizardSettingsSnapshot = useCallback((): WizardTemplateSettings => {
    const spreadCfg: SpreadConfigInput | null =
      spreadType === 'zero'
        ? null
        : spreadType === 'fixed'
          ? {
              type: 'fixed',
              amount: spreadAmount || '0',
              unit: spreadUnit,
              default_amount: '0',
              default_unit: spreadUnit,
              fallback_amount: '0',
              fallback_unit: spreadUnit,
            }
          : {
              type: 'data',
              unit: spreadUnit,
              default_amount: '0',
              default_unit: spreadUnit,
              fallback_amount: spreadAmount || '0',
              fallback_unit: spreadUnit,
            };

    const commCfg: CommissionConfigInput | null =
      commType === 'zero'
        ? null
        : commType === 'fixed_per_lot'
          ? {
              type: 'fixed_per_lot',
              amount: commAmount || '0',
              mode: commMode,
              round_turn_timing: 'half_open_half_close',
              per_side: true,
            }
          : {
              type: 'percent_of_notional',
              mode: 'percent_of_notional',
              round_turn_timing: 'half_open_half_close',
              percent: commAmount || '0',
              per_side: true,
            };

    const slipCfg: SlippageConfigInput | null =
      slipType === 'zero'
        ? null
        : slipType === 'fixed'
          ? { type: 'fixed', amount: slipAmount || '0', unit: slipUnit, max_unit: slipUnit }
          : {
              type: 'range_proportional',
              unit: slipUnit,
              fraction: slipAmount || '0',
              max_unit: slipUnit,
            };

    const swapCfg: SwapConfigInput | null = swapEnabled
      ? {
          enabled: true,
          default_rate: {
            long_rate: swapLong || '0',
            short_rate: swapShort || '0',
            unit: swapUnit,
          },
          triple_swap_weekday: 2,
        }
      : null;

    const mcCfg: MarginCallConfigInput | null = mcEnabled
      ? {
          enabled: true,
          level: String((Number(mcLevelPct) || 100) / 100),
        }
      : null;

    const soCfg: StopOutConfigInput | null = soEnabled
      ? {
          enabled: true,
          level: String((Number(soLevelPct) || 50) / 100),
          order: soOrder,
          cancel_pending_orders: true,
        }
      : null;

    const riskCfg: RiskConfigInput | null = riskEnabled
      ? {
          max_open_positions: riskMaxPositions ? Number(riskMaxPositions) : null,
          max_lot_per_order: riskMaxLotPerOrder.trim() || null,
          max_daily_loss: riskMaxDailyLoss.trim() || null,
          daily_loss_basis: riskDailyBasis,
          max_total_drawdown: riskMaxTotalDd.trim() || null,
          total_drawdown_is_percent: false,
          drawdown_mode: riskDrawdownMode,
          breach_response: 'close_all_and_lock',
        }
      : null;

    const challengeCfg: ChallengeConfigInput | null = challengeEnabled
      ? {
          enabled: true,
          profit_target: challengeTarget.trim() || null,
          profit_target_is_percent: false,
          max_daily_loss: challengeMaxDaily.trim() || null,
          daily_loss_basis: 'equity',
          max_total_loss: challengeMaxTotal.trim() || null,
          total_loss_is_percent: false,
          min_trading_days: Math.max(0, Number(challengeMinDays) || 0),
          breach_position_action: 'close_all',
        }
      : null;

    const conversionRates: Record<string, string> = {};
    if (needsConversionRate && conversionRateValue.trim()) {
      conversionRates[`${quoteCurrency}/${cleanCurrency}`] = conversionRateValue.trim();
    }

    return {
      strategy_name: strategyName.trim(),
      timeframe,
      starting_balance: startingBalance.trim(),
      currency: cleanCurrency,
      leverage: Math.max(1, Math.min(5000, Math.round(Number(leverage) || 100))),
      mode,
      intrabar_policy: intrabarPolicy,
      margin_price_basis: marginPriceBasis,
      conversion_rates: conversionRates,
      spread: spreadCfg,
      commission: commCfg,
      slippage: slipCfg,
      swap: swapCfg,
      margin_call: mcCfg,
      stop_out: soCfg,
      risk: riskCfg,
      challenge: challengeCfg,
      wipeout_floor: wipeoutFloor.trim() || null,
    };
  }, [
    challengeEnabled,
    challengeMaxDaily,
    challengeMaxTotal,
    challengeMinDays,
    challengeTarget,
    cleanCurrency,
    commAmount,
    commMode,
    commType,
    conversionRateValue,
    intrabarPolicy,
    leverage,
    marginPriceBasis,
    mcEnabled,
    mcLevelPct,
    mode,
    needsConversionRate,
    quoteCurrency,
    riskDailyBasis,
    riskDrawdownMode,
    riskEnabled,
    riskMaxDailyLoss,
    riskMaxLotPerOrder,
    riskMaxPositions,
    riskMaxTotalDd,
    slipAmount,
    slipType,
    slipUnit,
    soEnabled,
    soLevelPct,
    soOrder,
    spreadAmount,
    spreadType,
    spreadUnit,
    startingBalance,
    strategyName,
    swapEnabled,
    swapLong,
    swapShort,
    swapUnit,
    timeframe,
    wipeoutFloor,
  ]);

  const handlePresetClick = (preset: Exclude<RangePreset, 'custom'>) => {
    setRangePreset(preset);
    if (!selectedLibrary?.start_utc || !selectedLibrary?.end_utc) return;
    const bounds = computePresetBounds(preset, selectedLibrary.start_utc, selectedLibrary.end_utc);
    const startDisp = utcIsoToDisplayDateTimeInput(bounds.startIso, displayTimezone);
    const endDisp = utcIsoToDisplayDateTimeInput(bounds.endIso, displayTimezone);
    setRangeStartText(startDisp);
    setRangeEndText(endDisp);
    if (!customReplayStart) {
      setReplayStartText(startDisp);
    }
  };

  // Run backend range & quote inspection whenever Step 2 or Step 5 bounds change
  const runRangeCheck = useCallback(async () => {
    if (!symbol) return;
    const sParsed = parseDisplayDateTimeToUtcIso(rangeStartText, displayTimezone);
    const eParsed = parseDisplayDateTimeToUtcIso(rangeEndText, displayTimezone);
    if (!sParsed.ok || !eParsed.ok) return;
    const rParsed = customReplayStart
      ? parseDisplayDateTimeToUtcIso(replayStartText, displayTimezone)
      : sParsed;
    const rates: Record<string, string> = {};
    if (needsConversionRate && Number(conversionRateValue) > 0) {
      rates[`${quoteCurrency}/${cleanCurrency}`] = conversionRateValue.trim();
    }
    setCheckingRange(true);
    try {
      const res = await apiClient.checkSessionRange({
        symbol,
        date_range_start_utc: sParsed.isoUtc,
        date_range_end_utc: eParsed.isoUtc,
        replay_start_utc: rParsed.ok ? rParsed.isoUtc : sParsed.isoUtc,
        currency: cleanCurrency,
        leverage: Math.max(1, Math.min(5000, Math.round(Number(leverage) || 100))),
        conversion_rates: rates,
      });
      setRangeCheck(res);
    } catch {
      // Inline validation catches invalid combinations before submit
    } finally {
      setCheckingRange(false);
    }
  }, [
    apiClient,
    cleanCurrency,
    conversionRateValue,
    customReplayStart,
    displayTimezone,
    leverage,
    needsConversionRate,
    quoteCurrency,
    rangeEndText,
    rangeStartText,
    replayStartText,
    symbol,
  ]);

  useEffect(() => {
    if (step !== 2 && step !== 5) return;
    const timer = window.setTimeout(() => {
      void runRangeCheck();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [runRangeCheck, step]);

  const validateStep = (targetStep: WizardStep): boolean => {
    const errs: Record<string, string> = {};
    if (targetStep === 1) {
      if (!strategyName.trim()) {
        errs.strategy_name = 'Strategy name is required.';
      }
      if (!effectiveSessionName.trim()) {
        errs.name = 'Session name is required.';
      }
      if (!symbol) {
        errs.symbol = 'Select an imported symbol with market data.';
      }
    } else if (targetStep === 2) {
      const sParsed = parseDisplayDateTimeToUtcIso(rangeStartText, displayTimezone);
      const eParsed = parseDisplayDateTimeToUtcIso(rangeEndText, displayTimezone);
      if (!sParsed.ok) {
        errs.date_range_start_utc = sParsed.error;
      }
      if (!eParsed.ok) {
        errs.date_range_end_utc = eParsed.error;
      }
      if (sParsed.ok && eParsed.ok) {
        if (Date.parse(sParsed.isoUtc) >= Date.parse(eParsed.isoUtc)) {
          errs.date_range_end_utc = 'Range end must be strictly after range start.';
        }
        if (customReplayStart) {
          const rParsed = parseDisplayDateTimeToUtcIso(replayStartText, displayTimezone);
          if (!rParsed.ok) {
            errs.replay_start_utc = rParsed.error;
          } else {
            const rMs = Date.parse(rParsed.isoUtc);
            if (rMs < Date.parse(sParsed.isoUtc) || rMs > Date.parse(eParsed.isoUtc)) {
              errs.replay_start_utc = 'Replay start must fall inside the selected date range.';
            }
          }
        }
      }
      if (rangeCheck && !rangeCheck.has_bars_in_range && Object.keys(errs).length === 0) {
        errs.date_range_start_utc = 'No market bars found inside the chosen date range.';
      }
    } else if (targetStep === 3) {
      const bal = Number(startingBalance);
      if (!startingBalance.trim() || !Number.isFinite(bal) || bal <= 0) {
        errs.starting_balance = 'Starting balance must be greater than zero.';
      }
      if (!/^[A-Za-z]{3,5}$/.test(cleanCurrency)) {
        errs.currency = 'Currency must be 3 to 5 letters (e.g. USD, EUR, INR).';
      }
      if (!Number.isInteger(Number(leverage)) || Number(leverage) < 1 || Number(leverage) > 5000) {
        errs.leverage = 'Leverage must be an integer between 1 and 5000.';
      }
      if (needsConversionRate) {
        const rate = Number(conversionRateValue);
        if (!conversionRateValue.trim() || !Number.isFinite(rate) || rate <= 0) {
          errs.conversion_rates = `Fixed rate 1 ${quoteCurrency} = ? ${cleanCurrency} is required (> 0).`;
        }
      }
    }
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleNext = () => {
    setSubmitError(null);
    if (!validateStep(step)) return;
    setStep((prev) => (prev < 5 ? ((prev + 1) as WizardStep) : prev));
  };

  const handleBack = () => {
    setSubmitError(null);
    setFieldErrors({});
    setStep((prev) => (prev > 1 ? ((prev - 1) as WizardStep) : prev));
  };

  const handleSaveTemplate = async () => {
    const trimmed = saveTplName.trim();
    if (!trimmed) {
      onNotify('warning', 'Template name required', 'Enter a template name before saving.');
      return;
    }
    setSavingTpl(true);
    try {
      const settingsSnapshot = buildWizardSettingsSnapshot();
      const created = await apiClient.createSessionTemplate({
        name: trimmed,
        config: settingsSnapshot as unknown as Record<string, unknown>,
        is_default: saveTplDefault,
      });
      setTemplates((prev) => [
        ...prev.map((t) => (saveTplDefault ? { ...t, is_default: false } : t)),
        created,
      ]);
      setSaveTplName('');
      setSaveTplOpen(false);
      onNotify('info', 'Template saved', `"${created.name}" is ready for future sessions.`);
    } catch (err) {
      onNotify(
        'error',
        'Could not save template',
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setSavingTpl(false);
    }
  };

  const handleCreateAndStart = async () => {
    if (!validateStep(1)) {
      setStep(1);
      return;
    }
    if (!validateStep(2)) {
      setStep(2);
      return;
    }
    if (!validateStep(3)) {
      setStep(3);
      return;
    }

    const sParsed = parseDisplayDateTimeToUtcIso(rangeStartText, displayTimezone);
    const eParsed = parseDisplayDateTimeToUtcIso(rangeEndText, displayTimezone);
    if (!sParsed.ok || !eParsed.ok) {
      setStep(2);
      return;
    }
    const rParsed = customReplayStart
      ? parseDisplayDateTimeToUtcIso(replayStartText, displayTimezone)
      : sParsed;
    if (!rParsed.ok) {
      setStep(2);
      return;
    }

    const settings = buildWizardSettingsSnapshot();
    const tags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    const payload: SessionCreateRequest = {
      name: effectiveSessionName.trim(),
      strategy_name: strategyName.trim(),
      notes: notes.trim(),
      tags,
      symbol,
      date_range_start_utc: sParsed.isoUtc,
      date_range_end_utc: eParsed.isoUtc,
      replay_start_utc: rParsed.isoUtc,
      timeframe: settings.timeframe,
      starting_balance: settings.starting_balance,
      currency: settings.currency,
      leverage: settings.leverage,
      mode: settings.mode,
      intrabar_policy: settings.intrabar_policy,
      margin_price_basis: settings.margin_price_basis,
      conversion_rates: settings.conversion_rates,
      spread: settings.spread,
      commission: settings.commission,
      slippage: settings.slippage,
      swap: settings.swap,
      margin_call: settings.margin_call,
      stop_out: settings.stop_out,
      risk: settings.risk,
      challenge: settings.challenge,
      wipeout_floor: settings.wipeout_floor,
    };

    setSubmitting(true);
    setSubmitError(null);
    setFieldErrors({});
    try {
      const created = await apiClient.createSession(payload);
      saveWizardLastUsedPrefs(settings);
      const opened = await apiClient.openSession(created.session.id);
      onSessionOpened(opened, created.warnings ?? []);
    } catch (err) {
      if (err instanceof KandelaApiError && err.details) {
        const rawFields = (
          err.details as { field_errors?: Record<string, { message?: string }> }
        ).field_errors;
        if (rawFields && typeof rawFields === 'object') {
          const mapped: Record<string, string> = {};
          let firstStep: WizardStep | null = null;
          for (const [k, v] of Object.entries(rawFields)) {
            if (v?.message) {
              mapped[k] = v.message;
              const s = fieldToStep(k);
              if (firstStep === null || s < firstStep) firstStep = s;
            }
          }
          if (Object.keys(mapped).length > 0) {
            setFieldErrors(mapped);
            if (firstStep !== null) setStep(firstStep);
          }
        }
      }
      setSubmitError(err instanceof Error ? err.message : 'Failed to create or open session.');
    } finally {
      setSubmitting(false);
    }
  };

  // Summary count of non-default Step 4 features for badge visibility
  const activeAdvancedCount = useMemo(() => {
    let n = 0;
    if (spreadType !== 'zero') n += 1;
    if (commType !== 'zero') n += 1;
    if (slipType !== 'zero') n += 1;
    if (swapEnabled) n += 1;
    if (mcEnabled || soEnabled) n += 1;
    if (riskEnabled) n += 1;
    if (challengeEnabled) n += 1;
    if (wipeoutFloor.trim()) n += 1;
    if (intrabarPolicy !== 'pessimistic' || marginPriceBasis !== 'open_price') n += 1;
    return n;
  }, [
    challengeEnabled,
    commType,
    intrabarPolicy,
    marginPriceBasis,
    mcEnabled,
    riskEnabled,
    slipType,
    soEnabled,
    spreadType,
    swapEnabled,
    wipeoutFloor,
  ]);

  // SVG Overview sparkline geometry
  const overviewChartSvg = useMemo(() => {
    const first = overviewBars[0];
    const last = overviewBars[overviewBars.length - 1];
    if (!first || !last || overviewBars.length < 2) return null;
    const width = 460;
    const height = 72;
    const pad = 4;
    let minC = first.close;
    let maxC = first.close;
    for (const b of overviewBars) {
      if (b.close < minC) minC = b.close;
      if (b.close > maxC) maxC = b.close;
    }
    const span = maxC - minC || 1;
    const t0 = first.time;
    const tSpan = Math.max(1, last.time - t0);
    const polyPoints = overviewBars
      .map((b) => {
        const x = pad + ((b.time - t0) / tSpan) * (width - pad * 2);
        const y = height - pad - ((b.close - minC) / span) * (height - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

    const sParsed = parseDisplayDateTimeToUtcIso(rangeStartText, displayTimezone);
    const eParsed = parseDisplayDateTimeToUtcIso(rangeEndText, displayTimezone);
    const rParsed = customReplayStart
      ? parseDisplayDateTimeToUtcIso(replayStartText, displayTimezone)
      : sParsed;
    const toX = (iso: string) => {
      const sec = Date.parse(iso) / 1000;
      const ratio = Math.max(0, Math.min(1, (sec - t0) / tSpan));
      return pad + ratio * (width - pad * 2);
    };
    const selStartX = sParsed.ok ? toX(sParsed.isoUtc) : pad;
    const selEndX = eParsed.ok ? toX(eParsed.isoUtc) : width - pad;
    const repX = rParsed.ok ? toX(rParsed.isoUtc) : selStartX;

    return { width, height, polyPoints, selStartX, selEndX, repX };
  }, [
    customReplayStart,
    displayTimezone,
    overviewBars,
    rangeEndText,
    rangeStartText,
    replayStartText,
  ]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="New Backtest Session Wizard"
    >
      <div className="modal-card modal-card-lg wizard-modal">
        <div className="modal-header">
          <div className="modal-title-row">
            <Sparkles size={17} aria-hidden="true" />
            <h2>New Backtest Session</h2>
          </div>
          <div className="wizard-header-actions">
            {templates.length > 0 && (
              <select
                className="select-input select-input-sm"
                aria-label="Load session template"
                defaultValue=""
                onChange={(e) => {
                  const chosen = templates.find((t) => t.id === e.target.value);
                  if (chosen?.config) {
                    applyTemplateSettings(chosen.config as Partial<WizardTemplateSettings>);
                    onNotify('info', 'Template applied', `Loaded "${chosen.name}".`);
                  }
                }}
              >
                <option value="" disabled>
                  Load template...
                </option>
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                    {tpl.is_default ? ' (Default)' : ''}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSaveTplOpen((prev) => !prev)}
            >
              <BookmarkPlus size={14} aria-hidden="true" />
              <span>Save Template</span>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="Close wizard"
              disabled={submitting}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {saveTplOpen && (
          <div className="wizard-template-bar">
            <input
              type="text"
              className="text-input text-input-sm"
              value={saveTplName}
              onChange={(e) => setSaveTplName(e.target.value)}
              placeholder="Template name (e.g. Prop 100k XAUUSD)..."
              aria-label="Template name"
            />
            <label className="checkbox-row checkbox-row-compact">
              <input
                type="checkbox"
                checked={saveTplDefault}
                onChange={(e) => setSaveTplDefault(e.target.checked)}
              />
              <span>Set default</span>
            </label>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={savingTpl}
              onClick={() => void handleSaveTemplate()}
            >
              {savingTpl ? 'Saving...' : 'Save'}
            </button>
          </div>
        )}

        <nav className="wizard-steps-nav" aria-label="Wizard Steps">
          {STEP_LABELS.map((item) => {
            const active = step === item.step;
            const completed = item.step < step;
            return (
              <button
                key={item.step}
                type="button"
                className={`wizard-step-tab ${active ? 'is-active' : ''} ${completed ? 'is-done' : ''}`}
                disabled={item.step > step}
                onClick={() => {
                  if (item.step < step) setStep(item.step);
                }}
              >
                <span className="wizard-step-num">{item.step}</span>
                <span className="wizard-step-title">{item.title}</span>
              </button>
            );
          })}
        </nav>

        <div className="modal-body wizard-body">
          {loadingMeta ? (
            <div className="wizard-loading">Loading library symbols &amp; instruments...</div>
          ) : libraryItems.length === 0 ? (
            <div className="empty-state-box">
              <FolderOpen size={28} aria-hidden="true" />
              <h3>No Historical Data Imported Yet</h3>
              <p className="muted-copy">
                Import market bars cleanly in the Data Manager before starting a backtest session.
              </p>
              <button type="button" className="btn btn-primary" onClick={onGoToData}>
                Go to Data Manager
              </button>
            </div>
          ) : (
            <>
              {step === 1 && (
                <div className="form-stack">
                  <div className="form-grid-2">
                    <label className="field-label">
                      <span>Strategy name *</span>
                      <input
                        type="text"
                        list="kandela-strategies-list"
                        className={`text-input ${fieldErrors.strategy_name ? 'input-error' : ''}`}
                        value={strategyName}
                        onChange={(e) => setStrategyName(e.target.value)}
                        placeholder="e.g. London Breakout"
                        autoFocus
                      />
                      <datalist id="kandela-strategies-list">
                        {existingStrategies.map((st) => (
                          <option key={st} value={st} />
                        ))}
                      </datalist>
                      {fieldErrors.strategy_name && (
                        <span className="field-err-msg">{fieldErrors.strategy_name}</span>
                      )}
                    </label>

                    <label className="field-label">
                      <span>Session name *</span>
                      <input
                        type="text"
                        className={`text-input ${fieldErrors.name ? 'input-error' : ''}`}
                        value={effectiveSessionName}
                        onChange={(e) => {
                          setNameManuallyEdited(true);
                          setSessionName(e.target.value);
                        }}
                        placeholder="Strategy - Symbol - DD-MM-YYYY"
                      />
                      {fieldErrors.name && (
                        <span className="field-err-msg">{fieldErrors.name}</span>
                      )}
                    </label>
                  </div>

                  <div className="form-grid-2">
                    <label className="field-label">
                      <span>Symbol *</span>
                      <select
                        className={`select-input ${fieldErrors.symbol ? 'input-error' : ''}`}
                        value={symbol}
                        onChange={(e) => {
                          const nextSym = e.target.value;
                          setSymbol(nextSym);
                          const match = libraryItems.find((it) => it.symbol === nextSym);
                          if (match) {
                            syncRangeFromLibraryItem(match, rangePreset);
                          }
                        }}
                      >
                        {libraryItems.map((item) => (
                          <option key={item.symbol} value={item.symbol}>
                            {item.symbol}
                            {item.instrument?.display_name ? ` — ${item.instrument.display_name}` : ''}
                            {` (${Math.round(item.overall_quality_score)}% quality)`}
                          </option>
                        ))}
                      </select>
                      {fieldErrors.symbol && (
                        <span className="field-err-msg">{fieldErrors.symbol}</span>
                      )}
                    </label>

                    <label className="field-label">
                      <span>Starting timeframe</span>
                      <select
                        className="select-input"
                        value={timeframe}
                        onChange={(e) => setTimeframe(e.target.value as Timeframe)}
                      >
                        {TIMEFRAMES.map((tf) => (
                          <option key={tf} value={tf}>
                            {tf}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {selectedLibrary && (
                    <div className="wizard-info-strip">
                      {isSyntheticSymbolLabel(selectedLibrary.symbol, {
                        isSynthetic: selectedLibrary.is_synthetic,
                        displayName: selectedLibrary.instrument?.display_name,
                      }) && (
                        <span className="badge badge-warn" data-testid="wizard-synthetic-notice">
                          {selectedLibrary.synthetic_notice ?? SYNTHETIC_SAMPLE_NOTICE}
                        </span>
                      )}
                      <span>
                        <strong>Available data:</strong>{' '}
                        {formatUtcInTimeZone(selectedLibrary.start_utc, displayTimezone, {
                          includeSeconds: false,
                        })}{' '}
                        →{' '}
                        {formatUtcInTimeZone(selectedLibrary.end_utc, displayTimezone, {
                          includeSeconds: false,
                        })}
                      </span>
                      <span>
                        <strong>Resolutions:</strong> {selectedLibrary.resolutions.join(', ')}
                      </span>
                      <span>
                        <strong>Spread column:</strong>{' '}
                        {selectedLibrary.has_spread ? 'Available' : 'Not stored'}
                      </span>
                    </div>
                  )}

                  <div className="form-grid-2">
                    <label className="field-label">
                      <span>Tags (comma-separated, optional)</span>
                      <input
                        type="text"
                        className="text-input"
                        value={tagsText}
                        onChange={(e) => setTagsText(e.target.value)}
                        placeholder="e.g. london, trend, m15"
                      />
                    </label>
                    <label className="field-label">
                      <span>Notes (optional)</span>
                      <input
                        type="text"
                        className="text-input"
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Hypothesis or session focus"
                      />
                    </label>
                  </div>
                </div>
              )}

              {step === 2 && (
                <div className="form-stack">
                  <div className="preset-row" role="group" aria-label="Date range presets">
                    {(
                      [
                        ['1m', 'Last month'],
                        ['3m', 'Last 3 months'],
                        ['1y', 'Last year'],
                        ['full', 'Full history'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        className={`chip-btn ${rangePreset === key ? 'is-active' : ''}`}
                        onClick={() => handlePresetClick(key)}
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`chip-btn ${rangePreset === 'custom' ? 'is-active' : ''}`}
                      onClick={() => setRangePreset('custom')}
                    >
                      Custom
                    </button>
                  </div>

                  <div className="form-grid-2">
                    <label className="field-label">
                      <span>Range start ({displayTimezone})</span>
                      <div className="date-sync-row">
                        <input
                          type="date"
                          className="text-input date-picker-compact"
                          aria-label="Range start calendar"
                          value={ddMmYyyyTimeToIsoDate(rangeStartText)}
                          onChange={(e) => {
                            setRangePreset('custom');
                            const merged = mergeIsoDateWithExistingTime(
                              e.target.value,
                              rangeStartText,
                            );
                            setRangeStartText(merged);
                            if (!customReplayStart) setReplayStartText(merged);
                          }}
                        />
                        <input
                          type="text"
                          className={`text-input ${fieldErrors.date_range_start_utc ? 'input-error' : ''}`}
                          aria-label="Range start"
                          value={rangeStartText}
                          onChange={(e) => {
                            setRangePreset('custom');
                            setRangeStartText(e.target.value);
                            if (!customReplayStart) setReplayStartText(e.target.value);
                          }}
                          placeholder="DD-MM-YYYY HH:MM"
                        />
                      </div>
                      {fieldErrors.date_range_start_utc && (
                        <span className="field-err-msg">{fieldErrors.date_range_start_utc}</span>
                      )}
                    </label>

                    <label className="field-label">
                      <span>Range end ({displayTimezone})</span>
                      <div className="date-sync-row">
                        <input
                          type="date"
                          className="text-input date-picker-compact"
                          aria-label="Range end calendar"
                          value={ddMmYyyyTimeToIsoDate(rangeEndText)}
                          onChange={(e) => {
                            setRangePreset('custom');
                            setRangeEndText(
                              mergeIsoDateWithExistingTime(e.target.value, rangeEndText),
                            );
                          }}
                        />
                        <input
                          type="text"
                          className={`text-input ${fieldErrors.date_range_end_utc ? 'input-error' : ''}`}
                          aria-label="Range end"
                          value={rangeEndText}
                          onChange={(e) => {
                            setRangePreset('custom');
                            setRangeEndText(e.target.value);
                          }}
                          placeholder="DD-MM-YYYY HH:MM"
                        />
                      </div>
                      {fieldErrors.date_range_end_utc && (
                        <span className="field-err-msg">{fieldErrors.date_range_end_utc}</span>
                      )}
                    </label>
                  </div>

                  <div className="form-stack-tight">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={customReplayStart}
                        onChange={(e) => {
                          setCustomReplayStart(e.target.checked);
                          if (!e.target.checked) setReplayStartText(rangeStartText);
                        }}
                      />
                      <span>
                        Custom replay start inside range (leave unchecked to start at range start)
                      </span>
                    </label>

                    {customReplayStart && (
                      <label className="field-label">
                        <span>Replay start point ({displayTimezone})</span>
                        <div className="date-sync-row">
                          <input
                            type="date"
                            className="text-input date-picker-compact"
                            aria-label="Replay start calendar"
                            value={ddMmYyyyTimeToIsoDate(replayStartText)}
                            onChange={(e) =>
                              setReplayStartText(
                                mergeIsoDateWithExistingTime(e.target.value, replayStartText),
                              )
                            }
                          />
                          <input
                            type="text"
                            className={`text-input ${fieldErrors.replay_start_utc ? 'input-error' : ''}`}
                            aria-label="Replay start"
                            value={replayStartText}
                            onChange={(e) => setReplayStartText(e.target.value)}
                            placeholder="DD-MM-YYYY HH:MM"
                          />
                        </div>
                        {fieldErrors.replay_start_utc && (
                          <span className="field-err-msg">{fieldErrors.replay_start_utc}</span>
                        )}
                      </label>
                    )}
                  </div>

                  {overviewChartSvg && (
                    <div className="wizard-overview-chart">
                      <div className="wizard-overview-label">
                        <span>{symbol} 1D Overview</span>
                        <span>Shaded = Session window</span>
                      </div>
                      <svg
                        viewBox={`0 0 ${overviewChartSvg.width} ${overviewChartSvg.height}`}
                        className="wizard-overview-svg"
                        preserveAspectRatio="none"
                      >
                        <rect
                          x={Math.min(overviewChartSvg.selStartX, overviewChartSvg.selEndX)}
                          y={0}
                          width={Math.max(
                            4,
                            Math.abs(overviewChartSvg.selEndX - overviewChartSvg.selStartX),
                          )}
                          height={overviewChartSvg.height}
                          className="wizard-overview-selection"
                        />
                        <polyline
                          fill="none"
                          stroke="var(--accent)"
                          strokeWidth="1.5"
                          points={overviewChartSvg.polyPoints}
                        />
                        <line
                          x1={overviewChartSvg.repX}
                          x2={overviewChartSvg.repX}
                          y1={0}
                          y2={overviewChartSvg.height}
                          stroke="var(--ok)"
                          strokeWidth="1.5"
                          strokeDasharray="3 2"
                        />
                      </svg>
                    </div>
                  )}

                  <div className="wizard-coverage-panel">
                    {checkingRange ? (
                      <span className="muted-copy">Inspecting bar coverage...</span>
                    ) : rangeCheck ? (
                      rangeCheck.has_bars_in_range ? (
                        <div className="form-stack-tight">
                          <div className="coverage-ok-row">
                            <CheckCircle2 size={14} aria-hidden="true" />
                            <span>
                              Market bars verified inside window (
                              {formatUtcInTimeZone(rangeCheck.first_bar_utc, displayTimezone, {
                                includeSeconds: false,
                              })}{' '}
                              →{' '}
                              {formatUtcInTimeZone(rangeCheck.last_bar_utc, displayTimezone, {
                                includeSeconds: false,
                              })}
                              )
                            </span>
                          </div>
                          {(rangeCheck.warnings ?? []).map((w) => (
                            <div key={w.code} className="banner banner-warn">
                              <AlertTriangle size={14} aria-hidden="true" />
                              <span>{w.message}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="banner banner-error">
                          No stored bars exist inside this date range for {symbol}.
                        </div>
                      )
                    ) : null}
                  </div>
                </div>
              )}

              {step === 3 && (
                <div className="form-stack">
                  <div className="form-grid-2">
                    <label className="field-label">
                      <span>Starting balance *</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        className={`text-input ${fieldErrors.starting_balance ? 'input-error' : ''}`}
                        value={startingBalance}
                        onChange={(e) => setStartingBalance(e.target.value)}
                      />
                      {fieldErrors.starting_balance && (
                        <span className="field-err-msg">{fieldErrors.starting_balance}</span>
                      )}
                    </label>

                    <div className="field-label">
                      <span>Account currency *</span>
                      <div className="inline-preset-wrap">
                        <input
                          type="text"
                          maxLength={5}
                          className={`text-input text-input-short ${fieldErrors.currency ? 'input-error' : ''}`}
                          value={currency}
                          onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                          aria-label="Account currency"
                        />
                        {CURRENCY_PRESETS.map((cur) => (
                          <button
                            key={cur}
                            type="button"
                            className={`chip-btn chip-btn-sm ${cleanCurrency === cur ? 'is-active' : ''}`}
                            onClick={() => setCurrency(cur)}
                          >
                            {cur}
                          </button>
                        ))}
                      </div>
                      {fieldErrors.currency && (
                        <span className="field-err-msg">{fieldErrors.currency}</span>
                      )}
                    </div>
                  </div>

                  <div className="form-grid-2">
                    <div className="field-label">
                      <span>Leverage (1 to 5000) *</span>
                      <div className="inline-preset-wrap">
                        <input
                          type="number"
                          min={1}
                          max={5000}
                          className={`text-input text-input-short ${fieldErrors.leverage ? 'input-error' : ''}`}
                          value={leverage}
                          onChange={(e) => setLeverage(Number(e.target.value))}
                          aria-label="Leverage"
                        />
                        {LEVERAGE_PRESETS.map((lev) => (
                          <button
                            key={lev}
                            type="button"
                            className={`chip-btn chip-btn-sm ${leverage === lev ? 'is-active' : ''}`}
                            onClick={() => setLeverage(lev)}
                          >
                            1:{lev}
                          </button>
                        ))}
                      </div>
                      {fieldErrors.leverage && (
                        <span className="field-err-msg">{fieldErrors.leverage}</span>
                      )}
                    </div>

                    <div className="field-label">
                      <span>Position accounting mode</span>
                      <div className="mode-toggle-row" role="group" aria-label="Account mode">
                        <button
                          type="button"
                          className={`chip-btn ${mode === 'hedging' ? 'is-active' : ''}`}
                          onClick={() => setMode('hedging')}
                        >
                          Hedging (multiple positions)
                        </button>
                        <button
                          type="button"
                          className={`chip-btn ${mode === 'netting' ? 'is-active' : ''}`}
                          onClick={() => setMode('netting')}
                        >
                          Netting (single net position)
                        </button>
                      </div>
                    </div>
                  </div>

                  {needsConversionRate && (
                    <div className="conversion-callout">
                      <label className="field-label">
                        <span>
                          Fixed conversion rate: 1 {quoteCurrency} = ? {cleanCurrency} *
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          className={`text-input ${fieldErrors.conversion_rates ? 'input-error' : ''}`}
                          value={conversionRateValue}
                          onChange={(e) => setConversionRateValue(e.target.value)}
                          placeholder={cleanCurrency === 'INR' ? 'e.g. 84.50' : 'e.g. 1.10'}
                        />
                        <span className="muted-hint">
                          {symbol} is quoted in {quoteCurrency}, while your account currency is{' '}
                          {cleanCurrency}. All P&amp;L and margin convert deterministically using
                          this fixed rate.
                        </span>
                        {fieldErrors.conversion_rates && (
                          <span className="field-err-msg">{fieldErrors.conversion_rates}</span>
                        )}
                      </label>
                    </div>
                  )}
                </div>
              )}

              {step === 4 && (
                <div className="form-stack">
                  <button
                    type="button"
                    className="advanced-accordion-btn"
                    aria-expanded={advancedOpen}
                    onClick={() => setAdvancedOpen((prev) => !prev)}
                  >
                    <div className="advanced-accordion-left">
                      <ShieldAlert size={15} aria-hidden="true" />
                      <span>Advanced Realism, Safety, Risk &amp; Challenge Settings</span>
                      <span className="badge badge-neutral">
                        {activeAdvancedCount === 0
                          ? 'Default: All OFF / 0'
                          : `${activeAdvancedCount} customized`}
                      </span>
                    </div>
                    <ChevronDown
                      size={16}
                      className={advancedOpen ? 'rotate-180' : ''}
                      aria-hidden="true"
                    />
                  </button>

                  {!advancedOpen && (
                    <p className="muted-copy">
                      TradingView-style defaults: zero spread, commission, slippage and swap; margin
                      call &amp; stop-out off; optimistic/open-price broker margin. Expand above to
                      customize execution realism or prop challenge limits.
                    </p>
                  )}

                  {advancedOpen && (
                    <div className="advanced-grid">
                      <section className="advanced-box">
                        <h3>Costs (Spread, Commission, Slippage, Swap)</h3>
                        <div className="form-grid-2">
                          <label className="field-label">
                            <span>Spread</span>
                            <select
                              className="select-input select-input-sm"
                              value={spreadType}
                              onChange={(e) =>
                                setSpreadType(e.target.value as 'zero' | 'fixed' | 'data')
                              }
                            >
                              <option value="zero">Zero (default)</option>
                              <option value="fixed">Fixed spread</option>
                              <option value="data">From bar data (with fallback)</option>
                            </select>
                          </label>
                          {spreadType !== 'zero' && (
                            <div className="inline-pair-inputs">
                              <input
                                type="text"
                                className="text-input text-input-sm"
                                value={spreadAmount}
                                onChange={(e) => setSpreadAmount(e.target.value)}
                                aria-label="Spread amount"
                              />
                              <select
                                className="select-input select-input-sm"
                                value={spreadUnit}
                                onChange={(e) => setSpreadUnit(e.target.value as SpreadUnit)}
                              >
                                <option value="pips">pips</option>
                                <option value="points">points</option>
                                <option value="price">price</option>
                              </select>
                            </div>
                          )}
                        </div>

                        <div className="form-grid-2">
                          <label className="field-label">
                            <span>Commission</span>
                            <select
                              className="select-input select-input-sm"
                              value={commType}
                              onChange={(e) =>
                                setCommType(
                                  e.target.value as
                                    | 'zero'
                                    | 'fixed_per_lot'
                                    | 'percent_of_notional',
                                )
                              }
                            >
                              <option value="zero">Zero (default)</option>
                              <option value="fixed_per_lot">Fixed per lot</option>
                              <option value="percent_of_notional">Percent of notional</option>
                            </select>
                          </label>
                          {commType !== 'zero' && (
                            <div className="inline-pair-inputs">
                              <input
                                type="text"
                                className="text-input text-input-sm"
                                value={commAmount}
                                onChange={(e) => setCommAmount(e.target.value)}
                                aria-label="Commission amount"
                              />
                              {commType === 'fixed_per_lot' && (
                                <select
                                  className="select-input select-input-sm"
                                  value={commMode}
                                  onChange={(e) =>
                                    setCommMode(e.target.value as CommissionMode)
                                  }
                                >
                                  <option value="per_lot_per_side">per side</option>
                                  <option value="per_lot_round_turn">round-turn</option>
                                </select>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="form-grid-2">
                          <label className="field-label">
                            <span>Slippage</span>
                            <select
                              className="select-input select-input-sm"
                              value={slipType}
                              onChange={(e) =>
                                setSlipType(
                                  e.target.value as 'zero' | 'fixed' | 'range_proportional',
                                )
                              }
                            >
                              <option value="zero">Zero (default)</option>
                              <option value="fixed">Fixed adverse</option>
                              <option value="range_proportional">Bar-range fraction</option>
                            </select>
                          </label>
                          {slipType !== 'zero' && (
                            <div className="inline-pair-inputs">
                              <input
                                type="text"
                                className="text-input text-input-sm"
                                value={slipAmount}
                                onChange={(e) => setSlipAmount(e.target.value)}
                                aria-label="Slippage value"
                              />
                              {slipType === 'fixed' && (
                                <select
                                  className="select-input select-input-sm"
                                  value={slipUnit}
                                  onChange={(e) => setSlipUnit(e.target.value as SpreadUnit)}
                                >
                                  <option value="pips">pips</option>
                                  <option value="points">points</option>
                                  <option value="price">price</option>
                                </select>
                              )}
                            </div>
                          )}
                        </div>

                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={swapEnabled}
                            onChange={(e) => setSwapEnabled(e.target.checked)}
                          />
                          <span>Enable overnight swap rollover</span>
                        </label>
                        {swapEnabled && (
                          <div className="form-grid-3">
                            <input
                              type="text"
                              className="text-input text-input-sm"
                              value={swapLong}
                              onChange={(e) => setSwapLong(e.target.value)}
                              placeholder="Long rate"
                              aria-label="Swap long rate"
                            />
                            <input
                              type="text"
                              className="text-input text-input-sm"
                              value={swapShort}
                              onChange={(e) => setSwapShort(e.target.value)}
                              placeholder="Short rate"
                              aria-label="Swap short rate"
                            />
                            <select
                              className="select-input select-input-sm"
                              value={swapUnit}
                              onChange={(e) => setSwapUnit(e.target.value as SwapUnit)}
                            >
                              <option value="money_per_lot">$/lot</option>
                              <option value="pips">pips</option>
                              <option value="points">points</option>
                            </select>
                          </div>
                        )}
                      </section>

                      <section className="advanced-box">
                        <h3>Margin Safety &amp; Execution Policy</h3>
                        <div className="form-grid-2">
                          <label className="field-label">
                            <span>Intrabar trigger order</span>
                            <select
                              className="select-input select-input-sm"
                              value={intrabarPolicy}
                              onChange={(e) => setIntrabarPolicy(e.target.value as IntrabarPolicy)}
                            >
                              <option value="pessimistic">Pessimistic (SL before TP)</option>
                              <option value="optimistic">Optimistic (TP before SL)</option>
                              <option value="ohlc_path">OHLC path approximation</option>
                            </select>
                          </label>
                          <label className="field-label">
                            <span>Margin price basis</span>
                            <select
                              className="select-input select-input-sm"
                              value={marginPriceBasis}
                              onChange={(e) =>
                                setMarginPriceBasis(e.target.value as MarginPriceBasis)
                              }
                            >
                              <option value="open_price">Open price (broker default)</option>
                              <option value="current_price">Mark to market</option>
                            </select>
                          </label>
                        </div>

                        <div className="form-grid-2">
                          <label className="checkbox-row">
                            <input
                              type="checkbox"
                              checked={mcEnabled}
                              onChange={(e) => setMcEnabled(e.target.checked)}
                            />
                            <span>Margin call at (%)</span>
                          </label>
                          {mcEnabled && (
                            <input
                              type="number"
                              className="text-input text-input-sm"
                              value={mcLevelPct}
                              onChange={(e) => setMcLevelPct(e.target.value)}
                              aria-label="Margin call percent"
                            />
                          )}
                        </div>

                        <div className="form-grid-2">
                          <label className="checkbox-row">
                            <input
                              type="checkbox"
                              checked={soEnabled}
                              onChange={(e) => setSoEnabled(e.target.checked)}
                            />
                            <span>Stop-out liquidation at (%)</span>
                          </label>
                          {soEnabled && (
                            <div className="inline-pair-inputs">
                              <input
                                type="number"
                                className="text-input text-input-sm"
                                value={soLevelPct}
                                onChange={(e) => setSoLevelPct(e.target.value)}
                                aria-label="Stop out percent"
                              />
                              <select
                                className="select-input select-input-sm"
                                value={soOrder}
                                onChange={(e) => setSoOrder(e.target.value as StopOutOrder)}
                              >
                                <option value="largest_loss_first">Largest loss first</option>
                                <option value="oldest_first">Oldest first</option>
                                <option value="newest_first">Newest first</option>
                              </select>
                            </div>
                          )}
                        </div>

                        <label className="field-label">
                          <span>Optional wipeout equity floor ({cleanCurrency})</span>
                          <input
                            type="text"
                            className="text-input text-input-sm"
                            value={wipeoutFloor}
                            onChange={(e) => setWipeoutFloor(e.target.value)}
                            placeholder="Optional (default empty = 0)"
                          />
                        </label>
                      </section>

                      <section className="advanced-box">
                        <h3>Risk Caps &amp; Drawdown Guardrails</h3>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={riskEnabled}
                            onChange={(e) => setRiskEnabled(e.target.checked)}
                          />
                          <span>Enable risk rules</span>
                        </label>
                        {riskEnabled && (
                          <div className="form-grid-2">
                            <input
                              type="number"
                              className="text-input text-input-sm"
                              value={riskMaxPositions}
                              onChange={(e) => setRiskMaxPositions(e.target.value)}
                              placeholder="Max open positions"
                            />
                            <input
                              type="text"
                              className="text-input text-input-sm"
                              value={riskMaxLotPerOrder}
                              onChange={(e) => setRiskMaxLotPerOrder(e.target.value)}
                              placeholder="Max lot per order"
                            />
                            <input
                              type="text"
                              className="text-input text-input-sm"
                              value={riskMaxDailyLoss}
                              onChange={(e) => setRiskMaxDailyLoss(e.target.value)}
                              placeholder={`Max daily loss (${cleanCurrency})`}
                            />
                            <select
                              className="select-input select-input-sm"
                              value={riskDailyBasis}
                              onChange={(e) => setRiskDailyBasis(e.target.value as DailyLossBasis)}
                            >
                              <option value="equity">Daily loss: Equity</option>
                              <option value="balance">Daily loss: Balance</option>
                            </select>
                            <input
                              type="text"
                              className="text-input text-input-sm"
                              value={riskMaxTotalDd}
                              onChange={(e) => setRiskMaxTotalDd(e.target.value)}
                              placeholder={`Max total DD (${cleanCurrency})`}
                            />
                            <select
                              className="select-input select-input-sm"
                              value={riskDrawdownMode}
                              onChange={(e) =>
                                setRiskDrawdownMode(e.target.value as DrawdownMode)
                              }
                            >
                              <option value="static">Static DD</option>
                              <option value="trailing">Trailing DD</option>
                            </select>
                          </div>
                        )}
                      </section>

                      <section className="advanced-box">
                        <h3>Prop Challenge Evaluation</h3>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={challengeEnabled}
                            onChange={(e) => setChallengeEnabled(e.target.checked)}
                          />
                          <span>Enable challenge target &amp; limits</span>
                        </label>
                        {challengeEnabled && (
                          <div className="form-grid-2">
                            <input
                              type="text"
                              className="text-input text-input-sm"
                              value={challengeTarget}
                              onChange={(e) => setChallengeTarget(e.target.value)}
                              placeholder={`Profit target (${cleanCurrency})`}
                            />
                            <input
                              type="text"
                              className="text-input text-input-sm"
                              value={challengeMaxDaily}
                              onChange={(e) => setChallengeMaxDaily(e.target.value)}
                              placeholder={`Daily loss limit (${cleanCurrency})`}
                            />
                            <input
                              type="text"
                              className="text-input text-input-sm"
                              value={challengeMaxTotal}
                              onChange={(e) => setChallengeMaxTotal(e.target.value)}
                              placeholder={`Total loss limit (${cleanCurrency})`}
                            />
                            <input
                              type="number"
                              min={0}
                              className="text-input text-input-sm"
                              value={challengeMinDays}
                              onChange={(e) => setChallengeMinDays(e.target.value)}
                              placeholder="Min trading days"
                            />
                          </div>
                        )}
                      </section>
                    </div>
                  )}
                </div>
              )}

              {step === 5 && (
                <div className="form-stack">
                  <div className="review-grid">
                    <div className="review-box">
                      <div className="metric-label">Strategy &amp; Session</div>
                      <div className="review-val">{strategyName.trim()}</div>
                      <div className="muted-copy">{effectiveSessionName.trim()}</div>
                    </div>
                    <div className="review-box">
                      <div className="metric-label">Market &amp; Timeframe</div>
                      <div className="review-val">
                        {symbol} · {timeframe}
                      </div>
                      <div className="muted-copy">
                        {rangeStartText} → {rangeEndText} ({displayTimezone})
                      </div>
                    </div>
                    <div className="review-box">
                      <div className="metric-label">Account &amp; Leverage</div>
                      <div className="review-val">
                        {startingBalance} {cleanCurrency} · 1:{leverage}
                      </div>
                      <div className="muted-copy">
                        Mode: {mode}
                        {needsConversionRate && conversionRateValue
                          ? ` · 1 ${quoteCurrency} = ${conversionRateValue} ${cleanCurrency}`
                          : ''}
                      </div>
                    </div>
                    <div className="review-box">
                      <div className="metric-label">Execution &amp; Realism</div>
                      <div className="review-val">
                        {activeAdvancedCount === 0
                          ? 'Clean defaults (0 cost / no forced stops)'
                          : `${activeAdvancedCount} realism/risk option(s) enabled`}
                      </div>
                      <div className="muted-copy">
                        Intrabar: {intrabarPolicy} · Margin: {marginPriceBasis}
                      </div>
                    </div>
                  </div>

                  {rangeCheck?.quote_preview && (
                    <div className="quote-preview-banner">
                      <div>
                        <span className="metric-label">1.00 lot margin estimate</span>
                        <strong>
                          {rangeCheck.quote_preview.margin_1_lot}{' '}
                          {rangeCheck.quote_preview.currency}
                        </strong>
                      </div>
                      <div>
                        <span className="metric-label">1.00 lot pip value</span>
                        <strong>
                          {rangeCheck.quote_preview.pip_value_1_lot}{' '}
                          {rangeCheck.quote_preview.currency}
                        </strong>
                      </div>
                      <div>
                        <span className="metric-label">Reference price</span>
                        <strong>{rangeCheck.quote_preview.entry_price}</strong>
                      </div>
                    </div>
                  )}

                  {(rangeCheck?.warnings ?? []).map((w) => (
                    <div key={w.code} className="banner banner-warn">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>{w.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {submitError && <div className="banner banner-error">{submitError}</div>}
        </div>

        <div className="modal-footer wizard-footer">
          <button
            type="button"
            className="btn"
            onClick={step === 1 ? onClose : handleBack}
            disabled={submitting}
          >
            {step === 1 ? (
              <span>Cancel</span>
            ) : (
              <>
                <ChevronLeft size={14} aria-hidden="true" />
                <span>Back</span>
              </>
            )}
          </button>

          <div className="wizard-footer-right">
            {step < 5 ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={libraryItems.length === 0 || loadingMeta}
                onClick={handleNext}
              >
                <span>Next</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting || libraryItems.length === 0}
                onClick={() => void handleCreateAndStart()}
              >
                <Play size={14} aria-hidden="true" />
                <span>{submitting ? 'Starting...' : 'Create & Start Session'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
