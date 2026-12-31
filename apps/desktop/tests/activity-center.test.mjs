// Unified activity center: pure view-model, accessibility contrast audit and
// activity store behavior (redaction, filtering, persistence-free quarantine).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  ACTIVITY_STATUSES,
  ACTIVITY_SURFACES,
  DEFAULT_FILTERS,
  activityChipCounts,
  analyticsHighlights,
  eventTone,
  filterActivityEvents,
  formatDuration,
  normalizeEvent,
  normalizeSnapshot,
  nextFocusableIndex,
  surfaceLabel,
  statusLabel,
  buildActivityReport,
} from '../src/activity-center-model.mjs';
import {
  HIGH_CONTRAST_PALETTE,
  auditHighContrastPalette,
  contrastRatio,
  evaluateContrastPair,
  normalizeHexColor,
  statusCue,
  WCAG_AA_NORMAL,
} from '../src/visual-accessibility-model.mjs';

const require = createRequire(import.meta.url);
const {
  createActivityCenterStore,
  activityEventsFromPreviewState,
  normalizeActivityEvent,
  previewReceiptToActivity,
} = require('../electron/activity-center-store.cjs');

test('activity model exposes stable surfaces and statuses', () => {
  assert.deepEqual([...ACTIVITY_SURFACES], ['all', 'browser', 'computer', 'workflow', 'system']);
  assert.ok(ACTIVITY_STATUSES.includes('waiting_user'));
  assert.deepEqual({ ...DEFAULT_FILTERS }, { surface: 'all', status: 'all', query: '' });
  assert.equal(surfaceLabel('computer'), 'Computer');
  assert.equal(statusLabel('waiting_user'), 'Waiting for you');
});

test('normalizeEvent defaults malformed events into a safe system record', () => {
  const event = normalizeEvent({ id: 7, surface: 'all', status: 'bogus', summary: 'Hello' });
  assert.equal(event.id, '7');
  assert.equal(event.surface, 'system');
  assert.equal(event.status, 'completed');
  assert.equal(event.summary, 'Hello');
  assert.equal(event.verified, false);
  assert.equal(normalizeEvent(null), null);
});

test('filters compose surface, status and free-text query', () => {
  const events = [
    normalizeEvent({ id: 'a', surface: 'browser', status: 'completed', summary: 'Clicked Sign in', url: 'https://example.com/login', verified: true }),
    normalizeEvent({ id: 'b', surface: 'computer', status: 'blocked', summary: 'Secure prompt', app: 'EXCEL.EXE', reason: 'needs user' }),
    normalizeEvent({ id: 'c', surface: 'browser', status: 'waiting_user', summary: 'Takeover', target: 'Takeover banner' }),
    normalizeEvent({ id: 'd', surface: 'workflow', status: 'failed', summary: 'Replay stopped', reason: 'selector changed' }),
  ];
  assert.deepEqual(filterActivityEvents(events, { surface: 'browser' }).map((e) => e.id), ['a', 'c']);
  assert.deepEqual(filterActivityEvents(events, { status: 'blocked' }).map((e) => e.id), ['b']);
  assert.deepEqual(filterActivityEvents(events, { query: 'takeover' }).map((e) => e.id), ['c']);
  assert.deepEqual(filterActivityEvents(events, { surface: 'browser', query: 'sign in' }).map((e) => e.id), ['a']);
  assert.deepEqual(filterActivityEvents(events, { surface: 'computer', status: 'failed' }), []);
  assert.deepEqual(filterActivityEvents(null, {}), []);
  // Non-mutating: input order and length are preserved.
  assert.equal(events.length, 4);
});

