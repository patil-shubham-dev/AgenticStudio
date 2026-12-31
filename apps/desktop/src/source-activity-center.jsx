import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ACTIVITY_STATUSES,
  ACTIVITY_SURFACES,
  DEFAULT_FILTERS,
  activityChipCounts,
  analyticsHighlights,
  eventTone,
  filterActivityEvents,
  formatActivityTime,
  formatDuration,
  normalizeSnapshot,
  statusLabel,
  surfaceLabel,
} from './activity-center-model.mjs';
import { statusCue } from './visual-accessibility-model.mjs';
import './activity-center.css';

const EXPORT_TYPES = {
  json: 'application/json;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
};

function eventDetail(event) {
  const parts = [];
  if (event.target) parts.push(event.target);
  if (event.app) parts.push(event.app);
  if (event.reason) parts.push(event.reason);
  return parts.join(' · ');
}

/**
 * Unified Browser / Computer activity center. Shows one redacted, merged
 * timeline over Browser receipts/takeovers, Computer Use, workflows and system
 * events, with filters, WCAG-AA contrast, keyboard navigation and audit export.
 */
export function SourceActivityCenter({ open, onClose, call, initialSnapshot = null }) {
  const [snapshot, setSnapshot] = useState(() => normalizeSnapshot(initialSnapshot));
  const [analytics, setAnalytics] = useState(null);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const listRef = useRef(null);
  const openerRef = useRef(null);

  const refresh = useCallback(async () => {
    if (typeof call !== 'function') return;
    setLoading(true);
    try {
      const [activity, metrics] = await Promise.all([
        call('activity-center-snapshot', { limit: 200 }),
        call('agentic-analytics-get', {}).catch(() => null),
      ]);
      setSnapshot(normalizeSnapshot(activity));
      setAnalytics(metrics && typeof metrics === 'object' ? metrics : null);
      setError('');
    } catch (reason) {
      setError(reason?.message || 'The activity center could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [call]);

  useEffect(() => {
    if (!open) return undefined;
    openerRef.current = document.activeElement;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 2500);
    return () => {
      clearInterval(timer);
      const opener = openerRef.current;
      if (opener && typeof opener.focus === 'function' && opener.isConnected) {
        try { opener.focus({ preventScroll: true }); } catch { /* opener gone */ }
      }
    };
  }, [open, refresh]);

  useEffect(() => {
    if (!open) return undefined;
    const frame = requestAnimationFrame(() => closeRef.current?.focus());
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...(dialogRef.current?.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]') ?? [])]
        .filter((element) => element.getClientRects?.().length && element.tabIndex >= 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose]);

  const visibleEvents = useMemo(
    () => filterActivityEvents(snapshot.events, filters),
    [snapshot.events, filters],
  );
  const chips = useMemo(() => activityChipCounts(snapshot), [snapshot]);
  const highlights = useMemo(() => analyticsHighlights(analytics), [analytics]);

  const exportAudit = useCallback(async (format) => {
    if (typeof call !== 'function') return;
    try {
      const result = await call('agentic-audit-export', { format, filters });
      if (!result?.ok || typeof result.content !== 'string') throw new Error(result?.error || 'Export failed.');
      const blob = new Blob([result.content], { type: EXPORT_TYPES[format] ?? EXPORT_TYPES.json });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.fileName || `agentic-audit.${format}`;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(`Exported ${result.recordCount ?? 0} redacted record(s) as ${format.toUpperCase()}.`);
    } catch (reason) {
      setError(reason?.message || 'The audit export failed.');
    }
  }, [call, filters]);

  const onListKeyDown = (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...(listRef.current?.querySelectorAll('[data-activity-row]') ?? [])];
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    let next = index;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index <= 0 ? items.length - 1 : index - 1;
    else if (event.key === 'Home') next = 0;
    else next = items.length - 1;
    event.preventDefault();
    items[next]?.focus();
  };

  if (!open) return null;

  return (
    <div className="ac-backdrop" data-open="true" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <section
        ref={dialogRef}
        className="ac-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ac-title"
        tabIndex={-1}
      >
        <header className="ac-header">
          <div>
            <h2 id="ac-title" className="ac-title">Activity center</h2>
            <p className="ac-subtitle">Browser, Computer Use and workflow receipts — redacted before display.</p>
          </div>
          <div className="ac-header-actions">
            <button type="button" className="ac-button" onClick={() => void refresh()} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
            <button type="button" className="ac-button" onClick={() => void exportAudit('json')}>Export JSON</button>
            <button type="button" className="ac-button" onClick={() => void exportAudit('csv')}>Export CSV</button>
            <button ref={closeRef} type="button" className="ac-button ac-close" aria-label="Close activity center" onClick={() => onClose?.()}>Close</button>
          </div>
        </header>

        {error && <p className="ac-error" role="alert">{error}</p>}
        {status && <p className="ac-status" role="status">{status}</p>}

        <section className="ac-summary" aria-label="Activity summary">
          <ul className="ac-counts">
            <li><span className="ac-count-value">{snapshot.counts.total}</span><span className="ac-count-label">Events</span></li>
            <li><span className="ac-count-value">{snapshot.counts.browser}</span><span className="ac-count-label">Browser</span></li>
            <li><span className="ac-count-value">{snapshot.counts.computer}</span><span className="ac-count-label">Computer</span></li>
            <li><span className="ac-count-value">{snapshot.counts.waiting_user}</span><span className="ac-count-label">Waiting for you</span></li>
            <li><span className="ac-count-value">{snapshot.counts.failed}</span><span className="ac-count-label">Failed</span></li>
          </ul>
          <ul className="ac-metrics" aria-label="Task reliability">
            {highlights.map((item) => (
              <li key={item.id}><span className="ac-metric-value">{item.value}</span><span className="ac-metric-label">{item.label}</span></li>
            ))}
          </ul>
        </section>

        <div className="ac-filters" role="group" aria-label="Filter activity">
          <div className="ac-chips" role="group" aria-label="Surface">
            {ACTIVITY_SURFACES.map((surface) => {
              const chip = chips.find((item) => item.surface === surface);
              if (surface !== 'all' && surface !== 'system' && !chip) return null;
              const count = surface === 'all' ? snapshot.counts.total
                : surface === 'system' ? snapshot.counts.system : (chip?.count ?? 0);
              const label = surface === 'all' ? 'All' : surfaceLabel(surface);
              return (
                <button
                  key={surface}
                  type="button"
                  className="ac-chip"
                  aria-pressed={filters.surface === surface}
                  onClick={() => setFilters((current) => ({ ...current, surface }))}
                >
                  {label} <span className="ac-chip-count">{count}</span>
                </button>
              );
            })}
          </div>
          <label className="ac-field">
            <span>Status</span>
            <select value={filters.status} onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))}>
              {ACTIVITY_STATUSES.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}
            </select>
          </label>
          <label className="ac-field ac-search">
            <span>Search</span>
            <input
              type="search"
              value={filters.query}
              placeholder="Tool, target, app, URL…"
              onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
            />
          </label>
        </div>

        <div className="ac-list-wrap">
          {visibleEvents.length === 0 ? (
            <p className="ac-empty" role="status">
              {snapshot.events.length === 0
                ? 'No Browser or Computer activity recorded yet. Start a browser or desktop task and its redacted receipts will appear here.'
                : 'No activity matches these filters.'}
            </p>
          ) : (
            <ul ref={listRef} className="ac-list" aria-label="Activity events" onKeyDown={onListKeyDown}>
              {visibleEvents.map((event, index) => {
                const tone = eventTone(event);
                const cue = statusCue(tone);
                return (
                  <li
                    key={event.id || `${event.at}-${index}`}
                    data-activity-row
                    data-tone={tone}
                    className="ac-row"
                    tabIndex={index === 0 ? 0 : -1}
                  >
                    <span className="ac-tone" data-tone={tone} aria-hidden="true">{cue.glyph}</span>
                    <div className="ac-row-main">
                      <div className="ac-row-head">
                        <span className="ac-kind">{event.kind}</span>
                        <span className="ac-badge">{surfaceLabel(event.surface)}</span>
                        <span className="ac-badge ac-badge-status">{statusLabel(event.status)}</span>
                        {event.verified && <span className="ac-badge ac-badge-verified">Verified</span>}
                        {event.approval !== 'none' && <span className="ac-badge">Approval: {event.approval}</span>}
                      </div>
                      <p className="ac-row-summary">{event.summary}</p>
                      {(eventDetail(event) || event.url) && (
                        <p className="ac-row-detail">{[eventDetail(event), event.url].filter(Boolean).join(' · ')}</p>
                      )}
                      <p className="ac-row-meta">
                        <span>{formatActivityTime(event.at)}</span>
                        {event.durationMs !== null && <span>{formatDuration(event.durationMs)}</span>}
                        <span className="ac-sr-only">Status: {cue.label}</span>
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <footer className="ac-footer">
          <span>{visibleEvents.length} of {snapshot.events.length} events shown</span>
          <span>Secrets, passwords and screenshot pixels are never included.</span>
        </footer>
      </section>
    </div>
  );
}

export default SourceActivityCenter;
