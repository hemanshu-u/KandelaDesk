export const STORAGE_MIGRATION_DONE_KEY = 'kandela.storageKeysMigrated.v1';

export const LAYOUT_PREFS_NEW_KEY = 'kandela.ui.layout.v1';
export const LAYOUT_PREFS_LEGACY_KEY = 'astra.ui.layout.v1';

export const WIZARD_DEFAULTS_NEW_KEY = 'kandela.wizard.defaults.v1';
export const WIZARD_DEFAULTS_LEGACY_KEY = 'astra.wizard.defaults.v1';

export const AUTO_CAPTURE_NEW_KEY = 'kandela:autoCaptureOnClose';
export const AUTO_CAPTURE_LEGACY_KEY = 'astra:autoCaptureOnClose';

export const DRAWING_TEMPLATES_NEW_KEY = 'kandela:drawingTemplates:v1';
export const DRAWING_TEMPLATES_LEGACY_KEY = 'astra:drawingTemplates:v1';

export const FAVORITE_TOOLS_NEW_KEY = 'kandela:favoriteChartTools:v1';
export const FAVORITE_TOOLS_LEGACY_KEY = 'astra:favoriteChartTools:v1';

export const FAVORITE_BAR_VISIBLE_NEW_KEY = 'kandela:favoriteToolsBarVisible:v1';
export const FAVORITE_BAR_VISIBLE_LEGACY_KEY = 'astra:favoriteToolsBarVisible:v1';

export const FAVORITE_BAR_POS_NEW_KEY = 'kandela:favoriteToolsBarPos:v1';
export const FAVORITE_BAR_POS_LEGACY_KEY = 'astra:favoriteToolsBarPos:v1';

export const KNOWN_LEGACY_STORAGE_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  [LAYOUT_PREFS_LEGACY_KEY, LAYOUT_PREFS_NEW_KEY],
  [WIZARD_DEFAULTS_LEGACY_KEY, WIZARD_DEFAULTS_NEW_KEY],
  [AUTO_CAPTURE_LEGACY_KEY, AUTO_CAPTURE_NEW_KEY],
  [DRAWING_TEMPLATES_LEGACY_KEY, DRAWING_TEMPLATES_NEW_KEY],
  [FAVORITE_TOOLS_LEGACY_KEY, FAVORITE_TOOLS_NEW_KEY],
  [FAVORITE_BAR_VISIBLE_LEGACY_KEY, FAVORITE_BAR_VISIBLE_NEW_KEY],
  [FAVORITE_BAR_POS_LEGACY_KEY, FAVORITE_BAR_POS_NEW_KEY],
];

/**
 * One-time idempotent migration of legacy `astra.*` / `astra:*` localStorage
 * keys to `kandela.*` / `kandela:*` keys without dropping existing new values.
 */
export function migrateLegacyLocalStorageKeys(): {
  migratedCount: number;
  migratedKeys: string[];
} {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { migratedCount: 0, migratedKeys: [] };
  }
  const ls = window.localStorage;
  const migratedKeys: string[] = [];

  try {
    for (const [legacyKey, newKey] of KNOWN_LEGACY_STORAGE_KEY_MAP) {
      const legacyVal = ls.getItem(legacyKey);
      if (legacyVal === null) continue;
      if (ls.getItem(newKey) === null) {
        ls.setItem(newKey, legacyVal);
      }
      if (ls.getItem(newKey) !== null) {
        ls.removeItem(legacyKey);
        migratedKeys.push(newKey);
      }
    }

    // Also migrate any dynamic/unknown `astra.*` or `astra:*` keys cleanly.
    const dynamicLegacyKeys: string[] = [];
    for (let i = 0; i < ls.length; i += 1) {
      const key = ls.key(i);
      if (!key) continue;
      if (key.startsWith('astra.') || key.startsWith('astra:')) {
        dynamicLegacyKeys.push(key);
      }
    }
    for (const oldKey of dynamicLegacyKeys) {
      const val = ls.getItem(oldKey);
      if (val === null) continue;
      const newKey = oldKey.startsWith('astra.')
        ? `kandela.${oldKey.slice('astra.'.length)}`
        : `kandela:${oldKey.slice('astra:'.length)}`;
      if (ls.getItem(newKey) === null) {
        ls.setItem(newKey, val);
      }
      if (ls.getItem(newKey) !== null) {
        ls.removeItem(oldKey);
        if (!migratedKeys.includes(newKey)) {
          migratedKeys.push(newKey);
        }
      }
    }

    ls.setItem(STORAGE_MIGRATION_DONE_KEY, '1');
  } catch {
    // Ignore storage access errors in restricted modes
  }

  return { migratedCount: migratedKeys.length, migratedKeys };
}