test('snapshot counts normalized surfaces and statuses', () => {
  const snapshot = normalizeSnapshot({
    generatedAt: 1700000000000,
    events: [
      { id: '1', surface: 'browser', status: 'completed', verified: true },
      { id: '2', surface: 'browser', status: 'failed' },
      { id: '3', surface: 'computer', status: 'waiting_user' },
    ],
    counts: { total: 3, browser: 2, computer: 1, failed: 1 },
    recoveredFromCorruption: true,
  });
  assert.equal(snapshot.events.length, 3);
  assert.equal(snapshot.counts.total, 3);
  assert.equal(snapshot.counts.browser, 2);
  assert.equal(snapshot.counts.failed, 1);
  assert.equal(snapshot.recoveredFromCorruption, true);
  assert.equal(activityChipCounts(snapshot)[0].count, 3);
  const report = buildActivityReport(snapshot);
  assert.equal(report.visibleCount, 3);
  assert.equal(report.totals.total, 3);
});

test('event tones and status cues carry non-color labels', () => {
  assert.equal(eventTone({ status: 'failed' }), 'danger');
  assert.equal(eventTone({ status: 'blocked' }), 'warning');
  assert.equal(eventTone({ status: 'running' }), 'active');
  assert.equal(eventTone({ status: 'completed', verified: true }), 'success');
  for (const tone of ['success', 'danger', 'warning', 'active', 'neutral', 'muted']) {
    const cue = statusCue(tone);
    assert.ok(cue.glyph.length > 0, `${tone} needs an icon glyph`);
    assert.ok(cue.label.length > 0, `${tone} needs a text label`);
  }
});

test('analytics highlights consume canonical latency.p50/p95 and legacy fallbacks', () => {
  const canonical = analyticsHighlights({
    summary: { total: 8, successRate: 0.75, unsafeActionCount: 1, recoveryRate: 0.5, latency: { p50: 1200, p95: 2400 } },
  });
  const byId = Object.fromEntries(canonical.map((item) => [item.id, item.value]));
  assert.equal(byId.total, '8');
  assert.equal(byId.success, '75.0%');
  assert.equal(byId.unsafe, '1');
  assert.equal(byId.recovery, '50.0%');
  assert.equal(byId.p50, '1.2 s');
  assert.equal(byId.p95, '2.4 s');

  const legacy = analyticsHighlights({ summary: { total: 2, successRate: 1, latencyMs: { p50: 400, p95: 1500 } } });
  const legacyById = Object.fromEntries(legacy.map((item) => [item.id, item.value]));
  assert.equal(legacyById.p50, '400 ms');
  assert.equal(legacyById.p95, '1.5 s');

  assert.equal(formatDuration(500), '500 ms');
  assert.equal(formatDuration(1500), '1.5 s');
  assert.equal(formatDuration(65000), '1m 5s');
});

test('keyboard navigation helper wraps and supports Home/End', () => {
  assert.equal(nextFocusableIndex(0, 3, 'ArrowDown'), 1);
  assert.equal(nextFocusableIndex(2, 3, 'ArrowDown'), 0);
  assert.equal(nextFocusableIndex(0, 3, 'ArrowUp'), 2);
  assert.equal(nextFocusableIndex(1, 3, 'Home'), 0);
  assert.equal(nextFocusableIndex(1, 3, 'End'), 2);
  assert.equal(nextFocusableIndex(0, 0, 'ArrowDown'), -1);
});

test('high-contrast palette meets WCAG AA on every documented pair', () => {
  const audit = auditHighContrastPalette();
  assert.equal(audit.ok, true, `contrast failures: ${JSON.stringify(audit.failures)}`);
  assert.equal(audit.results.length, 20);
  for (const result of audit.results) {
    assert.ok(result.ratio >= WCAG_AA_NORMAL, `${result.mode} ${result.foreground}/${result.background} = ${result.ratio}`);
  }
  assert.equal(auditHighContrastPalette(HIGH_CONTRAST_PALETTE).ok, true);
  // A deliberately low-contrast palette must fail the same audit.
  const broken = auditHighContrastPalette({ light: { ...HIGH_CONTRAST_PALETTE.light, textMuted: '#cccccc' }, dark: HIGH_CONTRAST_PALETTE.dark });
  assert.equal(broken.ok, false);
  assert.ok(broken.failures.length > 0);
});

