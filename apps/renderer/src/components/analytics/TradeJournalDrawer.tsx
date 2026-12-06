import {
  BookOpen,
  Camera,
  Eye,
  Pencil,
  Plus,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  KandelaDesktopBridge,
  JournalTagSuggestionsResponse,
  PositionSchema,
  TradeJournalEntry,
} from '@kandeladesk/shared-types';
import type { KandelaApiClient } from '../../api/client';
import { formatMoney } from '../../trading/decimalMath';
import { formatUtcInTimeZone } from '../../utils/timezone';
import { MarkdownLitePreview } from './MarkdownLitePreview';

const EMOTION_PRESETS: readonly string[] = [
  'Calm',
  'Focused',
  'Confident',
  'Hesitant',
  'Anxious',
  'FOMO',
  'Revenge',
];

export interface TradeJournalDrawerProps {
  sessionId: string;
  positionId: string;
  trade?: PositionSchema | null;
  currency?: string;
  displayTimezone: string;
  initialEntry?: TradeJournalEntry | null;
  mistakesChecklist: readonly string[];
  suggestions: JournalTagSuggestionsResponse;
  apiClient: KandelaApiClient;
  bridge?: KandelaDesktopBridge;
  onCaptureChartRect?: () => Promise<{
    ok: boolean;
    imageBase64?: string;
    mime?: 'image/png' | 'image/webp';
    width?: number;
    height?: number;
    error?: string;
  }>;
  hiddenForCapture?: boolean;
  onSaved: (entry: TradeJournalEntry) => void;
  onDeleted?: (positionId: string) => void;
  onClose: () => void;
}

