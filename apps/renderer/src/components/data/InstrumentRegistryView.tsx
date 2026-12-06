import { useState } from 'react';
import type {
  AssetClass,
  Instrument,
  InstrumentItemResponse,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';

interface InstrumentRegistryViewProps {
  apiClient: KandelaApiClient;
  instruments: InstrumentItemResponse[];
  presets: Instrument[];
  onChanged: () => Promise<void>;
}

const ASSET_CLASSES: AssetClass[] = ['metal', 'forex', 'crypto', 'index', 'stock'];

function createBlankInstrument(): Instrument {
  return {
    symbol: '',
    display_name: '',
    asset_class: 'forex',
    digits: 5,
    pip_size: 0.0001,
    tick_size: 0.00001,
    tick_value: 1,
    contract_size: 100000,
    lot_min: 0.01,
    lot_max: 100,
    lot_step: 0.01,
    base_currency: 'EUR',
    quote_currency: 'USD',
    margin_currency: 'EUR',
    broker_aliases: [],
    trading_hours: null,
  };
}

export function InstrumentRegistryView({
  apiClient,
  instruments,
  presets,
  onChanged,
}: InstrumentRegistryViewProps) {
  const [editingSymbol, setEditingSymbol] = useState<string | null>(null);
  const [form, setForm] = useState<Instrument>(createBlankInstrument);
  const [aliasesInput, setAliasesInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const registeredSet = new Set(instruments.map((item) => item.instrument.symbol));

  const startEdit = (inst: Instrument) => {
    setEditingSymbol(inst.symbol);
    setForm({ ...inst });
    setAliasesInput((inst.broker_aliases ?? []).join(', '));
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const resetForm = () => {
    setEditingSymbol(null);
    setForm(createBlankInstrument());
    setAliasesInput('');
  };

  const handleSave = async () => {
    const cleanSym = form.symbol.trim().toUpperCase();
    if (!cleanSym) {
      setErrorMsg('Symbol is required.');
      return;
    }
    const aliases = aliasesInput
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const payload: Instrument = {
      ...form,
      symbol: cleanSym,
      display_name: form.display_name.trim() || cleanSym,
      broker_aliases: aliases,
    };

    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (editingSymbol) {
        await apiClient.updateInstrument(editingSymbol, payload);
        setStatusMsg(`Updated instrument ${cleanSym}.`);
      } else {
        await apiClient.createInstrument(payload);
        setStatusMsg(`Created instrument ${cleanSym}.`);
      }
      resetForm();
      await onChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save instrument.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddPreset = async (symbol: string) => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiClient.addInstrumentPreset(symbol);
      setStatusMsg(`Added preset ${symbol}.`);
      await onChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add preset.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (symbol: string) => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiClient.deleteInstrument(symbol);
      setStatusMsg(`Deleted instrument ${symbol}.`);
      if (editingSymbol === symbol) {
        resetForm();
      }
      await onChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete instrument.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack-md">
      {statusMsg && (
        <div className="banner banner-warn" style={{ borderRadius: 6 }}>
          <span>{statusMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="banner banner-error" style={{ borderRadius: 6 }}>
          <span>{errorMsg}</span>
        </div>
      )}

      <section className="card">
        <h2 className="card-title">Registered Instruments ({instruments.length})</h2>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Class</th>
                <th>Digits / Pip / Tick</th>
                <th>Contract / Lots</th>
                <th>Aliases</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {instruments.map(({ instrument, has_data }) => (
                <tr key={instrument.symbol}>
                  <td>
                    <strong>{instrument.symbol}</strong>
                    <div className="muted-note">{instrument.display_name}</div>
                    {has_data && (
                      <span className="badge badge-ok" style={{ marginTop: 4 }}>
                        Has Data
                      </span>
                    )}
                  </td>
                  <td className="mono">{instrument.asset_class}</td>
                  <td className="mono">
                    {instrument.digits}d / {instrument.pip_size} / {instrument.tick_size}
                  </td>
                  <td className="mono">
                    {instrument.contract_size} ({instrument.lot_min}..{instrument.lot_max})
                  </td>
                  <td className="mono">
                    {(instrument.broker_aliases ?? []).join(', ') || '—'}
                  </td>
                  <td>
                    <div className="actions-row">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => startEdit(instrument)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busy || has_data}
                        title={
                          has_data
                            ? 'Cannot delete instrument while imported data exists.'
                            : 'Delete instrument'
                        }
                        onClick={() => void handleDelete(instrument.symbol)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2 className="card-title">Built-In Presets ({presets.length})</h2>
        <div className="actions-row">
          {presets.map((preset) => {
            const exists = registeredSet.has(preset.symbol);
            return (
              <button
                key={preset.symbol}
                type="button"
                className="btn btn-sm"
                disabled={busy || exists}
                onClick={() => void handleAddPreset(preset.symbol)}
              >
                {exists ? `${preset.symbol} (Added)` : `+ Add ${preset.symbol}`}
              </button>
            );
          })}
        </div>
      </section>

      <section className="card stack-md">
        <div className="card-title">
          <span>
            {editingSymbol ? `Edit Instrument: ${editingSymbol}` : 'Add Custom Instrument'}
          </span>
          {editingSymbol && (
            <button type="button" className="btn btn-sm" onClick={resetForm}>
              Cancel Edit
            </button>
          )}
        </div>

        <div className="form-grid">
          <label className="field-group">
            <span className="field-label">Symbol</span>
            <input
              type="text"
              className="input"
              disabled={editingSymbol !== null}
              value={form.symbol}
              onChange={(e) => setForm((p) => ({ ...p, symbol: e.target.value }))}
            />
          </label>
          <label className="field-group">
            <span className="field-label">Display Name</span>
            <input
              type="text"
              className="input"
              value={form.display_name}
              onChange={(e) => setForm((p) => ({ ...p, display_name: e.target.value }))}
            />
          </label>
          <label className="field-group">
            <span className="field-label">Asset Class</span>
            <select
              className="select"
              value={form.asset_class}
              onChange={(e) =>
                setForm((p) => ({ ...p, asset_class: e.target.value as AssetClass }))
              }
            >
              {ASSET_CLASSES.map((ac) => (
                <option key={ac} value={ac}>
                  {ac}
                </option>
              ))}
            </select>
          </label>
          <label className="field-group">
            <span className="field-label">Digits</span>
            <input
              type="number"
              className="input"
              value={form.digits}
              onChange={(e) =>
                setForm((p) => ({ ...p, digits: Number.parseInt(e.target.value || '2', 10) }))
              }
            />
          </label>
          <label className="field-group">
            <span className="field-label">Pip Size</span>
            <input
              type="number"
              step="any"
              className="input"
              value={form.pip_size}
              onChange={(e) =>
                setForm((p) => ({ ...p, pip_size: Number.parseFloat(e.target.value || '0.01') }))
              }
            />
          </label>
          <label className="field-group">
            <span className="field-label">Tick Size</span>
            <input
              type="number"
              step="any"
              className="input"
              value={form.tick_size}
              onChange={(e) =>
                setForm((p) => ({ ...p, tick_size: Number.parseFloat(e.target.value || '0.01') }))
              }
            />
          </label>
          <label className="field-group">
            <span className="field-label">Contract Size</span>
            <input
              type="number"
              step="any"
              className="input"
              value={form.contract_size}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  contract_size: Number.parseFloat(e.target.value || '1'),
                }))
              }
            />
          </label>
          <label className="field-group">
            <span className="field-label">Base / Quote / Margin</span>
            <div className="actions-row" style={{ gap: 6 }}>
              <input
                type="text"
                className="input"
                aria-label="Base currency"
                value={form.base_currency}
                onChange={(e) => setForm((p) => ({ ...p, base_currency: e.target.value }))}
              />
              <input
                type="text"
                className="input"
                aria-label="Quote currency"
                value={form.quote_currency}
                onChange={(e) => setForm((p) => ({ ...p, quote_currency: e.target.value }))}
              />
              <input
                type="text"
                className="input"
                aria-label="Margin currency"
                value={form.margin_currency}
                onChange={(e) => setForm((p) => ({ ...p, margin_currency: e.target.value }))}
              />
            </div>
          </label>
          <label className="field-group">
            <span className="field-label">Broker Aliases (comma-separated)</span>
            <input
              type="text"
              className="input"
              value={aliasesInput}
              onChange={(e) => setAliasesInput(e.target.value)}
            />
          </label>
        </div>

        <div className="actions-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void handleSave()}
          >
            {editingSymbol ? 'Update Instrument' : 'Save Instrument'}
          </button>
        </div>
      </section>
    </div>
  );
}
