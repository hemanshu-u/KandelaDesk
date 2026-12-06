import { useCallback, useEffect, useState } from 'react';
import type {
  KandelaDesktopBridge,
  Instrument,
  InstrumentItemResponse,
  SymbolLibraryDetailResponse,
  SymbolLibrarySummary,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../api/client';
import { DataLibraryView } from '../components/data/DataLibraryView';
import {
  ImportWizardView,
  type LiveImportWsEvent,
} from '../components/data/ImportWizardView';
import { InstrumentRegistryView } from '../components/data/InstrumentRegistryView';
import { ValidationReportView } from '../components/data/ValidationReportView';
import { getTimeZoneDisplayLabel } from '../utils/timezone';

export type DataTab = 'library' | 'import' | 'validation' | 'instruments';

interface DataPageProps {
  apiClient: KandelaApiClient | null;
  bridge: KandelaDesktopBridge | undefined;
  displayTimezone: string;
  liveImportEvent: LiveImportWsEvent | null;
}

export function DataPage({
  apiClient,
  bridge,
  displayTimezone,
  liveImportEvent,
}: DataPageProps) {
  const [activeTab, setActiveTab] = useState<DataTab>('library');
  const [symbols, setSymbols] = useState<SymbolLibrarySummary[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [detail, setDetail] = useState<SymbolLibraryDetailResponse | null>(null);
  const [instruments, setInstruments] = useState<InstrumentItemResponse[]>([]);
  const [presets, setPresets] = useState<Instrument[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadOverview = useCallback(
    async (preferredSymbol?: string) => {
      if (!apiClient) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const [libRes, instRes] = await Promise.all([
          apiClient.listLibrary(),
          apiClient.listInstruments(),
        ]);
        setSymbols(libRes.symbols);
        setInstruments(instRes.instruments);
        setPresets(instRes.presets);

        const nextSym =
          preferredSymbol && libRes.symbols.some((s) => s.symbol === preferredSymbol)
            ? preferredSymbol
            : selectedSymbol && libRes.symbols.some((s) => s.symbol === selectedSymbol)
              ? selectedSymbol
              : (libRes.symbols[0]?.symbol ?? null);

        setSelectedSymbol(nextSym);
        if (nextSym) {
          const symDetail = await apiClient.getLibraryDetail(nextSym);
          setDetail(symDetail);
        } else {
          setDetail(null);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load Data Manager state.');
      } finally {
        setLoading(false);
      }
    },
    [apiClient, selectedSymbol],
  );

  useEffect(() => {
    if (!apiClient) return;
    let active = true;
    void Promise.all([apiClient.listLibrary(), apiClient.listInstruments()])
      .then(async ([libRes, instRes]) => {
        if (!active) return;
        setSymbols(libRes.symbols);
        setInstruments(instRes.instruments);
        setPresets(instRes.presets);
        const first = libRes.symbols[0]?.symbol ?? null;
        setSelectedSymbol((prev) =>
          prev && libRes.symbols.some((s) => s.symbol === prev) ? prev : first,
        );
        if (first) {
          const d = await apiClient.getLibraryDetail(first);
          if (active) setDetail(d);
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load Data Manager state.');
      });
    return () => {
      active = false;
    };
  }, [apiClient]);

  const handleSelectSymbol = useCallback(
    async (symbol: string) => {
      setSelectedSymbol(symbol);
      if (!apiClient) return;
      try {
        const d = await apiClient.getLibraryDetail(symbol);
        setDetail(d);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load symbol detail.');
      }
    },
    [apiClient],
  );

  if (!apiClient) {
    return (
      <section className="card">
        <h2 className="card-title">Connecting to Backend...</h2>
        <p className="page-subtitle">Waiting for authenticated sidecar session.</p>
      </section>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Data Manager</h1>
          <p className="page-subtitle">
            Resolution-aware market catalog, read-only UTC importer, validation diagnostics, and
            Instrument Registry. Display timezone:{' '}
            <span className="mono">{getTimeZoneDisplayLabel(displayTimezone)}</span>
          </p>
        </div>
      </div>

      {errorMsg && (
        <div className="banner banner-error" style={{ borderRadius: 6, marginBottom: 14 }}>
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="tab-bar" role="tablist" aria-label="Data Manager sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'library'}
          className={`tab-btn ${activeTab === 'library' ? 'active' : ''}`}
          onClick={() => setActiveTab('library')}
        >
          Data Library ({symbols.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'import'}
          className={`tab-btn ${activeTab === 'import' ? 'active' : ''}`}
          onClick={() => setActiveTab('import')}
        >
          Import Wizard
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'validation'}
          className={`tab-btn ${activeTab === 'validation' ? 'active' : ''}`}
          onClick={() => setActiveTab('validation')}
        >
          Validation &amp; Quarantine
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'instruments'}
          className={`tab-btn ${activeTab === 'instruments' ? 'active' : ''}`}
          onClick={() => setActiveTab('instruments')}
        >
          Instruments ({instruments.length})
        </button>
      </div>

      {activeTab === 'library' && (
        <DataLibraryView
          apiClient={apiClient}
          bridge={bridge}
          displayTimezone={displayTimezone}
          symbols={symbols}
          selectedSymbol={selectedSymbol}
          detail={detail}
          loading={loading}
          onSelectSymbol={(sym) => void handleSelectSymbol(sym)}
          onRefresh={() => loadOverview()}
          onOpenImportWizard={() => setActiveTab('import')}
          onOpenValidationTab={(sym) => {
            void handleSelectSymbol(sym);
            setActiveTab('validation');
          }}
        />
      )}

      {activeTab === 'import' && (
        <ImportWizardView
          apiClient={apiClient}
          bridge={bridge}
          displayTimezone={displayTimezone}
          registeredInstruments={instruments.map((item) => item.instrument)}
          liveWsEvent={liveImportEvent}
          onImportCompleted={(impacted) => {
            void loadOverview(impacted[0]);
          }}
          onGoToLibrary={(sym) => {
            void loadOverview(sym);
            setActiveTab('library');
          }}
        />
      )}

      {activeTab === 'validation' && (
        <ValidationReportView
          apiClient={apiClient}
          bridge={bridge}
          displayTimezone={displayTimezone}
          symbols={symbols}
          selectedSymbol={selectedSymbol}
          detail={detail}
          onSelectSymbol={(sym) => void handleSelectSymbol(sym)}
          onRefresh={() => loadOverview()}
        />
      )}

      {activeTab === 'instruments' && (
        <InstrumentRegistryView
          apiClient={apiClient}
          instruments={instruments}
          presets={presets}
          onChanged={() => loadOverview()}
        />
      )}
    </div>
  );
}
