import {
  Activity,
  CandlestickChart,
  Database,
  FolderOpen,
  HelpCircle,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';

import { BRAND_NAME } from '@kandeladesk/shared-types';
import { KandelaLogoMark } from './BrandMark';

export type NavPage = 'dashboard' | 'chart' | 'data' | 'settings' | 'system';

interface SidebarProps {
  activePage: NavPage;
  expanded: boolean;
  helpOpen?: boolean;
  onToggleExpand: () => void;
  onSelectPage: (page: NavPage) => void;
  onOpenHelp?: () => void;
  onOpenLogs: () => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: NavPage;
  label: string;
  tag?: string;
  icon: LucideIcon;
}> = [
  { id: 'chart', label: 'Chart', icon: CandlestickChart },
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'data', label: 'Data', icon: Database },
  { id: 'settings', label: 'Settings', icon: SlidersHorizontal },
  { id: 'system', label: 'System', icon: Activity },
];

export function Sidebar({
  activePage,
  expanded,
  helpOpen = false,
  onToggleExpand,
  onSelectPage,
  onOpenHelp,
  onOpenLogs,
}: SidebarProps) {
  return (
    <aside
      className={`sidebar ${expanded ? 'expanded' : 'collapsed'}`}
      data-slot="app-rail"
      aria-label="Primary navigation"
    >
      <div className="brand-row">
        <KandelaLogoMark size={28} title={BRAND_NAME} />
        {expanded && (
          <div className="brand-copy">
            <div className="brand-name">{BRAND_NAME}</div>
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
        {onOpenHelp && (
          <button
            type="button"
            data-testid="sidebar-help-btn"
            className={`nav-item nav-item-footer ${expanded ? '' : 'icon-only'} ${helpOpen ? 'active' : ''}`}
            onClick={onOpenHelp}
            aria-label="Help"
            aria-expanded={helpOpen}
            title="Help, Shortcuts & Tour"
          >
            <HelpCircle size={16} strokeWidth={1.75} className="nav-icon" aria-hidden="true" />
            {expanded && <span className="nav-label">Help</span>}
          </button>
        )}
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
