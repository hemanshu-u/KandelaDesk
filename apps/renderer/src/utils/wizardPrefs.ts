import type {
  AccountMode,
  ChallengeConfigInput,
  CommissionConfigInput,
  IntrabarPolicy,
  MarginCallConfigInput,
  MarginPriceBasis,
  RiskConfigInput,
  SlippageConfigInput,
  SpreadConfigInput,
  StopOutConfigInput,
  SwapConfigInput,
  Timeframe,
} from '@kandeladesk/shared-types';

import { migrateLegacyLocalStorageKeys, WIZARD_DEFAULTS_NEW_KEY } from './storageKeys';

const WIZARD_PREFS_KEY = WIZARD_DEFAULTS_NEW_KEY;

/** Non-date, non-symbol settings persisted across Wizard sessions and templates. */
export interface WizardTemplateSettings {
  strategy_name?: string;
  timeframe: Timeframe;
  starting_balance: string;
  currency: string;
  leverage: number;
  mode: AccountMode;
  intrabar_policy: IntrabarPolicy;
  margin_price_basis: MarginPriceBasis;
  conversion_rates: Record<string, string>;
  spread: SpreadConfigInput | null;
  commission: CommissionConfigInput | null;
  slippage: SlippageConfigInput | null;
  swap: SwapConfigInput | null;
  margin_call: MarginCallConfigInput | null;
  stop_out: StopOutConfigInput | null;
  risk: RiskConfigInput | null;
  challenge: ChallengeConfigInput | null;
  wipeout_floor: string | null;
}

export const DEFAULT_WIZARD_SETTINGS: WizardTemplateSettings = {
  timeframe: '1H',
  starting_balance: '10000.00',
  currency: 'USD',
  leverage: 100,
  mode: 'hedging',
  intrabar_policy: 'pessimistic',
  margin_price_basis: 'open_price',
  conversion_rates: {},
  spread: null,
  commission: null,
  slippage: null,
  swap: null,
  margin_call: null,
  stop_out: null,
  risk: null,
  challenge: null,
  wipeout_floor: null,
};

export function loadWizardLastUsedPrefs(): Partial<WizardTemplateSettings> {
  try {
    migrateLegacyLocalStorageKeys();
    const raw = window.localStorage.getItem(WIZARD_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const obj = parsed as Record<string, unknown>;
    const sanitized = { ...obj };
    delete sanitized.symbol;
    delete sanitized.date_range_start_utc;
    delete sanitized.date_range_end_utc;
    delete sanitized.replay_start_utc;
    delete sanitized.name;
    return sanitized as Partial<WizardTemplateSettings>;
  } catch {
    return {};
  }
}

export function saveWizardLastUsedPrefs(settings: WizardTemplateSettings): void {
  try {
    window.localStorage.setItem(WIZARD_PREFS_KEY, JSON.stringify(settings));
  } catch {
    // Best-effort storage only
  }
}
