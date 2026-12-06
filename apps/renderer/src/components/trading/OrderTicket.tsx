import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Link2,
  Minus,
  Plus,
  ShieldCheck,
} from 'lucide-react';
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  DistanceUnit,
  OrderSchema,
  OrderSide,
  OrderType,
  PlaceOrderRequest,
  RiskCalcResponse,
  TimeInForce,
  TradingPreviewResponse,
  TradingQuoteResponse,
  TradingSettingsSchema,
  TradingSlTpConvertResponse,
  TradingStateResponse,
} from '@kandeladesk/shared-types';
import { KandelaApiError, type KandelaApiClient } from '../../api/client';
import {
  formatReplayClockDisplay,
  parseDisplayDateTimeToUtcIso,
  utcIsoToDisplayDateTimeInput,
} from '../../replay/replayDateUtils';
import {
  filterLotPresets,
  formatLots,
  formatMarginLevelPercent,
  formatMoney,
  formatPrice,
  formatSpread,
  parseDecimal,
  resolveInitialDefaultLot,
  stepLotInput,
  stepPrice,
  validateLotInput,
} from '../../trading/decimalMath';
import type { TicketDraftOverlayState } from '../../chart/overlays/overlayTypes';
import type {
  SessionTicketPrefs,
  SlTpInputUnit,
  TpInputUnit,
  TradingNotice,
} from '../../trading/tradingStore';
import {
  OrderConfirmModal,
  type PendingOrderConfirmation,
} from './OrderConfirmModal';

export interface OrderTicketHandle {
  triggerSide: (side: OrderSide) => void;
  focusLot: () => void;
  setSyncedLot: (nextLot: string) => void;
  applyChartDraftPrice: (
    field: 'entry' | 'sl' | 'tp' | 'limit' | 'stop',
    priceStr: string,
  ) => void;
  prefillFromChart: (params: {
    side: OrderSide;
    orderType: OrderType;
    entryPriceStr?: string;
  }) => void;
}

interface OrderTicketProps {
  apiClient: KandelaApiClient | null;
  replayId: string | null;
  symbol: string;
  currency: string;
  disabled: boolean;
  quote: TradingQuoteResponse | null;
  cursorUtc: string | null;
  displayTimezone: string;
  pendingOrders: readonly OrderSchema[];
  tradingSettings: TradingSettingsSchema;
  initialTicketPrefs: SessionTicketPrefs;
  onUpdateTicketPrefs: (partial: Partial<SessionTicketPrefs>) => void;
  onUpdateTradingSettings: (oneClick: boolean) => Promise<void>;
  onMutationState: (
    state: TradingStateResponse,
    toast?: Omit<TradingNotice, 'id'>,
  ) => void;
  onActionError: (err: unknown, title?: string) => void;
  onDraftOverlayChange?: (draft: TicketDraftOverlayState) => void;
  onLotSyncedChange?: (nextLot: string) => void;
}

const SL_UNIT_OPTIONS: ReadonlyArray<{ value: SlTpInputUnit; label: string }> = [
  { value: 'price', label: 'Price' },
  { value: 'pips', label: 'Pips' },
  { value: 'ticks', label: 'Ticks' },
  { value: 'points', label: 'Points' },
  { value: 'money', label: 'Money' },
  { value: 'percent_balance', label: '% Bal' },
];

const TP_UNIT_OPTIONS: ReadonlyArray<{ value: TpInputUnit; label: string }> = [
  ...SL_UNIT_OPTIONS,
  { value: 'rr', label: 'R:R' },
];

const ADV_UNITS: ReadonlyArray<{ value: DistanceUnit; label: string }> = [
  { value: 'pips', label: 'pips' },
  { value: 'price', label: 'price' },
  { value: 'ticks', label: 'ticks' },
  { value: 'points', label: 'pts' },
];

