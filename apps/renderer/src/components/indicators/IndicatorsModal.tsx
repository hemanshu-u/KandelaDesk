import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart2,
  Eye,
  EyeOff,
  Lock,
  Plus,
  Search,
  Settings,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import type { ChartIndicatorSchema, IndicatorDefinitionSchema } from '../../indicators/types';

interface IndicatorsModalProps {
  open: boolean;
  symbol: string;
  catalog: IndicatorDefinitionSchema[];
  instances: ChartIndicatorSchema[];
  readOnly: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onAddIndicator: (indicatorType: string) => Promise<void>;
  onToggleVisible: (indicatorId: string) => Promise<void>;
  onOpenSettings: (indicatorId: string) => void;
  onRemoveIndicator: (indicatorId: string) => Promise<void>;
}

const CATEGORY_LABELS: Record<string, string> = {
  all: 'All',
  volume: 'Volume',
  trend: 'Trend',
  momentum: 'Momentum',
};

function renderIndicatorIcon(category: string) {
  if (category === 'volume') return <BarChart2 size={15} strokeWidth={1.8} aria-hidden="true" />;
  if (category === 'momentum') return <Activity size={15} strokeWidth={1.8} aria-hidden="true" />;
  return <TrendingUp size={15} strokeWidth={1.8} aria-hidden="true" />;
}

export function IndicatorsModal({
  open,
  symbol,
  catalog,
  instances,
  readOnly,
  busy,
  error,
  onClose,
  onAddIndicator,
  onToggleVisible,
  onOpenSettings,
  onRemoveIndicator,
}: IndicatorsModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('all');

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const categories = useMemo(() => {
    const seen = new Set<string>(['all']);
    for (const def of catalog) {
      seen.add(def.category.toLowerCase());
    }
    return Array.from(seen);
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((def) => {
      const matchesCat = category === 'all' || def.category.toLowerCase() === category;
      if (!matchesCat) return false;
      if (!q) return true;
      return (
        def.name.toLowerCase().includes(q) ||
        def.short_name.toLowerCase().includes(q) ||
        def.description.toLowerCase().includes(q)
      );
    });
  }, [catalog, category, query]);

  const activeCountByType = useMemo(() => {
    const counts = new Map<string, number>();
    for (const inst of instances) {
      counts.set(inst.indicator_type, (counts.get(inst.indicator_type) ?? 0) + 1);
    }
    return counts;
  }, [instances]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Indicators"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card modal-card-md indicator-picker-modal">
        <div className="modal-header">
          <div className="modal-title-row">
            <TrendingUp size={16} strokeWidth={1.8} aria-hidden="true" />
            <h2>Indicators — {symbol}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body indicator-modal-body">
          {readOnly && (
            <div className="banner banner-warn">
              <Lock size={14} aria-hidden="true" />
              <span>Session is ended and read-only. Indicators cannot be added or modified.</span>
            </div>
          )}

          {error && <div className="banner banner-error">{error}</div>}

          <div className="indicator-search-row">
            <div className="indicator-search-box">
              <Search size={14} aria-hidden="true" />
              <input
                type="text"
                className="indicator-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search built-in indicators (Volume, EMA, RSI)..."
                aria-label="Search indicators"
                autoFocus
              />
              {query && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="indicator-cat-tabs" role="tablist" aria-label="Indicator categories">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={category === cat}
                className={`indicator-cat-tab ${category === cat ? 'active' : ''}`}
                onClick={() => setCategory(cat)}
              >
                {CATEGORY_LABELS[cat] ?? cat}
              </button>
            ))}
          </div>

          <div className="indicator-columns">
            <div className="indicator-catalog-list" aria-label="Available indicators">
              <div className="indicator-section-heading">Built-in Indicators</div>
              {filteredCatalog.length === 0 ? (
                <div className="indicator-empty-copy">No indicators match your filter.</div>
              ) : (
                filteredCatalog.map((def) => {
                  const count = activeCountByType.get(def.indicator_type) ?? 0;
                  return (
                    <div key={def.indicator_type} className="indicator-catalog-row">
                      <div className="indicator-catalog-icon">
                        {renderIndicatorIcon(def.category)}
                      </div>
                      <div className="indicator-catalog-meta">
                        <div className="indicator-catalog-title-row">
                          <span className="indicator-catalog-name">{def.name}</span>
                          <span className="indicator-placement-badge">
                            {def.placement === 'overlay' ? 'Overlay' : 'Sub-Pane'}
                          </span>
                          {count > 0 && (
                            <span className="indicator-count-pill">{count} on chart</span>
                          )}
                        </div>
                        <div className="indicator-catalog-desc">{def.description}</div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-compact btn-primary"
                        disabled={readOnly || busy}
                        onClick={() => void onAddIndicator(def.indicator_type)}
                        aria-label={`Add ${def.name}`}
                      >
                        <Plus size={13} aria-hidden="true" />
                        <span>Add</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="indicator-active-list" aria-label="Active chart indicators">
              <div className="indicator-section-heading">On Chart ({instances.length})</div>
              {instances.length === 0 ? (
                <div className="indicator-empty-copy">
                  No indicators applied. Add Volume, EMA, or RSI from the list.
                </div>
              ) : (
                instances.map((inst) => (
                  <div
                    key={inst.id}
                    className={`indicator-active-row ${!inst.visible ? 'is-hidden' : ''}`}
                  >
                    <span className="indicator-active-name">{inst.name}</span>
                    <div className="indicator-active-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={readOnly || busy}
                        onClick={() => void onToggleVisible(inst.id)}
                        title={inst.visible ? 'Hide indicator' : 'Show indicator'}
                        aria-label={inst.visible ? `Hide ${inst.name}` : `Show ${inst.name}`}
                      >
                        {inst.visible ? (
                          <Eye size={13} aria-hidden="true" />
                        ) : (
                          <EyeOff size={13} aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={readOnly || busy}
                        onClick={() => onOpenSettings(inst.id)}
                        title="Settings"
                        aria-label={`Settings for ${inst.name}`}
                      >
                        <Settings size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn indicator-btn-danger"
                        disabled={readOnly || busy}
                        onClick={() => void onRemoveIndicator(inst.id)}
                        title="Remove"
                        aria-label={`Remove ${inst.name}`}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