test('contrast math matches WCAG reference values and rejects malformed colors', () => {
  assert.equal(normalizeHexColor('#fff'), '#ffffff');
  assert.equal(normalizeHexColor('nope'), null);
  assert.equal(Math.round(contrastRatio('#000000', '#ffffff')), 21);
  assert.equal(evaluateContrastPair('#777777', '#ffffff').valid, true);
  assert.equal(evaluateContrastPair('rgb(0,0,0)', '#fff').valid, false);
});

test('activity store records, deduplicates by id, filters and enforces limits', () => {
  let clock = 1000;
  const store = createActivityCenterStore({ maxEvents: 3, now: () => (clock += 10) });
  const seen = [];
  const unsubscribe = store.subscribe((snapshot) => seen.push(snapshot.events.length));
  store.record({ id: 'a', surface: 'browser', status: 'running', summary: 'Navigate', at: 100 });
  store.record({ id: 'a', surface: 'browser', status: 'completed', summary: 'Navigate', at: 200, verified: true });
  store.record({ id: 'b', surface: 'computer', status: 'blocked', summary: 'Secure prompt', at: 300 });
  store.record({ id: 'c', surface: 'workflow', status: 'failed', summary: 'Replay', at: 400 });
  store.record({ id: 'd', surface: 'system', status: 'completed', summary: 'Policy saved', at: 500 });
  assert.equal(store.size, 3);
  const ids = store.list().map((event) => event.id);
  assert.deepEqual(ids, ['d', 'c', 'b']);
  assert.equal(store.list({ surface: 'computer' }).length, 1);
  assert.equal(store.list({ query: 'secure' })[0].id, 'b');
  const snap = store.snapshot({ surface: 'workflow' });
  assert.equal(snap.filtered, true);
  assert.equal(snap.events.length, 1);
  assert.equal(snap.counts.total, 3);
  assert.ok(seen.length >= 5);
  unsubscribe();
  store.clear();
  assert.equal(store.size, 0);
});

test('activity store ingests browser receipts and takeover events, redacting secrets', () => {
  const events = activityEventsFromPreviewState('session-1', {
    activeTabId: 'tab-1',
    actionReceipts: [
      { id: 'r1', at: 10, kind: 'click', summary: 'Clicked', url: 'https://example.com/?token=abc', verified: true, durationMs: 42 },
      { id: 'r2', at: 20, kind: 'type', summary: 'Typed', failed: true, reason: 'Element not found' },
    ],
    takeover: { id: 't1', at: 30, status: 'user_control', automatic: true, url: 'https://example.com', reason: 'user input' },
  });
  assert.equal(events.length, 3);
  assert.equal(events[0].surface, 'browser');
  assert.equal(events[0].verified, true);
  assert.equal(events[1].status, 'failed');
  assert.equal(events[2].kind, 'takeover');
  assert.equal(events[2].summary, 'Automatic browser takeover');
  assert.equal(events[2].status, 'waiting_user');

  const redacted = normalizeActivityEvent({ id: 'secret', surface: 'browser', summary: 'api_key=supersecret123', meta: { password: 'hunter2', safe: 'ok' } });
  assert.ok(!JSON.stringify(redacted).includes('supersecret123'));
  assert.ok(!JSON.stringify(redacted).includes('hunter2'));
  assert.equal(redacted.meta.safe, 'ok');
  assert.equal(previewReceiptToActivity('s', null), null);
});

test('a11y source files encode high-contrast, forced-colors and reduced-motion rules', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const css = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'activity-center.css'), 'utf8');
  assert.match(css, /html\[data-high-contrast="true"\]/);
  assert.match(css, /@media \(forced-colors: active\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  const settingsCss = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'source-settings.css'), 'utf8');
  assert.match(settingsCss, /html\[data-high-contrast="true"\]/);
  assert.match(settingsCss, /@media \(forced-colors: active\)/);
});