export const OrderTicket = memo(
  forwardRef<OrderTicketHandle, OrderTicketProps>(function OrderTicket(
  {
    apiClient,
    replayId,
    symbol,
    currency,
    disabled,
    quote,
    cursorUtc,
    displayTimezone,
    pendingOrders,
    tradingSettings,
    initialTicketPrefs,
    onUpdateTicketPrefs,
    onUpdateTradingSettings,
    onMutationState,
    onActionError,
    onDraftOverlayChange,
    onLotSyncedChange,
  },
  ref,
) {
  const digits = quote?.digits ?? 2;
  const lotStep = quote?.lot_step ?? '0.01';
  const limits = useMemo(
    () =>
      quote
        ? { lot_min: quote.lot_min, lot_max: quote.lot_max, lot_step: quote.lot_step }
        : { lot_min: '0.01', lot_max: '100', lot_step: '0.01' },
    [quote],
  );

  const [orderType, setOrderType] = useState<OrderType>(
    initialTicketPrefs.order_type ?? 'market',
  );
  const [previewSide, setPreviewSide] = useState<OrderSide>('buy');
  const [timeInForce, setTimeInForce] = useState<TimeInForce>(
    initialTicketPrefs.time_in_force ?? 'gtc',
  );
  const [gtdInput, setGtdInput] = useState<string>(() => {
    if (!cursorUtc) return '';
    const nextDay = new Date(Date.parse(cursorUtc) + 86_400_000).toISOString();
    return utcIsoToDisplayDateTimeInput(nextDay, displayTimezone);
  });

  const [entryPriceInput, setEntryPriceInput] = useState('');
  const [stopPriceInput, setStopPriceInput] = useState('');
  const [limitPriceInput, setLimitPriceInput] = useState('');

  const [lotInput, setLotInput] = useState<string>(() => {
    if (initialTicketPrefs.last_lot) return initialTicketPrefs.last_lot;
    return resolveInitialDefaultLot(tradingSettings.default_lot, quote);
  });
  const lotSeededForSessionRef = useRef(false);

  const [riskMode, setRiskMode] = useState<boolean>(Boolean(initialTicketPrefs.risk_mode));
  const [riskBasis, setRiskBasis] = useState<'balance' | 'equity'>(
    initialTicketPrefs.risk_basis ?? 'balance',
  );
  const [riskUnit, setRiskUnit] = useState<'percent' | 'money'>(
    initialTicketPrefs.risk_unit ?? 'percent',
  );
  const [riskValue, setRiskValue] = useState<string>(initialTicketPrefs.risk_value ?? '1.0');
  const [riskSlDist, setRiskSlDist] = useState<string>('100');
  const [riskSlUnit, setRiskSlUnit] = useState<DistanceUnit>('pips');
  const [riskCalcResult, setRiskCalcResult] = useState<RiskCalcResponse | null>(null);
  const [riskCalcError, setRiskCalcError] = useState<string | null>(null);

  const [slEnabled, setSlEnabled] = useState<boolean>(Boolean(initialTicketPrefs.sl_enabled));
  const [slUnit, setSlUnit] = useState<SlTpInputUnit>(initialTicketPrefs.sl_unit ?? 'pips');
  const [slValueInput, setSlValueInput] = useState<string>('100');
  const [slConverted, setSlConverted] = useState<TradingSlTpConvertResponse | null>(null);
  const [slConvertError, setSlConvertError] = useState<string | null>(null);

  const [tpEnabled, setTpEnabled] = useState<boolean>(Boolean(initialTicketPrefs.tp_enabled));
  const [tpUnit, setTpUnit] = useState<TpInputUnit>(initialTicketPrefs.tp_unit ?? 'pips');
  const [tpValueInput, setTpValueInput] = useState<string>('200');
  const [tpConverted, setTpConverted] = useState<TradingSlTpConvertResponse | null>(null);
  const [tpConvertError, setTpConvertError] = useState<string | null>(null);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [trailEnabled, setTrailEnabled] = useState(false);
  const [trailDistance, setTrailDistance] = useState('50');
  const [trailActivation, setTrailActivation] = useState('');
  const [trailStep, setTrailStep] = useState('');
  const [trailUnit, setTrailUnit] = useState<DistanceUnit>('pips');

  const [beEnabled, setBeEnabled] = useState(false);
  const [beTrigger, setBeTrigger] = useState('50');
  const [beOffset, setBeOffset] = useState('5');
  const [beUnit, setBeUnit] = useState<DistanceUnit>('pips');

  const [tagInput, setTagInput] = useState('');
  const [commentInput, setCommentInput] = useState('');
  const [ocoOrderId, setOcoOrderId] = useState('');
  const [ocoCancelSibling, setOcoCancelSibling] = useState(false);

  const [buyPreview, setBuyPreview] = useState<TradingPreviewResponse | null>(null);
  const [sellPreview, setSellPreview] = useState<TradingPreviewResponse | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmPending, setConfirmPending] = useState<PendingOrderConfirmation | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const lotInputRef = useRef<HTMLInputElement | null>(null);
  const buyReqGenRef = useRef(0);
  const onLotSyncedChangeRef = useRef(onLotSyncedChange);
  useEffect(() => {
    onLotSyncedChangeRef.current = onLotSyncedChange;
  }, [onLotSyncedChange]);

  // Sync lot default once quote arrives if no saved session lot
  useEffect(() => {
    if (!quote || lotSeededForSessionRef.current) return;
    lotSeededForSessionRef.current = true;
    if (initialTicketPrefs.last_lot) {
      const check = validateLotInput(initialTicketPrefs.last_lot, limits);
      if (check.valid) {
        setLotInput(initialTicketPrefs.last_lot);
        return;
      }
    }
    setLotInput(resolveInitialDefaultLot(tradingSettings.default_lot, limits));
  }, [quote, initialTicketPrefs.last_lot, tradingSettings.default_lot, limits]);

  // Reset per-session seed ref when replayId changes
  useEffect(() => {
    lotSeededForSessionRef.current = false;
  }, [replayId]);

  const lotValidation = useMemo(() => validateLotInput(lotInput, limits), [lotInput, limits]);
  const lotPresets = useMemo(() => filterLotPresets(limits), [limits]);

  const gtdParsed = useMemo(() => {
    if (orderType === 'market' || timeInForce !== 'gtd') return null;
    return parseDisplayDateTimeToUtcIso(gtdInput, displayTimezone);
  }, [orderType, timeInForce, gtdInput, displayTimezone]);

  // Seed initial prices when switching tabs if empty
  const handleSelectOrderType = useCallback(
    (nextType: OrderType) => {
      setOrderType(nextType);
      setSubmitError(null);
      onUpdateTicketPrefs({ order_type: nextType });
      const refPx =
        previewSide === 'buy'
          ? (quote?.ask ?? quote?.bid ?? '')
          : (quote?.bid ?? quote?.ask ?? '');
      if (nextType === 'limit' || nextType === 'stop') {
        if (!entryPriceInput && refPx) {
          setEntryPriceInput(formatPrice(refPx, digits));
        }
      } else if (nextType === 'stop_limit') {
        if (!stopPriceInput && refPx) setStopPriceInput(formatPrice(refPx, digits));
        if (!limitPriceInput && refPx) setLimitPriceInput(formatPrice(refPx, digits));
      }
      if (nextType === 'market') {
        setOcoOrderId('');
      }
    },
    [
      previewSide,
      quote,
      entryPriceInput,
      stopPriceInput,
      limitPriceInput,
      digits,
      onUpdateTicketPrefs,
    ],
  );

  // Convert SL input using backend Decimal endpoint
  const resolvedSlPrice = useMemo(() => {
    if (!slEnabled) return null;
    if (slUnit === 'price') {
      const dec = parseDecimal(slValueInput);
      return dec ? slValueInput.trim() : null;
    }
    return slConverted?.price ?? null;
  }, [slEnabled, slUnit, slValueInput, slConverted]);

  const resolvedTpPrice = useMemo(() => {
    if (!tpEnabled) return null;
    if (tpUnit === 'price') {
      const dec = parseDecimal(tpValueInput);
      return dec ? tpValueInput.trim() : null;
    }
    return tpConverted?.price ?? null;
  }, [tpEnabled, tpUnit, tpValueInput, tpConverted]);

  useEffect(() => {
    if (!apiClient || !replayId || !symbol || !slEnabled) {
      setSlConverted(null);
      setSlConvertError(null);
      return;
    }
    const valDec = parseDecimal(slValueInput);
    if (!valDec) {
      setSlConverted(null);
      setSlConvertError('Enter valid SL value');
      return;
    }
    const timer = window.setTimeout(() => {
      void apiClient
        .convertSlTp({
          replay_id: replayId,
          symbol,
          side: previewSide,
          order_type: orderType,
          volume: lotValidation.valid ? lotInput : limits.lot_min,
          entry_price:
            orderType === 'limit' || orderType === 'stop'
              ? parseDecimal(entryPriceInput)
                ? entryPriceInput.trim()
                : undefined
              : undefined,
          stop_price:
            orderType === 'stop_limit' && parseDecimal(stopPriceInput)
              ? stopPriceInput.trim()
              : undefined,
          limit_price:
            orderType === 'stop_limit' && parseDecimal(limitPriceInput)
              ? limitPriceInput.trim()
              : undefined,
          target: 'sl',
          input_unit: slUnit,
          input_value: slValueInput.trim(),
        })
        .then((res) => {
          setSlConverted(res);
          setSlConvertError(null);
        })
        .catch((err: unknown) => {
          setSlConverted(null);
          setSlConvertError(
            err instanceof KandelaApiError ? err.message : 'Invalid SL conversion input',
          );
        });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [
    apiClient,
    replayId,
    symbol,
    slEnabled,
    slUnit,
    slValueInput,
    previewSide,
    orderType,
    lotInput,
    lotValidation.valid,
    limits.lot_min,
    entryPriceInput,
    stopPriceInput,
    limitPriceInput,
    quote?.bid,
    quote?.ask,
  ]);

  useEffect(() => {
    if (!apiClient || !replayId || !symbol || !tpEnabled) {
      setTpConverted(null);
      setTpConvertError(null);
      return;
    }
    const valDec = parseDecimal(tpValueInput);
    if (!valDec) {
      setTpConverted(null);
      setTpConvertError('Enter valid TP value');
      return;
    }
    if (tpUnit === 'rr' && !resolvedSlPrice) {
      setTpConverted(null);
      setTpConvertError('Enable SL first for R:R');
      return;
    }
    const timer = window.setTimeout(() => {
      void apiClient
        .convertSlTp({
          replay_id: replayId,
          symbol,
          side: previewSide,
          order_type: orderType,
          volume: lotValidation.valid ? lotInput : limits.lot_min,
          entry_price:
            orderType === 'limit' || orderType === 'stop'
              ? parseDecimal(entryPriceInput)
                ? entryPriceInput.trim()
                : undefined
              : undefined,
          stop_price:
            orderType === 'stop_limit' && parseDecimal(stopPriceInput)
              ? stopPriceInput.trim()
              : undefined,
          limit_price:
            orderType === 'stop_limit' && parseDecimal(limitPriceInput)
              ? limitPriceInput.trim()
              : undefined,
          target: 'tp',
          input_unit: tpUnit,
          input_value: tpValueInput.trim(),
          sl_price: resolvedSlPrice ?? undefined,
        })
        .then((res) => {
          setTpConverted(res);
          setTpConvertError(null);
        })
        .catch((err: unknown) => {
          setTpConverted(null);
          setTpConvertError(
            err instanceof KandelaApiError ? err.message : 'Invalid TP conversion input',
          );
        });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [
    apiClient,
    replayId,
    symbol,
    tpEnabled,
    tpUnit,
    tpValueInput,
    resolvedSlPrice,
    previewSide,
    orderType,
    lotInput,
    lotValidation.valid,
    limits.lot_min,
    entryPriceInput,
    stopPriceInput,
    limitPriceInput,
    quote?.bid,
    quote?.ask,
  ]);

  // Two-way SL / TP unit switcher: populates converted value into input cleanly
  const handleChangeSlUnit = (nextUnit: SlTpInputUnit) => {
    setSlUnit(nextUnit);
    onUpdateTicketPrefs({ sl_unit: nextUnit });
    if (!slConverted) return;
    if (nextUnit === 'price') setSlValueInput(slConverted.price);
    else if (nextUnit === 'pips') setSlValueInput(slConverted.pips);
    else if (nextUnit === 'ticks') setSlValueInput(slConverted.ticks);
    else if (nextUnit === 'points') setSlValueInput(slConverted.points);
    else if (nextUnit === 'money') setSlValueInput(slConverted.abs_money);
    else if (nextUnit === 'percent_balance') setSlValueInput(slConverted.percent_balance);
  };

  const handleChangeTpUnit = (nextUnit: TpInputUnit) => {
    setTpUnit(nextUnit);
    onUpdateTicketPrefs({ tp_unit: nextUnit });
    if (!tpConverted) return;
    if (nextUnit === 'price') setTpValueInput(tpConverted.price);
    else if (nextUnit === 'pips') setTpValueInput(tpConverted.pips);
    else if (nextUnit === 'ticks') setTpValueInput(tpConverted.ticks);
    else if (nextUnit === 'points') setTpValueInput(tpConverted.points);
    else if (nextUnit === 'money') setTpValueInput(tpConverted.abs_money);
    else if (nextUnit === 'percent_balance') setTpValueInput(tpConverted.percent_balance);
    else if (nextUnit === 'rr' && tpConverted.rr_multiple) setTpValueInput(tpConverted.rr_multiple);
  };

  const handleApplyRrPreset = (ratio: '1' | '2' | '3') => {
    setTpEnabled(true);
    setTpUnit('rr');
    setTpValueInput(ratio);
    onUpdateTicketPrefs({ tp_enabled: true, tp_unit: 'rr' });
  };

  // Risk mode calculation via backend POST /trading/risk-calc
  useEffect(() => {
    if (!riskMode || !apiClient || !replayId || !symbol) {
      return;
    }
    const riskDec = parseDecimal(riskValue);
    if (!riskDec || riskDec.lte(0)) {
      setRiskCalcError('Enter positive risk value.');
      return;
    }
    const timer = window.setTimeout(() => {
      const hasEnabledSl = slEnabled && resolvedSlPrice && parseDecimal(resolvedSlPrice);
      const entryRef =
        orderType === 'market'
          ? (previewSide === 'buy' ? quote?.ask : quote?.bid)
          : orderType === 'stop_limit'
            ? limitPriceInput || stopPriceInput
            : entryPriceInput;

      void apiClient
        .calculateRiskSize({
          replay_id: replayId,
          symbol,
          risk_basis: riskBasis,
          risk_percent: riskUnit === 'percent' ? riskValue.trim() : undefined,
          risk_amount: riskUnit === 'money' ? riskValue.trim() : undefined,
          sl_unit: riskSlUnit,
          ...(hasEnabledSl && entryRef
            ? { entry_price: entryRef, sl_price: resolvedSlPrice ?? undefined }
            : { sl_distance: riskSlDist.trim() || '1' }),
        })
        .then((res) => {
          setRiskCalcResult(res);
          setRiskCalcError(null);
          setLotInput(res.suggested_volume);
          onLotSyncedChangeRef.current?.(res.suggested_volume);
          onUpdateTicketPrefs({ last_lot: res.suggested_volume });
        })
        .catch((err: unknown) => {
          setRiskCalcResult(null);
          setRiskCalcError(err instanceof KandelaApiError ? err.message : 'Risk calculation error.');
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [
    riskMode,
    apiClient,
    replayId,
    symbol,
    riskBasis,
    riskUnit,
    riskValue,
    riskSlDist,
    riskSlUnit,
    slEnabled,
    resolvedSlPrice,
    orderType,
    previewSide,
    entryPriceInput,
    stopPriceInput,
    limitPriceInput,
    quote?.ask,
    quote?.bid,
    onUpdateTicketPrefs,
  ]);

  const buildPreviewPayload = useCallback(
    (side: OrderSide) => ({
      replay_id: replayId ?? undefined,
      symbol,
      side,
      order_type: orderType,
      volume: lotInput.trim(),
      price:
        orderType === 'limit' || orderType === 'stop'
          ? entryPriceInput.trim() || undefined
          : undefined,
      stop_price: orderType === 'stop_limit' ? stopPriceInput.trim() || undefined : undefined,
      limit_price: orderType === 'stop_limit' ? limitPriceInput.trim() || undefined : undefined,
      sl: slEnabled && resolvedSlPrice ? resolvedSlPrice : undefined,
      tp: tpEnabled && resolvedTpPrice ? resolvedTpPrice : undefined,
      clear_sl: false,
      clear_tp: false,
      time_in_force: (orderType === 'market' ? 'gtc' : timeInForce) as TimeInForce,
      expire_time:
        orderType !== 'market' && timeInForce === 'gtd' && gtdParsed?.ok
          ? gtdParsed.isoUtc
          : undefined,
      oco_link_order_id: orderType !== 'market' && ocoOrderId ? ocoOrderId : undefined,
    }),
    [
      replayId,
      symbol,
      orderType,
      lotInput,
      entryPriceInput,
      stopPriceInput,
      limitPriceInput,
      slEnabled,
      resolvedSlPrice,
      tpEnabled,
      resolvedTpPrice,
      timeInForce,
      gtdParsed,
      ocoOrderId,
    ],
  );

  const buildOrderPayload = useCallback(
    (side: OrderSide): PlaceOrderRequest => {
      const req: PlaceOrderRequest = {
        replay_id: replayId ?? undefined,
        symbol,
        side,
        order_type: orderType,
        volume: lotInput.trim(),
        time_in_force: orderType === 'market' ? 'gtc' : timeInForce,
        tag: tagInput.trim(),
        comment: commentInput.trim(),
        oco_cancel_on_manual_cancel: orderType !== 'market' && Boolean(ocoOrderId) && ocoCancelSibling,
      };
      if (orderType === 'limit' || orderType === 'stop') {
        req.price = entryPriceInput.trim() || undefined;
      } else if (orderType === 'stop_limit') {
        req.stop_price = stopPriceInput.trim() || undefined;
        req.limit_price = limitPriceInput.trim() || undefined;
      }
      if (orderType !== 'market' && timeInForce === 'gtd' && gtdParsed?.ok) {
        req.expire_time = gtdParsed.isoUtc;
      }
      if (slEnabled && resolvedSlPrice) {
        req.sl = resolvedSlPrice;
      }
      if (tpEnabled && resolvedTpPrice) {
        req.tp = resolvedTpPrice;
      }
      if (trailEnabled && parseDecimal(trailDistance)?.gt(0)) {
        req.trailing_stop = {
          distance: trailDistance.trim(),
          unit: trailUnit,
          activation: parseDecimal(trailActivation)?.gt(0) ? trailActivation.trim() : undefined,
          step: parseDecimal(trailStep)?.gt(0) ? trailStep.trim() : '0',
        };
      }
      if (beEnabled && parseDecimal(beTrigger)?.gt(0)) {
        req.break_even = {
          trigger: beTrigger.trim(),
          trigger_unit: beUnit,
          offset: parseDecimal(beOffset) ? beOffset.trim() : '0',
          offset_unit: beUnit,
          account_for_costs: false,
        };
      }
      if (orderType !== 'market' && ocoOrderId) {
        req.oco_link_order_id = ocoOrderId;
      }
      return req;
    },
    [
      replayId,
      symbol,
      orderType,
      lotInput,
      timeInForce,
      tagInput,
      commentInput,
      entryPriceInput,
      stopPriceInput,
      limitPriceInput,
      gtdParsed,
      slEnabled,
      resolvedSlPrice,
      tpEnabled,
      resolvedTpPrice,
      trailEnabled,
      trailDistance,
      trailUnit,
      trailActivation,
      trailStep,
      beEnabled,
      beTrigger,
      beUnit,
      beOffset,
      ocoOrderId,
      ocoCancelSibling,
    ],
  );

  // Debounced (~150ms) live preview for BUY & SELL simultaneously via POST /trading/preview
  useEffect(() => {
    if (!apiClient || !replayId || !symbol || disabled || !lotValidation.valid) {
      setBuyPreview(null);
      setSellPreview(null);
      return;
    }
    const timer = window.setTimeout(() => {
      const gen = ++buyReqGenRef.current;
      setPreviewBusy(true);
      void Promise.all([
        apiClient.previewTradingOrder(buildPreviewPayload('buy')).catch(() => null),
        apiClient.previewTradingOrder(buildPreviewPayload('sell')).catch(() => null),
      ]).then(([bRes, sRes]) => {
        if (gen !== buyReqGenRef.current) return;
        setBuyPreview(bRes);
        setSellPreview(sRes);
        setPreviewBusy(false);
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    apiClient,
    replayId,
    symbol,
    disabled,
    lotValidation.valid,
    buildPreviewPayload,
    quote?.bid,
    quote?.ask,
  ]);

  const activePreview = previewSide === 'buy' ? buyPreview : sellPreview;

  useEffect(() => {
    if (!onDraftOverlayChange) return;
    const isPendingType = orderType !== 'market';
    const active = !disabled && Boolean(replayId) && (isPendingType || slEnabled || tpEnabled);
    onDraftOverlayChange({
      active,
      side: previewSide,
      orderType,
      entryPriceStr: isPendingType
        ? orderType === 'stop_limit'
          ? (limitPriceInput.trim() || stopPriceInput.trim() || null)
          : entryPriceInput.trim() || null
        : null,
      stopPriceStr: orderType === 'stop_limit' ? stopPriceInput.trim() || null : null,
      limitPriceStr: orderType === 'stop_limit' ? limitPriceInput.trim() || null : null,
      slPriceStr: slEnabled ? resolvedSlPrice : null,
      tpPriceStr: tpEnabled ? resolvedTpPrice : null,
      slPnlStr: activePreview?.pnl_at_sl ?? null,
      tpPnlStr: activePreview?.pnl_at_tp ?? null,
      rrRatioStr: activePreview?.risk_reward_ratio ?? null,
      valid: activePreview?.valid ?? true,
    });
  }, [
    onDraftOverlayChange,
    disabled,
    replayId,
    orderType,
    previewSide,
    entryPriceInput,
    stopPriceInput,
    limitPriceInput,
    slEnabled,
    tpEnabled,
    resolvedSlPrice,
    resolvedTpPrice,
    activePreview,
  ]);

  const executeOrderSubmit = useCallback(
    async (side: OrderSide, enableOneClickAfter?: boolean) => {
      if (!apiClient || !replayId || submitting || disabled) return;
      setSubmitting(true);
      setSubmitError(null);
      try {
        const req = buildOrderPayload(side);
        const res = await apiClient.placeTradingOrder(req);
        if (enableOneClickAfter) {
          await onUpdateTradingSettings(true);
        }
        const appliedClock = formatReplayClockDisplay(
          res.state.replay_time_utc || res.state.cursor_utc,
          displayTimezone,
        );
        if (res.order.status === 'filled') {
          const fillPx = formatPrice(
            res.order.price ?? (side === 'buy' ? quote?.ask : quote?.bid),
            digits,
          );
          const posId = res.state.open_positions?.[res.state.open_positions.length - 1]?.id;
          onMutationState(res.state, {
            dedupeKey: `trd-fill-${res.order.id}`,
            severity: 'info',
            title: `Order Filled (${side.toUpperCase()})`,
            detail: `${formatLots(res.order.volume, lotStep)} ${symbol} @ ${fillPx} at ${appliedClock}${posId ? ` · ${posId}` : ''}`,
          });
        } else {
          onMutationState(res.state, {
            dedupeKey: `trd-placed-ord-${res.order.id}`,
            severity: 'info',
            title: `Pending ${res.order.type.replace('_', '-')} placed`,
            detail: `${side.toUpperCase()} ${formatLots(res.order.volume, lotStep)} ${symbol} (applies at ${appliedClock})`,
          });
        }
        setConfirmPending(null);
      } catch (err) {
        if (err instanceof KandelaApiError) {
          setSubmitError(`[${err.code}] ${err.message}`);
        } else {
          setSubmitError(err instanceof Error ? err.message : 'Order failed.');
        }
        onActionError(err, 'Order Submission Rejected');
        setConfirmPending(null);
      } finally {
        setSubmitting(false);
      }
    },
    [
      apiClient,
      replayId,
      submitting,
      disabled,
      buildOrderPayload,
      onUpdateTradingSettings,
      displayTimezone,
      quote?.ask,
      quote?.bid,
      digits,
      onMutationState,
      lotStep,
      symbol,
      onActionError,
    ],
  );

  const initiateOrderSide = useCallback(
    async (side: OrderSide) => {
      if (disabled || submitting || !apiClient || !replayId) return;
      setPreviewSide(side);
      setSubmitError(null);

      if (!lotValidation.valid) {
        setSubmitError(lotValidation.error ?? 'Invalid lot size.');
        return;
      }
      if (orderType !== 'market' && timeInForce === 'gtd' && gtdParsed && !gtdParsed.ok) {
        setSubmitError(gtdParsed.error);
        return;
      }

      let checkedPreview = side === 'buy' ? buyPreview : sellPreview;
      if (!checkedPreview) {
        try {
          checkedPreview = await apiClient.previewTradingOrder(buildPreviewPayload(side));
          if (side === 'buy') setBuyPreview(checkedPreview);
          else setSellPreview(checkedPreview);
        } catch (err) {
          onActionError(err, 'Order Preview Error');
          return;
        }
      }

      if (checkedPreview && !checkedPreview.valid) {
        setSubmitError(
          `${checkedPreview.rejection_code ?? 'INVALID_ORDER'}: ${checkedPreview.rejection_reason ?? 'Order rejected by preview.'}`,
        );
        return;
      }

      if (tradingSettings.one_click_trading) {
        void executeOrderSubmit(side, false);
        return;
      }

      setConfirmPending({
        side,
        orderType,
        symbol,
        volume: lotInput.trim(),
        entryPrice:
          checkedPreview?.entry_price ??
          (orderType === 'market'
            ? (side === 'buy' ? quote?.ask ?? null : quote?.bid ?? null)
            : orderType === 'stop_limit'
              ? limitPriceInput || stopPriceInput || null
              : entryPriceInput || null),
        sl: slEnabled ? (checkedPreview?.sl ?? resolvedSlPrice) : null,
        tp: tpEnabled ? (checkedPreview?.tp ?? resolvedTpPrice) : null,
        preview: checkedPreview,
      });
    },
    [
      disabled,
      submitting,
      apiClient,
      replayId,
      lotValidation,
      orderType,
      timeInForce,
      gtdParsed,
      buyPreview,
      sellPreview,
      symbol,
      tradingSettings.one_click_trading,
      lotInput,
      quote?.ask,
      quote?.bid,
      limitPriceInput,
      stopPriceInput,
      entryPriceInput,
      slEnabled,
      resolvedSlPrice,
      tpEnabled,
      resolvedTpPrice,
      executeOrderSubmit,
      onActionError,
      buildPreviewPayload,
    ],
  );

  useImperativeHandle(
    ref,
    () => ({
      triggerSide: (side) => {
        void initiateOrderSide(side);
      },
      focusLot: () => {
        lotInputRef.current?.focus();
        lotInputRef.current?.select();
      },
      setSyncedLot: (nextLot) => {
        setLotInput(nextLot);
        if (riskMode) {
          setRiskMode(false);
        }
      },
      applyChartDraftPrice: (field, priceStr) => {
        if (field === 'entry') {
          setEntryPriceInput(priceStr);
        } else if (field === 'limit') {
          setLimitPriceInput(priceStr);
        } else if (field === 'stop') {
          setStopPriceInput(priceStr);
        } else if (field === 'sl') {
          setSlEnabled(true);
          setSlUnit('price');
          setSlValueInput(priceStr);
        } else if (field === 'tp') {
          setTpEnabled(true);
          setTpUnit('price');
          setTpValueInput(priceStr);
        }
      },
      prefillFromChart: ({ side, orderType: nextType, entryPriceStr }) => {
        setPreviewSide(side);
        setOrderType(nextType);
        if (entryPriceStr && (nextType === 'limit' || nextType === 'stop')) {
          setEntryPriceInput(entryPriceStr);
        }
        onUpdateTicketPrefs({ order_type: nextType });
      },
    }),
    [initiateOrderSide, riskMode, onUpdateTicketPrefs],
  );

  const handleManualLotChange = (nextRaw: string) => {
    setLotInput(nextRaw);
    onLotSyncedChange?.(nextRaw);
    if (riskMode) {
      setRiskMode(false);
      onUpdateTicketPrefs({ risk_mode: false, last_lot: nextRaw });
    } else {
      onUpdateTicketPrefs({ last_lot: nextRaw });
    }
  };

  const handleManualLotStep = (dir: 1 | -1) => {
    const next = stepLotInput(lotInput, limits, dir);
    handleManualLotChange(next);
  };

  const linkableOrders = useMemo(
    () => pendingOrders.filter((ord) => ord.status === 'pending' && !ord.oco_group_id),
    [pendingOrders],
  );

  const spreadText = formatSpread(quote?.spread_price, digits);
  const sellDisabled =
    disabled ||
    submitting ||
    !lotValidation.valid ||
    (sellPreview !== null && !sellPreview.valid);
  const buyDisabled =
    disabled ||
    submitting ||
    !lotValidation.valid ||
    (buyPreview !== null && !buyPreview.valid);

  return (
    <section className="trade-ticket" aria-label="Order ticket">
      {/* Order Type Tabs */}
      <div className="ticket-tabs" role="tablist" aria-label="Order Type">
        {(['market', 'limit', 'stop', 'stop_limit'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={orderType === t}
            className={`ticket-tab ${orderType === t ? 'active' : ''}`}
            disabled={disabled}
            onClick={() => handleSelectOrderType(t)}
          >
            {t === 'stop_limit' ? 'Stop-Limit' : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {/* Big SELL / BUY Buttons */}
      <div className="ticket-sides">
        <button
          type="button"
          className="ticket-side-btn sell-btn"
          disabled={sellDisabled}
          onMouseEnter={() => setPreviewSide('sell')}
          onClick={() => void initiateOrderSide('sell')}
          aria-label="Place Sell Order"
        >
          <span className="ticket-side-head">
            <ArrowDownRight size={13} aria-hidden="true" />
            <span>SELL</span>
          </span>
          <span className="ticket-side-px tabular">{formatPrice(quote?.bid, digits)}</span>
        </button>

        {spreadText && (
          <div className="ticket-spread-pill tabular" title="Bid/Ask spread">
            {spreadText}
          </div>
        )}

        <button
          type="button"
          className="ticket-side-btn buy-btn"
          disabled={buyDisabled}
          onMouseEnter={() => setPreviewSide('buy')}
          onClick={() => void initiateOrderSide('buy')}
          aria-label="Place Buy Order"
        >
          <span className="ticket-side-head">
            <ArrowUpRight size={13} aria-hidden="true" />
            <span>BUY</span>
          </span>
          <span className="ticket-side-px tabular">{formatPrice(quote?.ask, digits)}</span>
        </button>
      </div>

      {/* Entry / Stop / Limit Price Inputs for Pending Orders */}
      {(orderType === 'limit' || orderType === 'stop') && (
        <div className="ticket-field-block">
          <div className="ticket-field-row">
            <span className="ticket-label">
              {orderType === 'limit' ? 'Limit Price' : 'Stop Price'}
            </span>
            <button
              type="button"
              className="btn-link"
              disabled={disabled || !quote}
              onClick={() => {
                const px = previewSide === 'buy' ? quote?.ask : quote?.bid;
                if (px) setEntryPriceInput(formatPrice(px, digits));
              }}
            >
              Use current
            </button>
          </div>
          <div className="ticket-stepper">
            <button
              type="button"
              className="stepper-btn"
              disabled={disabled}
              aria-label="Decrease price tick"
              onClick={() =>
                setEntryPriceInput(
                  stepPrice(entryPriceInput, quote?.bid ?? quote?.ask, quote?.tick_size, digits, -1),
                )
              }
            >
              <Minus size={12} aria-hidden="true" />
            </button>
            <input
              type="text"
              inputMode="decimal"
              className="ticket-input tabular"
              value={entryPriceInput}
              disabled={disabled}
              placeholder={formatPrice(quote?.ask ?? quote?.bid, digits)}
              aria-label="Entry Price"
              onChange={(e) => setEntryPriceInput(e.target.value)}
            />
            <button
              type="button"
              className="stepper-btn"
              disabled={disabled}
              aria-label="Increase price tick"
              onClick={() =>
                setEntryPriceInput(
                  stepPrice(entryPriceInput, quote?.ask ?? quote?.bid, quote?.tick_size, digits, 1),
                )
              }
            >
              <Plus size={12} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {orderType === 'stop_limit' && (
        <div className="ticket-two-cols">
          <div className="ticket-field-block">
            <div className="ticket-field-row">
              <span className="ticket-label">Stop Trigger</span>
              <button
                type="button"
                className="btn-link"
                disabled={disabled || !quote}
                onClick={() => {
                  const px = previewSide === 'buy' ? quote?.ask : quote?.bid;
                  if (px) setStopPriceInput(formatPrice(px, digits));
                }}
              >
                Current
              </button>
            </div>
            <div className="ticket-stepper">
              <button
                type="button"
                className="stepper-btn"
                disabled={disabled}
                aria-label="Decrease stop price"
                onClick={() =>
                  setStopPriceInput(
                    stepPrice(stopPriceInput, quote?.bid, quote?.tick_size, digits, -1),
                  )
                }
              >
                <Minus size={12} aria-hidden="true" />
              </button>
              <input
                type="text"
                inputMode="decimal"
                className="ticket-input tabular"
                value={stopPriceInput}
                disabled={disabled}
                aria-label="Stop Trigger Price"
                onChange={(e) => setStopPriceInput(e.target.value)}
              />
              <button
                type="button"
                className="stepper-btn"
                disabled={disabled}
                aria-label="Increase stop price"
                onClick={() =>
                  setStopPriceInput(
                    stepPrice(stopPriceInput, quote?.ask, quote?.tick_size, digits, 1),
                  )
                }
              >
                <Plus size={12} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="ticket-field-block">
            <div className="ticket-field-row">
              <span className="ticket-label">Limit Price</span>
              <button
                type="button"
                className="btn-link"
                disabled={disabled || !quote}
                onClick={() => {
                  const px = previewSide === 'buy' ? quote?.ask : quote?.bid;
                  if (px) setLimitPriceInput(formatPrice(px, digits));
                }}
              >
                Current
              </button>
            </div>
            <div className="ticket-stepper">
              <button
                type="button"
                className="stepper-btn"
                disabled={disabled}
                aria-label="Decrease limit price"
                onClick={() =>
                  setLimitPriceInput(
                    stepPrice(limitPriceInput, quote?.bid, quote?.tick_size, digits, -1),
                  )
                }
              >
                <Minus size={12} aria-hidden="true" />
              </button>
              <input
                type="text"
                inputMode="decimal"
                className="ticket-input tabular"
                value={limitPriceInput}
                disabled={disabled}
                aria-label="Limit Execution Price"
                onChange={(e) => setLimitPriceInput(e.target.value)}
              />
              <button
                type="button"
                className="stepper-btn"
                disabled={disabled}
                aria-label="Increase limit price"
                onClick={() =>
                  setLimitPriceInput(
                    stepPrice(limitPriceInput, quote?.ask, quote?.tick_size, digits, 1),
                  )
                }
              >
                <Plus size={12} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Time In Force for Pending Orders */}
      {orderType !== 'market' && (
        <div className="ticket-field-block">
          <div className="ticket-field-row">
            <span className="ticket-label">Time in Force</span>
            <div className="segmented-mini" role="group" aria-label="Time in Force">
              {(['gtc', 'day', 'gtd'] as const).map((tif) => (
                <button
                  key={tif}
                  type="button"
                  className={`seg-btn ${timeInForce === tif ? 'active' : ''}`}
                  disabled={disabled}
                  onClick={() => {
                    setTimeInForce(tif);
                    onUpdateTicketPrefs({ time_in_force: tif });
                  }}
                >
                  {tif.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          {timeInForce === 'gtd' && (
            <div className="ticket-sub-row">
              <input
                type="text"
                className="ticket-input"
                value={gtdInput}
                disabled={disabled}
                placeholder="DD-MM-YYYY HH:MM"
                aria-label="GTD Expiry in display timezone"
                onChange={(e) => setGtdInput(e.target.value)}
              />
              {gtdParsed && !gtdParsed.ok && (
                <div className="ticket-inline-error">{gtdParsed.error}</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Volume (Lots) + Risk Mode Toggle */}
      <div className="ticket-field-block">
        <div className="ticket-field-row">
          <span className="ticket-label">Volume (Lots)</span>
          <button
            type="button"
            className={`risk-toggle-pill ${riskMode ? 'active' : ''}`}
            disabled={disabled}
            onClick={() => {
              const next = !riskMode;
              setRiskMode(next);
              onUpdateTicketPrefs({ risk_mode: next });
            }}
          >
            <Crosshair size={11} aria-hidden="true" />
            <span>{riskMode ? 'Risk Sizing On' : 'Risk Mode'}</span>
          </button>
        </div>
        <div className="ticket-stepper">
          <button
            type="button"
            className="stepper-btn"
            disabled={disabled}
            aria-label="Decrease lot"
            onClick={() => handleManualLotStep(-1)}
          >
            <Minus size={12} aria-hidden="true" />
          </button>
          <input
            ref={lotInputRef}
            type="text"
            inputMode="decimal"
            className="ticket-input tabular"
            value={lotInput}
            disabled={disabled}
            aria-label="Lot size"
            onChange={(e) => handleManualLotChange(e.target.value)}
          />
          <button
            type="button"
            className="stepper-btn"
            disabled={disabled}
            aria-label="Increase lot"
            onClick={() => handleManualLotStep(1)}
          >
            <Plus size={12} aria-hidden="true" />
          </button>
        </div>

        <div className="ticket-preset-row">
          {lotPresets.map((preset) => (
            <button
              key={preset}
              type="button"
              className={`preset-btn tabular ${lotInput === preset ? 'active' : ''}`}
              disabled={disabled}
              onClick={() => handleManualLotChange(preset)}
            >
              {preset}
            </button>
          ))}
        </div>

        {!lotValidation.valid && (
          <div className="ticket-inline-error">{lotValidation.error}</div>
        )}

        {riskMode && (
          <div className="risk-box">
            <div className="risk-row">
              <select
                className="ticket-select"
                aria-label="Risk Unit"
                value={riskUnit}
                disabled={disabled}
                onChange={(e) => {
                  const nextU = e.target.value as 'percent' | 'money';
                  setRiskUnit(nextU);
                  onUpdateTicketPrefs({ risk_unit: nextU });
                }}
              >
                <option value="percent">% Risk</option>
                <option value="money">Money ({currency})</option>
              </select>
              {riskUnit === 'percent' && (
                <select
                  className="ticket-select"
                  aria-label="Risk Basis"
                  value={riskBasis}
                  disabled={disabled}
                  onChange={(e) => {
                    const nextB = e.target.value as 'balance' | 'equity';
                    setRiskBasis(nextB);
                    onUpdateTicketPrefs({ risk_basis: nextB });
                  }}
                >
                  <option value="balance">Balance</option>
                  <option value="equity">Equity</option>
                </select>
              )}
              <input
                type="text"
                inputMode="decimal"
                className="ticket-input tabular"
                value={riskValue}
                disabled={disabled}
                aria-label="Risk Value"
                onChange={(e) => {
                  setRiskValue(e.target.value);
                  onUpdateTicketPrefs({ risk_value: e.target.value });
                }}
              />
            </div>

            {!slEnabled && (
              <div className="risk-row">
                <span className="ticket-sub-label">SL Dist:</span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="ticket-input tabular"
                  value={riskSlDist}
                  disabled={disabled}
                  aria-label="Risk SL Distance"
                  onChange={(e) => setRiskSlDist(e.target.value)}
                />
                <select
                  className="ticket-select"
                  aria-label="Risk SL Unit"
                  value={riskSlUnit}
                  disabled={disabled}
                  onChange={(e) => setRiskSlUnit(e.target.value as DistanceUnit)}
                >
                  <option value="pips">pips</option>
                  <option value="price">price</option>
                  <option value="ticks">ticks</option>
                  <option value="points">pts</option>
                </select>
              </div>
            )}

            {riskCalcResult && (
              <div className="risk-summary">
                <span className="tabular">
                  Actual Risk:{' '}
                  <strong>
                    {formatMoney(riskCalcResult.actual_risk_amount, currency)} (
                    {riskCalcResult.actual_risk_percent}%)
                  </strong>
                </span>
                {riskCalcResult.clamped && riskCalcResult.clamp_note && (
                  <div className="ticket-inline-warn">{riskCalcResult.clamp_note}</div>
                )}
              </div>
            )}
            {riskCalcError && <div className="ticket-inline-error">{riskCalcError}</div>}
          </div>
        )}
      </div>

      {/* Stop Loss & Take Profit with two-way units + R:R helper */}
      <div className="ticket-sltp-grid">
        <div className="ticket-sltp-block">
          <div className="ticket-field-row">
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={slEnabled}
                disabled={disabled}
                onChange={(e) => {
                  setSlEnabled(e.target.checked);
                  onUpdateTicketPrefs({ sl_enabled: e.target.checked });
                }}
              />
              <span>Stop Loss</span>
            </label>
            <select
              className="ticket-select-compact"
              aria-label="SL Unit"
              value={slUnit}
              disabled={disabled || !slEnabled}
              onChange={(e) => handleChangeSlUnit(e.target.value as SlTpInputUnit)}
            >
              {SL_UNIT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          {slEnabled && (
            <>
              <input
                type="text"
                inputMode="decimal"
                className="ticket-input tabular"
                value={slValueInput}
                disabled={disabled}
                aria-label="Stop Loss Value"
                onChange={(e) => setSlValueInput(e.target.value)}
              />
              {slConverted && (
                <div className="sltp-readout tabular">
                  Px {formatPrice(slConverted.price, digits)} ·{' '}
                  {formatMoney(slConverted.money, currency, { signed: true })}
                </div>
              )}
              {slConvertError && <div className="ticket-inline-error">{slConvertError}</div>}
            </>
          )}
        </div>

        <div className="ticket-sltp-block">
          <div className="ticket-field-row">
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={tpEnabled}
                disabled={disabled}
                onChange={(e) => {
                  setTpEnabled(e.target.checked);
                  onUpdateTicketPrefs({ tp_enabled: e.target.checked });
                }}
              />
              <span>Take Profit</span>
            </label>
            <select
              className="ticket-select-compact"
              aria-label="TP Unit"
              value={tpUnit}
              disabled={disabled || !tpEnabled}
              onChange={(e) => handleChangeTpUnit(e.target.value as TpInputUnit)}
            >
              {TP_UNIT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          {tpEnabled && (
            <>
              <input
                type="text"
                inputMode="decimal"
                className="ticket-input tabular"
                value={tpValueInput}
                disabled={disabled}
                aria-label="Take Profit Value"
                onChange={(e) => setTpValueInput(e.target.value)}
              />
              {tpConverted && (
                <div className="sltp-readout tabular">
                  Px {formatPrice(tpConverted.price, digits)} ·{' '}
                  {formatMoney(tpConverted.money, currency, { signed: true })}
                </div>
              )}
              {tpConvertError && <div className="ticket-inline-error">{tpConvertError}</div>}
            </>
          )}
          <div className="rr-presets" aria-label="Risk Reward TP Presets">
            {(['1', '2', '3'] as const).map((r) => (
              <button
                key={r}
                type="button"
                className="preset-btn"
                disabled={disabled || !resolvedSlPrice}
                title={
                  resolvedSlPrice
                    ? `Set Take Profit to ${r}R multiple of SL`
                    : 'Enable SL first to compute R:R targets'
                }
                onClick={() => handleApplyRrPreset(r)}
              >
                {r}R
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Collapsed Advanced Automation & OCO Link */}
      <div className="ticket-advanced">
        <button
          type="button"
          className="advanced-toggle-btn"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
        >
          {advancedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>Advanced (Trailing, Break-Even, Tag, OCO)</span>
        </button>

        {advancedOpen && (
          <div className="advanced-body">
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={trailEnabled}
                disabled={disabled}
                onChange={(e) => setTrailEnabled(e.target.checked)}
              />
              <span>Trailing Stop</span>
            </label>
            {trailEnabled && (
              <div className="adv-grid">
                <input
                  type="text"
                  className="ticket-input tabular"
                  placeholder="Distance"
                  aria-label="Trailing distance"
                  value={trailDistance}
                  disabled={disabled}
                  onChange={(e) => setTrailDistance(e.target.value)}
                />
                <input
                  type="text"
                  className="ticket-input tabular"
                  placeholder="Activate"
                  aria-label="Trailing activation"
                  value={trailActivation}
                  disabled={disabled}
                  onChange={(e) => setTrailActivation(e.target.value)}
                />
                <input
                  type="text"
                  className="ticket-input tabular"
                  placeholder="Step"
                  aria-label="Trailing step"
                  value={trailStep}
                  disabled={disabled}
                  onChange={(e) => setTrailStep(e.target.value)}
                />
                <select
                  className="ticket-select-compact"
                  value={trailUnit}
                  disabled={disabled}
                  aria-label="Trailing unit"
                  onChange={(e) => setTrailUnit(e.target.value as DistanceUnit)}
                >
                  {ADV_UNITS.map((u) => (
                    <option key={u.value} value={u.value}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={beEnabled}
                disabled={disabled}
                onChange={(e) => setBeEnabled(e.target.checked)}
              />
              <span>Auto Break-Even</span>
            </label>
            {beEnabled && (
              <div className="adv-grid">
                <input
                  type="text"
                  className="ticket-input tabular"
                  placeholder="Trigger"
                  aria-label="Break-even trigger"
                  value={beTrigger}
                  disabled={disabled}
                  onChange={(e) => setBeTrigger(e.target.value)}
                />
                <input
                  type="text"
                  className="ticket-input tabular"
                  placeholder="Offset"
                  aria-label="Break-even offset"
                  value={beOffset}
                  disabled={disabled}
                  onChange={(e) => setBeOffset(e.target.value)}
                />
                <select
                  className="ticket-select-compact"
                  value={beUnit}
                  disabled={disabled}
                  aria-label="Break-even unit"
                  onChange={(e) => setBeUnit(e.target.value as DistanceUnit)}
                >
                  {ADV_UNITS.map((u) => (
                    <option key={u.value} value={u.value}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="adv-grid-2">
              <input
                type="text"
                className="ticket-input"
                placeholder="Tag"
                aria-label="Order tag"
                value={tagInput}
                disabled={disabled}
                onChange={(e) => setTagInput(e.target.value)}
              />
              <input
                type="text"
                className="ticket-input"
                placeholder="Comment"
                aria-label="Order comment"
                value={commentInput}
                disabled={disabled}
                onChange={(e) => setCommentInput(e.target.value)}
              />
            </div>

            {orderType !== 'market' && (
              <div className="oco-link-row">
                <div className="ticket-field-row">
                  <span className="ticket-sub-label">
                    <Link2 size={11} aria-hidden="true" /> OCO Link Order
                  </span>
                  <select
                    className="ticket-select"
                    value={ocoOrderId}
                    disabled={disabled || linkableOrders.length === 0}
                    aria-label="Link with pending order as OCO"
                    onChange={(e) => setOcoOrderId(e.target.value)}
                  >
                    <option value="">None</option>
                    {linkableOrders.map((ord) => (
                      <option key={ord.id} value={ord.id}>
                        {ord.id} ({ord.side.toUpperCase()} {ord.type} @{' '}
                        {ord.price ?? ord.stop_price ?? ''})
                      </option>
                    ))}
                  </select>
                </div>
                {ocoOrderId && (
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={ocoCancelSibling}
                      disabled={disabled}
                      onChange={(e) => setOcoCancelSibling(e.target.checked)}
                    />
                    <span>Cancel linked sibling if manually cancelled</span>
                  </label>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Live Preview Metrics (strictly from POST /trading/preview) */}
      <section className="ticket-preview-card" aria-label="Live order preview">
        <div className="ticket-field-row">
          <span className="trade-section-title">
            Preview ({previewSide.toUpperCase()})
            {previewBusy ? ' ...' : ''}
          </span>
          <div className="segmented-mini">
            <button
              type="button"
              className={`seg-btn ${previewSide === 'sell' ? 'active' : ''}`}
              onClick={() => setPreviewSide('sell')}
            >
              Sell
            </button>
            <button
              type="button"
              className={`seg-btn ${previewSide === 'buy' ? 'active' : ''}`}
              onClick={() => setPreviewSide('buy')}
            >
              Buy
            </button>
          </div>
        </div>

        {activePreview && !activePreview.valid && (
          <div className="ticket-reject-banner" role="alert">
            <AlertCircle size={13} aria-hidden="true" />
            <span>
              <strong>{activePreview.rejection_code ?? 'INVALID_ORDER'}:</strong>{' '}
              {activePreview.rejection_reason ?? 'Invalid order parameters.'}
            </span>
          </div>
        )}

        {submitError && (
          <div className="ticket-reject-banner" role="alert">
            <AlertCircle size={13} aria-hidden="true" />
            <span>{submitError}</span>
          </div>
        )}

        {activePreview ? (
          <div className="preview-grid tabular">
            <div className="preview-item">
              <span>Req. Margin</span>
              <span>{formatMoney(activePreview.required_margin, currency)}</span>
            </div>
            <div className="preview-item">
              <span>Free After</span>
              <span>{formatMoney(activePreview.free_margin_after, currency)}</span>
            </div>
            <div className="preview-item">
              <span>Margin Lvl After</span>
              <span>{formatMarginLevelPercent(activePreview.margin_level_after)}</span>
            </div>
            <div className="preview-item">
              <span>Est. Comm / Spread</span>
              <span>
                {formatMoney(activePreview.estimated_open_commission, currency)} /{' '}
                {formatMoney(activePreview.estimated_spread_cost, currency)}
              </span>
            </div>
            <div className="preview-item">
              <span>P&amp;L @ SL / TP</span>
              <span>
                <span className="sell-text">
                  {activePreview.pnl_at_sl
                    ? formatMoney(activePreview.pnl_at_sl, currency, { signed: true })
                    : '—'}
                </span>
                {' / '}
                <span className="buy-text">
                  {activePreview.pnl_at_tp
                    ? formatMoney(activePreview.pnl_at_tp, currency, { signed: true })
                    : '—'}
                </span>
              </span>
            </div>
            <div className="preview-item">
              <span>R:R / Pip Val</span>
              <span>
                {activePreview.risk_reward_ratio ? `1:${activePreview.risk_reward_ratio}` : '—'} ·{' '}
                {formatMoney(activePreview.pip_value, currency)}
              </span>
            </div>
          </div>
        ) : (
          <div className="trade-muted-note">Adjust parameters for margin and risk preview.</div>
        )}

        <div className="one-click-indicator">
          <ShieldCheck size={11} aria-hidden="true" />
          <span>
            One-click trading: {tradingSettings.one_click_trading ? 'ON (instant)' : 'OFF (confirm)'}
          </span>
        </div>
      </section>

      {confirmPending && (
        <OrderConfirmModal
          order={confirmPending}
          digits={digits}
          lotStep={lotStep}
          currency={currency}
          submitting={submitting}
          onConfirm={(enableOneClick) => void executeOrderSubmit(confirmPending.side, enableOneClick)}
          onCancel={() => setConfirmPending(null)}
        />
      )}
    </section>
  );
  }),
);
