import { Info } from 'lucide-react';

interface ImportGuideCardProps {
  compact?: boolean;
}

export function ImportGuideCard({ compact = false }: ImportGuideCardProps) {
  return (
    <div
      className="card stack-sm"
      data-testid={compact ? 'import-wizard-guide' : 'data-empty-import-guide'}
      style={{
        backgroundColor: 'var(--bg-canvas)',
        border: '1px solid var(--border-subtle)',
        padding: compact ? '12px 14px' : '16px 18px',
      }}
    >
      <div className="actions-row" style={{ gap: 8 }}>
        <Info size={15} aria-hidden="true" />
        <strong style={{ fontSize: 13.5 }}>How to Import Historical Market Data (3 Steps)</strong>
      </div>

      <ol
        style={{
          margin: '4px 0 0 18px',
          padding: 0,
          display: 'grid',
          gap: 6,
          fontSize: 12.5,
          lineHeight: 1.45,
        }}
      >
        <li>
          <strong>1. Get 1m CSV bars:</strong> Download free 1-minute CSVs from{' '}
          <strong>HistData</strong> (personal use) or export historical bars from your broker /
          MetaTrader 5.
        </li>
        <li>
          <strong>2. Import with the wizard:</strong> Select your files or folder in{' '}
          <strong>Import Wizard</strong>. KandelaDesk reads source files read-only and stores
          UTC Parquet partitions locally.
        </li>
        <li>
          <strong>3. Timezone tip:</strong> In our own checks, HistData <code>XAUUSD</code> used{' '}
          <code>America/New_York</code> for <strong>2016–2018</strong> and{' '}
          <code>EST5EDT_EU</code> for <strong>2019–2026</strong> (both presets exist in Step 2, and
          the built-in timezone verifier can confirm against a UTC reference file).
        </li>
      </ol>

      <p className="muted-note" style={{ margin: '4px 0 0', fontSize: 11.5 }}>
        No real market data is bundled with KandelaDesk. You download market files yourself and
        must follow your data provider&apos;s license and terms of use.
      </p>
    </div>
  );
}
