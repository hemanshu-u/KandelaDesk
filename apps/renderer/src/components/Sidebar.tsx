import {
  Activity,
  CandlestickChart,
  Database,
  FolderOpen,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';

export type NavPage = 'dashboard' | 'chart' | 'data' | 'settings' | 'system';

interface SidebarProps {
  activePage: NavPage;
  expanded: boolean;
  onToggleExpand: () => void;
  onSelectPage: (page: NavPage) => void;
  onOpenLogs: () => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: NavPage;
  label: string;
  tag?: string;
  icon: LucideIcon;
}> = [
  { id: 'chart', label: 'Chart', icon: CandlestickChart },
  { id: 'data', label: 'Data', icon: Database },
  { id: 'settings', label: 'Settings', icon: SlidersHorizontal },
  { id: 'system', label: 'System', icon: Activity },
  { id: 'dashboard', label: 'Dashboard', tag: 'Phase 5', icon: LayoutDashboard },
];

export function Sidebar({
  activePage,
  expanded,
  onToggleExpand,
  onSelectPage,
  onOpenLogs,
}: SidebarProps) {
  return (
    <aside
      className={`sidebar ${expanded ? 'expanded' : 'collapsed'}`}
      data-slot="app-rail"
      aria-label="Primary navigation"
    >
      <div className="brand-row">
        <div className="brand-mark" title="Trading Astra">
          TA
        </div>
        {expanded && (
          <div className="brand-copy">
            <div className="brand-name">Trading Astra</div>
          </div>
        )}
        <button
          type="button"
          className="icon-btn rail-collapse-btn"
          onClick={onToggleExpand}
          aria-label={expanded ? 'Collapse navigation rail' : 'Expand navigation rail'}
          aria-expanded={expanded}
          title={expanded ? 'Collapse navigation rail' : 'Expand navigation rail'}
        >
          {expanded ? (
            <PanelLeftClose size={15} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <PanelLeftOpen size={15} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      </div>

      <nav className="nav-list">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const tooltip = item.tag ? `${item.label} (${item.tag})` : item.label;
          return (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${activePage === item.id ? 'active' : ''}`}
              onClick={() => onSelectPage(item.id)}
              aria-label={item.label}
              aria-current={activePage === item.id ? 'page' : undefined}
              title={tooltip}
            >
              <Icon size={17} strokeWidth={1.75} className="nav-icon" aria-hidden="true" />
              {expanded && (
                <>
                  <span className="nav-label">{item.label}</span>
                  {item.tag && <span className="nav-tag">{item.tag}</span>}
                </>
              )}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <button
          type="button"
          className={`nav-item nav-item-footer ${expanded ? '' : 'icon-only'}`}
          onClick={onOpenLogs}
          aria-label="Open Logs Folder"
          title="Open Logs Folder"
        >
          <FolderOpen size={16} strokeWidth={1.75} className="nav-icon" aria-hidden="true" />
          {expanded && <span className="nav-label">Open Logs Folder</span>}
        </button>
      </div>
    </aside>
  );
}
