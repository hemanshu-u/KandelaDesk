import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { migrateLegacyLocalStorageKeys } from './utils/storageKeys';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import './styles/tokens.css';
import './styles/global.css';

migrateLegacyLocalStorageKeys();

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    const err = event.error instanceof Error ? event.error : undefined;
    void window.kandelaDesktop?.reportRendererCrash?.({
      source: 'renderer',
      message: err?.message ?? (event.message || 'Uncaught window error'),
      stack: err?.stack,
      url: window.location.href,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const err = reason instanceof Error ? reason : undefined;
    void window.kandelaDesktop?.reportRendererCrash?.({
      source: 'renderer',
      message: err?.message ?? (typeof reason === 'string' ? reason : 'Unhandled promise rejection'),
      stack: err?.stack,
      url: window.location.href,
    });
  });
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found.');
}

createRoot(rootEl).render(
  <StrictMode>
    <ErrorBoundary>
      <App initialPage="dashboard" />
    </ErrorBoundary>
  </StrictMode>
);
