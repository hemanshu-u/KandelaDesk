import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { migrateLegacyLocalStorageKeys } from './utils/storageKeys';
import './styles/tokens.css';
import './styles/global.css';

migrateLegacyLocalStorageKeys();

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
