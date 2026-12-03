import type {
  AlertConditionType,
  AlertCreateRequest,
  AlertEventSchema,
  AlertPriceField,
  AlertRuleSchema,
  AlertScopeType,
  AlertSoundCue,
  AlertSourceKind,
  AlertTargetKind,
  AlertTriggerMode,
  AlertUpdateRequest,
} from '@trading-astra/shared-types';

export type {
  AlertConditionType,
  AlertCreateRequest,
  AlertEventSchema,
  AlertPriceField,
  AlertRuleSchema,
  AlertScopeType,
  AlertSoundCue,
  AlertSourceKind,
  AlertTargetKind,
  AlertTriggerMode,
  AlertUpdateRequest,
};

export interface AlertScopeRef {
  scopeType: AlertScopeType;
  sessionId: string | null;
  symbol: string;
}

export interface AlertCreateDraft {
  sourceKind: AlertSourceKind;
  sourceField: AlertPriceField;
  sourceIndicatorId: string | null;
  sourceOutputKey: string;
  condition: AlertConditionType;
  targetKind: AlertTargetKind;
  threshold: string;
  targetIndicatorId: string | null;
  targetOutputKey: string;
  triggerMode: AlertTriggerMode;
  message: string;
  soundEnabled: boolean;
  soundCue: AlertSoundCue;
  desktopNotification: boolean;
  popupToast: boolean;
  color: string;
  seedPrice?: string | null;
}

export interface AlertToastNotice {
  id: string;
  dedupeKey: string;
  title: string;
  detail: string;
  event?: AlertEventSchema;
  autoDismissMs?: number;
}

export interface AlertStoreState {
  scope: AlertScopeRef | null;
  readOnly: boolean;
  rules: AlertRuleSchema[];
  events: AlertEventSchema[];
  unacknowledgedCount: number;
  selectedRuleId: string | null;
  modalOpen: boolean;
  modalTab: 'create' | 'rules' | 'log';
  editingRuleId: string | null;
  createDraft: AlertCreateDraft | null;
  loading: boolean;
  busy: boolean;
  error: string | null;
  notices: AlertToastNotice[];
}
