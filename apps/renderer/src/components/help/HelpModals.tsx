import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  ExternalLink,
  FileText,
  FolderOpen,
  Info,
  Keyboard,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  AUTHOR_NAME,
  BRAND_LICENSE_SPDX,
  BRAND_LICENSE_SUMMARY,
  BRAND_NAME,
  BRAND_RELEASES_URL,
  BRAND_REPO_URL,
  BRAND_SUBTITLE,
  BRAND_VERSION,
  COPYRIGHT_LINE,
  type SystemInfoResponse,
} from '@kandeladesk/shared-types';
import { KandelaLogoMark } from '../BrandMark';
import {
  SHORTCUT_AREA_LABELS,
  detectAllShortcutConflicts,
  getAllShortcutItems,
  type ShortcutAreaId,
} from '../../trading/hotkeys';

interface HelpMenuPopoverProps {
  open: boolean;
  onOpenShortcuts: () => void;
  onLaunchTour: () => void;
  onOpenAbout: () => void;
  onCheckUpdates?: () => void;
  onOpenLogs: () => void;
  onClose: () => void;
}

export function HelpMenuPopover({
  open,
  onOpenShortcuts,
  onLaunchTour,
  onOpenAbout,
  onCheckUpdates,
  onOpenLogs,
  onClose,
}: HelpMenuPopoverProps) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="help-menu-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="help-menu-popover"
        role="menu"
        aria-label="Help menu"
        data-testid="help-menu-popover"
      >
        <div className="popover-header">
          <span className="popover-title">Help &amp; Learning</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close help menu"
            onClick={onClose}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>

        <div className="help-menu-list">
          <button
            type="button"
            role="menuitem"
            data-testid="help-item-shortcuts"
            className="help-menu-item"
            onClick={() => {
              onClose();
              onOpenShortcuts();
            }}
          >
            <Keyboard size={14} aria-hidden="true" />
            <span>Shortcuts Cheat Sheet</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="help-item-tour"
            className="help-menu-item"
            onClick={() => {
              onClose();
              onLaunchTour();
            }}
          >
            <Compass size={14} aria-hidden="true" />
            <span>Launch Guided Tour</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="help-item-about"
            className="help-menu-item"
            onClick={() => {
              onClose();
              onOpenAbout();
            }}
          >
            <Info size={14} aria-hidden="true" />
            <span>About &amp; Third-Party Licenses</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="help-item-updates"
            className="help-menu-item"
            onClick={() => {
              onClose();
              if (onCheckUpdates) {
                onCheckUpdates();
              } else {
                window.open(BRAND_RELEASES_URL, '_blank', 'noopener,noreferrer');
              }
            }}
          >
            <ExternalLink size={14} aria-hidden="true" />
            <span>Check for Updates</span>
          </button>
          <div className="chart-context-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            data-testid="help-item-logs"
            className="help-menu-item"
            onClick={() => {
              onClose();
              onOpenLogs();
            }}
          >
            <FolderOpen size={14} aria-hidden="true" />
            <span>Open Logs Folder</span>
          </button>
        </div>
      </div>
    </div>
  );
}

interface ShortcutsCheatSheetModalProps {
  open: boolean;
  tradingHotkeys?: Record<string, string> | null;
  onOpenShortcutSettings?: () => void;
  onClose: () => void;
}

const AREA_ORDER: readonly ShortcutAreaId[] = [
  'replay',
  'trading',
  'drawings',
  'indicators',
  'alerts',
];

