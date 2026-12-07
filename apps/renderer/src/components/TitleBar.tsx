import { Moon, Sun } from 'lucide-react';
import { BRAND_NAME } from '@kandeladesk/shared-types';
import { KandelaLogoMark } from './BrandMark';

interface TitleBarProps {
  uiTheme: 'dark' | 'light';
  contextLabel?: string | null;
  onToggleTheme: () => void;
}

export function TitleBar({ uiTheme, contextLabel, onToggleTheme }: TitleBarProps) {
  return (
    <header className="app-titlebar" aria-label="Window title bar">
      <div className="app-titlebar-left">
        <KandelaLogoMark size={18} title={BRAND_NAME} />
        <span className="app-titlebar-brand">{BRAND_NAME}</span>
        {contextLabel && (
          <>
            <span className="app-titlebar-sep" aria-hidden="true">
              /
            </span>
            <span className="app-titlebar-context">{contextLabel}</span>
          </>
        )}
      </div>

      <div className="app-titlebar-right">
        <button
          type="button"
          className="titlebar-icon-btn"
          data-testid="titlebar-theme-toggle"
          onClick={onToggleTheme}
          title={uiTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label={uiTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {uiTheme === 'dark' ? (
            <Sun size={13} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <Moon size={13} strokeWidth={1.8} aria-hidden="true" />
          )}
          <span>{uiTheme === 'dark' ? 'Light' : 'Dark'}</span>
        </button>
      </div>
    </header>
  );
}
