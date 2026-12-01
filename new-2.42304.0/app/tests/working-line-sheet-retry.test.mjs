// The clay working mark's sprite sheets: a failed load retries with backoff instead of leaving the static fallback
// dot forever, and the dot itself stays visibly alive while the sheets are missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DOT_ANIMATION, DOT_KEYFRAMES, DOT_STYLE_ID, SHEET_RETRY_DELAYS, ensureDotAnimation, retrySheetLoad,
} from '../src/working-line-sheet-retry.mjs';

const app = path.resolve(import.meta.dirname, '..');

test('retrySheetLoad: attempts 1-3 schedule 500/1500/4000 ms, then the dot stays', () => {
  const warnings = [];
  const scheduled = [];
  const schedule = (fn, delay) => { scheduled.push({ fn, delay }); return delay; };
  let loads = 0;
  const load = () => { loads += 1; };
  for (const failures of [1, 2, 3]) {
    const handle = retrySheetLoad({ failures, load, warn: (message) => warnings.push(message), schedule });
    assert.equal(handle, SHEET_RETRY_DELAYS[failures - 1]);
  }
  assert.deepEqual(SHEET_RETRY_DELAYS, [500, 1500, 4000]);
  assert.deepEqual(scheduled.map((entry) => entry.delay), [500, 1500, 4000]);
  assert.match(warnings[0], /attempt 1.*500 ms/);
  assert.match(warnings[2], /attempt 3.*4000 ms/);
  // Every scheduled callback is the retry load itself, not a wrapper that swallows it.
  for (const entry of scheduled) assert.equal(entry.fn, load);
  scheduled[0].fn();
  assert.equal(loads, 1);

  const last = [];
  assert.equal(retrySheetLoad({ failures: 4, load: () => {}, warn: (message) => last.push(message), schedule }), null);
  assert.match(last[0], /unavailable.*animated dot/);
  assert.equal(scheduled.length, 3, 'no fourth attempt');
});

test('retrySheetLoad: an unmounted mark never schedules a load, and bad input is a no-op', () => {
  let called = 0;
  const schedule = () => { called += 1; };
  assert.equal(retrySheetLoad({ failures: 1, hasSubscribers: false, load: () => {}, schedule }), null);
  assert.equal(retrySheetLoad({ failures: 0, load: () => {}, schedule }), null);
  assert.equal(retrySheetLoad({ failures: 1, schedule }), null);
  assert.equal(called, 0);
});

test('ensureDotAnimation adds the keyframes once; SSR and a document without a head are no-ops', () => {
  const appended = [];
  const doc = {
    head: { appendChild: (node) => appended.push(node) },
    createElement: () => ({ id: '', textContent: '' }),
    getElementById: (id) => appended.find((node) => node.id === id) ?? null,
  };
  assert.equal(ensureDotAnimation(doc), true);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].id, DOT_STYLE_ID);
  assert.equal(appended[0].textContent, DOT_KEYFRAMES);
  assert.equal(ensureDotAnimation(doc), false, 'never adds a second style element');
  assert.equal(ensureDotAnimation(null), false);
  assert.equal(ensureDotAnimation({}), false);
  // No argument outside a browser (SSR, tests): a no-op, never a ReferenceError.
  assert.equal(ensureDotAnimation(), false);
  assert.match(DOT_ANIMATION, /^cds-working-dot /);
});

test('the generated clay mark wires the retry and the dot animation', () => {
  const text = fs.readFileSync(path.join(app, 'src/generated/working-line/activity-sprites.mjs'), 'utf8');
  assert.match(text, /import \{ retrySheetLoad, ensureDotAnimation \} from "\.\.\/\.\.\/source-working-line-adapters\.jsx";/);
  assert.match(text, /\.catch\(\(error\) => \{\n\s+w\.loading = null;\n\s+retrySheetLoad\(\{/);
  assert.match(text, /failures: \(w\.failures = \(w\.failures \?\? 0\) \+ 1\)/);
  assert.match(text, /w\.failures = 0/);
  assert.match(text, /ensureDotAnimation\(\)/);
  assert.match(text, /animation: "cds-working-dot 1\.4s ease-in-out infinite"/);
  // The old silent failure must not come back.
  assert.doesNotMatch(text, /\.catch\(\(\) => \{\n\s+w\.loading = null;\n\s+\}\)/);
});