export function ShortcutsCheatSheetModal({
  open,
  tradingHotkeys,
  onOpenShortcutSettings,
  onClose,
}: ShortcutsCheatSheetModalProps) {
  const [filterText, setFilterText] = useState('');
  const [selectedArea, setSelectedArea] = useState<ShortcutAreaId | 'all'>('all');

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const allItems = useMemo(() => getAllShortcutItems(tradingHotkeys), [tradingHotkeys]);
  const conflicts = useMemo(() => detectAllShortcutConflicts(tradingHotkeys), [tradingHotkeys]);

  const filteredItems = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return allItems.filter((item) => {
      if (selectedArea !== 'all' && item.area !== selectedArea) return false;
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        item.combo.toLowerCase().includes(q) ||
        item.areaLabel.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [allItems, filterText, selectedArea]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts Cheat Sheet"
      data-testid="shortcuts-cheat-sheet-modal"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card modal-card-lg shortcuts-modal-card">
        <div className="modal-header">
          <div className="actions-row">
            <Keyboard size={16} aria-hidden="true" />
            <h2 className="modal-title">Keyboard Shortcuts Cheat Sheet</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close Shortcuts Cheat Sheet"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="shortcuts-modal-body">
          {conflicts.length > 0 ? (
            <div className="banner banner-error" role="alert" data-testid="cheat-sheet-conflicts">
              <AlertTriangle size={14} aria-hidden="true" />
              <div className="banner-body">
                Shortcut conflicts detected ({conflicts.length}):{' '}
                {conflicts.map((c) => c.message).join(' | ')}
              </div>
            </div>
          ) : (
            <div className="settings-shortcut-ok" data-testid="cheat-sheet-no-conflicts">
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>
                All {allItems.length} bindings across Replay, Trading, Drawings, Indicators, and
                Alerts are conflict-free.
              </span>
            </div>
          )}

          <div className="shortcuts-filter-row">
            <div className="settings-search-box" style={{ maxWidth: 320 }}>
              <Search size={13} className="settings-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="text-input settings-search-input"
                aria-label="Search keyboard shortcuts"
                placeholder="Filter shortcuts or key combos..."
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
            </div>

            <div className="actions-row" style={{ flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`btn btn-compact ${selectedArea === 'all' ? 'btn-primary' : ''}`}
                onClick={() => setSelectedArea('all')}
              >
                All ({allItems.length})
              </button>
              {AREA_ORDER.map((areaId) => (
                <button
                  key={areaId}
                  type="button"
                  className={`btn btn-compact ${selectedArea === areaId ? 'btn-primary' : ''}`}
                  onClick={() => setSelectedArea(areaId)}
                >
                  {SHORTCUT_AREA_LABELS[areaId]}
                </button>
              ))}
            </div>
          </div>

          <div className="shortcuts-areas-grid">
            {AREA_ORDER.map((areaId) => {
              const areaRows = filteredItems.filter((it) => it.area === areaId);
              if (areaRows.length === 0) return null;
              return (
                <div key={areaId} className="shortcuts-area-card" data-testid={`cheat-area-${areaId}`}>
                  <h3 className="shortcuts-area-title">{SHORTCUT_AREA_LABELS[areaId]}</h3>
                  <div className="shortcuts-area-rows">
                    {areaRows.map((item) => (
                      <div key={item.id} className="shortcuts-row">
                        <div className="shortcuts-row-text">
                          <span className="shortcuts-row-label">{item.label}</span>
                          <span className="shortcuts-row-desc">{item.description}</span>
                        </div>
                        <kbd className="mono">{item.combo}</kbd>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="modal-footer">
          {onOpenShortcutSettings && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onClose();
                onOpenShortcutSettings();
              }}
            >
              <Settings size={13} aria-hidden="true" />
              <span>Customize Trading Shortcuts</span>
            </button>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

interface AboutLicensesModalProps {
  open: boolean;
  appVersion: string;
  backendVersion?: string;
  systemInfo?: SystemInfoResponse | null;
  onOpenExternalUrl?: (url: string) => void;
  onOpenBundledDoc?: (docName: 'LICENSE' | 'THIRD_PARTY_LICENSES.md') => void;
  onClose: () => void;
}

const THIRD_PARTY_LICENSES: ReadonlyArray<{ name: string; license: string; note: string }> = [
  {
    name: 'TradingView Lightweight Charts™',
    license: 'Apache-2.0',
    note: 'Canvas financial charting engine (single-chart interactive price & time panes).',
  },
  {
    name: 'decimal.js',
    license: 'MIT',
    note: 'Arbitrary-precision Decimal math for lots, ticks, margin & P&L.',
  },
  {
    name: 'Electron / React / Vite / Lucide',
    license: 'MIT / ISC',
    note: 'Cross-platform desktop runtime, renderer UI, bundler, and vector icons.',
  },
  {
    name: 'FastAPI / Pydantic / Uvicorn / WebSockets',
    license: 'MIT / BSD',
    note: 'Typed asynchronous local API sidecar and streaming channel runtime.',
  },
  {
    name: 'DuckDB / Apache Arrow (PyArrow) / SQLite',
    license: 'MIT / Apache-2.0 / Public Domain',
    note: 'Columnar historical market querying over Parquet and relational state storage.',
  },
];

export function AboutLicensesModal({
  open,
  appVersion,
  backendVersion = BRAND_VERSION,
  systemInfo = null,
  onOpenExternalUrl,
  onOpenBundledDoc,
  onClose,
}: AboutLicensesModalProps) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`About ${BRAND_NAME} and Licenses`}
      data-testid="about-licenses-modal"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card modal-card-md">
        <div className="modal-header">
          <div className="actions-row">
            <KandelaLogoMark size={26} title={BRAND_NAME} />
            <h2 className="modal-title">About {BRAND_NAME}</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="Close About dialog" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="stack-md">
          <div>
            <div className="page-subtitle" style={{ margin: 0, fontWeight: 600 }}>
              {BRAND_SUBTITLE}
            </div>
            <div className="muted-copy" style={{ marginTop: 4 }} data-testid="about-author-line">
              Author: <strong>{AUTHOR_NAME}</strong> · {COPYRIGHT_LINE}
            </div>
            <div className="muted-copy" style={{ marginTop: 2 }} data-testid="about-license-line">
              License: <strong>{BRAND_LICENSE_SPDX}</strong> — {BRAND_LICENSE_SUMMARY}
            </div>
            <div className="muted-copy" style={{ marginTop: 4 }} data-testid="about-updates-line">
              Updates: Manual only (Help → Check for Updates opens GitHub Releases; zero telemetry or background network calls).
            </div>
          </div>
          <div className="about-meta-grid">
            <div className="about-meta-item">
              <span className="muted-copy">App Version</span>
              <strong className="mono">{appVersion}</strong>
            </div>
            <div className="about-meta-item">
              <span className="muted-copy">Backend API Version</span>
              <strong className="mono">{backendVersion}</strong>
            </div>
            {systemInfo && (
              <>
                <div className="about-meta-item">
                  <span className="muted-copy">Platform</span>
                  <strong className="mono">
                    {systemInfo.os} ({systemInfo.architecture})
                  </strong>
                </div>
                <div className="about-meta-item">
                  <span className="muted-copy">Python Runtime</span>
                  <strong className="mono">{systemInfo.python_version}</strong>
                </div>
              </>
            )}
          </div>

          <div className="actions-row" style={{ flexWrap: 'wrap', gap: 8 }} data-testid="about-doc-links">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="about-open-license-btn"
              onClick={() => onOpenBundledDoc?.('LICENSE')}
            >
              <FileText size={13} aria-hidden="true" />
              <span>View LICENSE (GPLv3)</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="about-open-third-party-btn"
              onClick={() => onOpenBundledDoc?.('THIRD_PARTY_LICENSES.md')}
            >
              <FileText size={13} aria-hidden="true" />
              <span>View THIRD_PARTY_LICENSES.md</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="about-open-repo-btn"
              onClick={() => {
                if (onOpenExternalUrl) {
                  onOpenExternalUrl(BRAND_REPO_URL);
                } else {
                  window.open(BRAND_REPO_URL, '_blank', 'noopener,noreferrer');
                }
              }}
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>Source Repository</span>
            </button>
          </div>
          <div className="muted-copy mono" style={{ fontSize: 11 }} data-testid="about-repo-url">
            Source repository: {BRAND_REPO_URL}
          </div>

          <div>
            <h3 className="settings-subtitle">Third-Party Licenses &amp; Attributions</h3>
            <ul className="attribution-list" style={{ marginTop: 8 }}>
              {THIRD_PARTY_LICENSES.map((item) => (
                <li key={item.name}>
                  <strong>{item.name}</strong> ({item.license}) — {item.note}
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
