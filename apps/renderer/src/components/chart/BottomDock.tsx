import { ChevronDown, Info } from 'lucide-react';
import type { BottomDockTab } from '../../utils/layoutPrefs';

interface BottomDockProps {
  open: boolean;
  activeTab: BottomDockTab;
  onSelectTab: (tab: BottomDockTab) => void;
  onClose: () => void;
}

const DOCK_TABS: ReadonlyArray<{ id: BottomDockTab; label: string }> = [
  { id: 'positions', label: 'Positions' },
  { id: 'orders', label: 'Orders' },
  { id: 'history', label: 'History' },
  { id: 'account', label: 'Account' },
];

export function BottomDock({ open, activeTab, onSelectTab, onClose }: BottomDockProps) {
  if (!open) {
    return null;
  }

  return (
    <section
      className="bottom-dock"
      data-slot="bottom-dock"
      aria-label="Trading workspace dock"
    >
      <div className="bottom-dock-header">
        <div className="bottom-dock-tabs" role="tablist" aria-label="Trading panels">
          {DOCK_TABS.map((tab) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`bottom-dock-tab ${isSelected ? 'active' : ''}`}
                onClick={() => onSelectTab(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Collapse bottom dock"
          title="Collapse trading dock"
        >
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className="bottom-dock-body" role="tabpanel">
        <div className="bottom-dock-empty">
          <Info size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>Trading panels arrive in Phase 6</span>
        </div>
      </div>
    </section>
  );
}