export function TradeJournalDrawer({
  sessionId,
  positionId,
  trade,
  currency = 'USD',
  displayTimezone,
  initialEntry,
  mistakesChecklist,
  suggestions,
  apiClient,
  bridge,
  onCaptureChartRect,
  hiddenForCapture = false,
  onSaved,
  onDeleted,
  onClose,
}: TradeJournalDrawerProps) {
  const datalistTagsId = useId();
  const datalistSetupsId = useId();

  const [entry, setEntry] = useState<TradeJournalEntry | null>(initialEntry ?? null);
  const [note, setNote] = useState(initialEntry?.note ?? '');
  const [tags, setTags] = useState<string[]>(initialEntry?.tags ?? []);
  const [tagDraft, setTagDraft] = useState('');
  const [emotion, setEmotion] = useState(initialEntry?.emotion ?? '');
  const [rating, setRating] = useState<number | null>(initialEntry?.confidence_rating ?? null);
  const [setupLabel, setSetupLabel] = useState(initialEntry?.setup_label ?? '');
  const [mistakes, setMistakes] = useState<string[]>(initialEntry?.mistakes ?? []);
  const [previewMode, setPreviewMode] = useState(false);

  const [shotThumbs, setShotThumbs] = useState<Record<string, string>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [busySave, setBusySave] = useState(false);
  const [busyShot, setBusyShot] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const syncedPosRef = useRef<string | null>(positionId);
  const isDirtyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      const switchedPos = syncedPosRef.current !== positionId;
      syncedPosRef.current = positionId;
      setEntry(initialEntry ?? null);
      if (switchedPos || !isDirtyRef.current) {
        isDirtyRef.current = false;
        setNote(initialEntry?.note ?? '');
        setTags(initialEntry?.tags ?? []);
        setEmotion(initialEntry?.emotion ?? '');
        setRating(initialEntry?.confidence_rating ?? null);
        setSetupLabel(initialEntry?.setup_label ?? '');
        setMistakes(initialEntry?.mistakes ?? []);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialEntry, positionId]);

  useEffect(() => {
    const shots = entry?.screenshots ?? [];
    if (shots.length === 0) return;
    let cancelled = false;
    for (const s of shots) {
      if (shotThumbs[s.id]) continue;
      void apiClient
        .fetchScreenshotDataUrl(sessionId, positionId, s.id)
        .then((url) => {
          if (!cancelled) {
            setShotThumbs((prev) => ({ ...prev, [s.id]: url }));
          }
        })
        .catch(() => {
          // ignore stale thumbnail fetch errors
        });
    }
    return () => {
      cancelled = true;
    };
  }, [apiClient, entry?.screenshots, positionId, sessionId, shotThumbs]);

  const checklistOptions = useMemo(() => {
    const merged = new Set<string>(mistakesChecklist);
    mistakes.forEach((m) => merged.add(m));
    return Array.from(merged);
  }, [mistakesChecklist, mistakes]);

  const addTag = () => {
    const cleaned = tagDraft.trim();
    if (!cleaned) return;
    isDirtyRef.current = true;
    if (!tags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      setTags((prev) => [...prev, cleaned]);
    }
    setTagDraft('');
  };

  const toggleMistake = (item: string) => {
    isDirtyRef.current = true;
    setMistakes((prev) =>
      prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item],
    );
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setBusySave(true);
    setError(null);
    try {
      const saved = await apiClient.upsertTradeJournal(sessionId, positionId, {
        note,
        tags,
        emotion,
        confidence_rating: rating,
        clear_rating: rating === null,
        setup_label: setupLabel,
        mistakes,
      });
      setEntry(saved);
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save trade journal.');
    } finally {
      setBusySave(false);
    }
  };

  const handleCaptureScreenshot = async () => {
    if (!onCaptureChartRect && typeof bridge?.captureChartPage !== 'function') {
      setError('Chart screenshot capture is only available in the desktop app with chart open.');
      return;
    }
    setBusyShot(true);
    setError(null);
    try {
      const capFn = bridge?.captureChartPage;
      const captured = onCaptureChartRect
        ? await onCaptureChartRect()
        : capFn
          ? await capFn()
          : { ok: false, error: 'Chart screenshot capture is unavailable.' };
      if (!captured.ok || !captured.imageBase64) {
        setError(captured.error ?? 'Chart screenshot capture failed.');
        return;
      }
      const updated = await apiClient.uploadTradeScreenshot(sessionId, positionId, {
        image_base64: captured.imageBase64,
        mime: captured.mime ?? 'image/png',
        width: captured.width,
        height: captured.height,
        caption: `${trade ? `${trade.side.toUpperCase()} @ ${trade.open_price}` : positionId}`,
      });
      setEntry(updated);
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload screenshot.');
    } finally {
      setBusyShot(false);
    }
  };

  const handleDeleteScreenshot = async (shotId: string) => {
    setBusyShot(true);
    setError(null);
    try {
      const updated = await apiClient.deleteTradeScreenshot(sessionId, positionId, shotId);
      setEntry(updated);
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete screenshot.');
    } finally {
      setBusyShot(false);
    }
  };

  const handleDeleteEntry = async () => {
    setBusySave(true);
    setError(null);
    try {
      await apiClient.deleteTradeJournal(sessionId, positionId);
      onDeleted?.(positionId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete journal entry.');
    } finally {
      setBusySave(false);
    }
  };

  const canCapture = Boolean(onCaptureChartRect || bridge?.captureChartPage);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Trade Journal ${positionId}`}
      style={hiddenForCapture ? { visibility: 'hidden', pointerEvents: 'none' } : undefined}
    >
      <div className="modal-card modal-card-lg journal-drawer-card">
        <div className="modal-header">
          <div className="modal-title-row">
            <BookOpen size={16} aria-hidden="true" />
            <h2>Trade Journal — {positionId}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close journal">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {trade && (
          <div className="journal-trade-strip tabular">
            <span className={`badge ${trade.side === 'buy' ? 'badge-ok' : 'badge-danger'}`}>
              {trade.side.toUpperCase()} {trade.initial_volume} lots
            </span>
            <span>
              Entry: <strong>{trade.open_price}</strong> (
              {formatUtcInTimeZone(trade.open_time, displayTimezone, { includeSeconds: false })})
            </span>
            {trade.close_price && (
              <span>
                Exit: <strong>{trade.close_price}</strong> ({trade.close_reason ?? 'manual'})
              </span>
            )}
            <span
              className={
                Number(trade.net_realized_pnl) >= 0 ? 'pnl-pos' : 'pnl-neg'
              }
            >
              Net: {formatMoney(trade.net_realized_pnl, currency, { signed: true })}
              {trade.r_multiple ? ` (${trade.r_multiple}R)` : ''}
            </span>
          </div>
        )}

        <form onSubmit={(e) => void handleSave(e)} className="modal-body form-stack">
          <div className="form-grid-2">
            <label className="field-label">
              <span>Setup / Pattern</span>
              <input
                type="text"
                className="text-input"
                list={datalistSetupsId}
                value={setupLabel}
                onChange={(e) => {
                  isDirtyRef.current = true;
                  setSetupLabel(e.target.value);
                }}
                placeholder="e.g. London Breakout, VWAP Pullback"
              />
              <datalist id={datalistSetupsId}>
                {(suggestions.setups ?? []).map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>

            <label className="field-label">
              <span>Emotion</span>
              <select
                className="select-input"
                value={emotion}
                onChange={(e) => {
                  isDirtyRef.current = true;
                  setEmotion(e.target.value);
                }}
              >
                <option value="">Select emotion...</option>
                {EMOTION_PRESETS.map((em) => (
                  <option key={em} value={em}>
                    {em}
                  </option>
                ))}
                {(suggestions.emotions ?? [])
                  .filter((em) => !EMOTION_PRESETS.includes(em))
                  .map((em) => (
                    <option key={em} value={em}>
                      {em}
                    </option>
                  ))}
              </select>
            </label>
          </div>

          <div className="journal-rating-tags-row">
            <div className="field-label">
              <span>Confidence Rating</span>
              <div className="star-rating-row" role="group" aria-label="Confidence rating">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    className={`icon-btn star-btn ${(rating ?? 0) >= star ? 'active' : ''}`}
                    aria-label={`Rate ${star} out of 5`}
                    onClick={() => {
                      isDirtyRef.current = true;
                      setRating((prev) => (prev === star ? null : star));
                    }}
                  >
                    <Star
                      size={16}
                      fill={(rating ?? 0) >= star ? 'currentColor' : 'none'}
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </div>

            <div className="field-label" style={{ flex: 1 }}>
              <span>Tags</span>
              <div className="tag-input-row">
                <input
                  type="text"
                  className="text-input"
                  list={datalistTagsId}
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                  placeholder="Add tag + Enter"
                />
                <datalist id={datalistTagsId}>
                  {(suggestions.tags ?? []).map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
                <button type="button" className="btn btn-sm" onClick={addTag}>
                  <Plus size={13} aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>
              {tags.length > 0 && (
                <div className="journal-tags-chips">
                  {tags.map((t) => (
                    <span key={t} className="session-tag journal-tag-chip">
                      #{t}
                      <button
                        type="button"
                        className="chip-x"
                        aria-label={`Remove tag ${t}`}
                        onClick={() => {
                          isDirtyRef.current = true;
                          setTags((prev) => prev.filter((x) => x !== t));
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {checklistOptions.length > 0 && (
            <div className="field-label">
              <span>Mistakes Checklist</span>
              <div className="mistakes-chip-grid">
                {checklistOptions.map((item) => {
                  const checked = mistakes.includes(item);
                  return (
                    <label
                      key={item}
                      className={`mistake-toggle-chip ${checked ? 'checked' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleMistake(item)}
                      />
                      <span>{item}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="field-label">
            <div className="journal-note-header">
              <span>Trade Note (Markdown-lite: **bold**, *italic*, `code`, - list)</span>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setPreviewMode((p) => !p)}
              >
                {previewMode ? <Pencil size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
                <span>{previewMode ? 'Edit' : 'Preview'}</span>
              </button>
            </div>
            {previewMode ? (
              <div className="journal-preview-box">
                <MarkdownLitePreview content={note} />
              </div>
            ) : (
              <textarea
                className="text-input journal-textarea"
                rows={4}
                value={note}
                onChange={(e) => {
                  isDirtyRef.current = true;
                  setNote(e.target.value);
                }}
                placeholder="Document entry thesis, execution discipline, context, and takeaways..."
              />
            )}
          </div>

          <div className="field-label">
            <div className="journal-note-header">
              <span>Chart Screenshots ({(entry?.screenshots ?? []).length})</span>
              {canCapture && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busyShot}
                  onClick={() => void handleCaptureScreenshot()}
                >
                  <Camera size={14} aria-hidden="true" />
                  <span>{busyShot ? 'Capturing...' : 'Capture Chart'}</span>
                </button>
              )}
            </div>
            {(entry?.screenshots ?? []).length > 0 ? (
              <div className="screenshot-thumb-grid">
                {(entry?.screenshots ?? []).map((shot) => {
                  const url = shotThumbs[shot.id];
                  return (
                    <div key={shot.id} className="screenshot-thumb-card">
                      {url ? (
                        <button
                          type="button"
                          className="screenshot-thumb-btn"
                          onClick={() => setLightboxUrl(url)}
                          title="Click to enlarge"
                        >
                          <img src={url} alt={shot.caption || shot.filename} />
                        </button>
                      ) : (
                        <div className="screenshot-thumb-loading">Loading...</div>
                      )}
                      <div className="screenshot-thumb-foot">
                        <span className="truncate">{shot.caption || shot.filename}</span>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Delete screenshot ${shot.filename}`}
                          disabled={busyShot}
                          onClick={() => void handleDeleteScreenshot(shot.id)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="muted-copy">No screenshots captured for this trade yet.</div>
            )}
          </div>

          {error && <div className="banner banner-error">{error}</div>}

          <div className="modal-footer">
            {entry && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={busySave}
                onClick={() => void handleDeleteEntry()}
                style={{ marginRight: 'auto' }}
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>Delete Note</span>
              </button>
            )}
            <button type="button" className="btn" onClick={onClose} disabled={busySave}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busySave}>
              {busySave ? 'Saving...' : 'Save Journal'}
            </button>
          </div>
        </form>
      </div>

      {lightboxUrl && (
        <div
          className="modal-backdrop screenshot-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Screenshot Preview"
          onClick={() => setLightboxUrl(null)}
        >
          <div className="lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="icon-btn lightbox-close"
              aria-label="Close preview"
              onClick={() => setLightboxUrl(null)}
            >
              <X size={18} aria-hidden="true" />
            </button>
            <img src={lightboxUrl} alt="Full chart screenshot" />
          </div>
        </div>
      )}
    </div>
  );
}
