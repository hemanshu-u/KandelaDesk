import type {
  ChartIndicatorSchema,
  IndicatorCatalogResponse,
  IndicatorComputeItem,
  IndicatorComputeRequest,
  IndicatorComputeResponse,
  IndicatorCreateRequest,
  IndicatorDefinitionSchema,
  IndicatorDeleteResponse,
  IndicatorGuideLineSpec,
  IndicatorListResponse,
  IndicatorOutputSpec,
  IndicatorParamSpec,
  IndicatorPlacement,
  IndicatorScopeType,
  IndicatorTickPoint,
  IndicatorUpdateRequest,
  Timeframe,
} from '@trading-astra/shared-types';

export type {
  ChartIndicatorSchema,
  IndicatorCatalogResponse,
  IndicatorComputeItem,
  IndicatorComputeRequest,
  IndicatorComputeResponse,
  IndicatorCreateRequest,
  IndicatorDefinitionSchema,
  IndicatorDeleteResponse,
  IndicatorGuideLineSpec,
  IndicatorListResponse,
  IndicatorOutputSpec,
  IndicatorParamSpec,
  IndicatorPlacement,
  IndicatorScopeType,
  IndicatorTickPoint,
  IndicatorUpdateRequest,
};

export interface IndicatorScopeRef {
  scopeType: IndicatorScopeType;
  sessionId: string | null;
  symbol: string;
}

export interface ComputedIndicatorSeries {
  instanceId: string;
  instance: ChartIndicatorSchema;
  definition: IndicatorDefinitionSchema;
  times: number[];
  values: Record<string, Array<number | null>>;
  colors: Record<string, Array<string | null>>;
  displayLabel: string;
  latestValues: Record<string, number | null>;
}

export interface IndicatorPaneLayout {
  instanceId: string;
  paneIndex: number;
  topPx: number;
  heightPx: number;
}

export interface IndicatorSyncTarget {
  timeframe: Timeframe;
  replayId?: string | null;
  replayStateKey?: string | null;
  asOf?: string | null;
  barsCount: number;
  lastBarTimeSec: number | null;
}

export interface IndicatorStoreState {
  scope: IndicatorScopeRef | null;
  catalog: IndicatorDefinitionSchema[];
  catalogLoaded: boolean;
  instances: ChartIndicatorSchema[];
  seriesById: Record<string, ComputedIndicatorSeries>;
  hasAuthoritativeConfig: boolean;
  legacyFallbackMode: boolean;
  readOnly: boolean;
  loading: boolean;
  busy: boolean;
  error: string | null;
  pickerOpen: boolean;
  settingsTargetId: string | null;
  dataRevision: number;
  tickGeneration: number;
}
