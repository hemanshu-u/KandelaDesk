export type NavPage = 'dashboard' | 'chart' | 'data' | 'settings' | 'system';

interface SidebarProps {
  activePage: NavPage;
  onSelectPage: (page: NavPage) => void;
  onOpenLogs: () => void;
}

const NAV_ITEMS: ReadonlyArray<{ id: NavPage; label: string; tag?: string }> = [
  { id: 'chart', label: 'Chart', tag: 'Live' },
  { id: 'data', label: 'Data', tag: 'Live' },
  { id: 'settings', label: 'Settings', tag: 'Live' },
  { id: 'system', label: 'System', tag: 'Live' },
  { id: 'dashboard', label: 'Dashboard', tag: 'Phase 5' },
];

export function Sidebar({ activePage, onSelectPage, onOpenLogs }: SidebarProps) {
  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <div className="brand">
        <div className="brand-mark">TA</div>
        <div>
          <div className="brand-name">Trading Astra</div>
          <div className="brand-sub">Phase 2 Charts</div>
        </div>
      </div>

      <nav className="nav-list">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-item ${activePage === item.id ? 'active' : ''}`}
            onClick={() => onSelectPage(item.id)}
          >
            <span>{item.label}</span>
            {item.tag && <span className="nav-tag">{item.tag}</span>}
          </button>
        ))}
      </nav>

      <div className="sidebar-footer">
        <button
          type="button"
          className="btn"
          style={{ width: '100%' }}
          onClick={onOpenLogs}
        >
          Open Logs Folder
        </button>
      </div>
    </aside>
  );
}
