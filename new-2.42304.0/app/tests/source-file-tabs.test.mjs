// W12c files-tabbar: the Files strip is the shared ViewTabBar — source-file-tabs.jsx over generated/view-tabs —
// like upstream 4.16336.0. These pin the pure rows the bar renders (fileTabRows), the menu sections it hands the
// dropdown (fileTabMenuSections), and one SSR render of the strip itself.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

let server, M;
before(async () => {
  server = await createServer({ configFile: false, root: path.resolve(import.meta.dirname, '..'), plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error' });
  M = await server.ssrLoadModule('/src/source-file-tabs.jsx');
});
after(() => server?.close());

test('fileTabRows: basenames, folder detail, preview/deleted flags and cwd-relative paths', () => {
  const tabs = [
    { path: '/w/src/notes.md', unavailable: 'missing' },
    { path: '/w/b.txt', preview: true },
  ];
  const rows = M.fileTabRows(tabs, { cwd: '/w', previewTabs: true });
  assert.deepEqual(rows.map((row) => row.id), ['/w/src/notes.md', '/w/b.txt']);
  assert.deepEqual(rows.map((row) => row.label), ['notes.md', 'b.txt']);
  assert.deepEqual(rows.map((row) => row.detail), ['src', undefined]);
  assert.ok(rows.every((row) => row.closable === true));
  assert.deepEqual(rows.map((row) => row.preview), [false, true]);
  assert.deepEqual(rows.map((row) => row.deleted), [true, false]);
  // The preview gate off drops the preview mark (the pane keeps the tabs, not the preview state).
  assert.deepEqual(M.fileTabRows(tabs, { cwd: '/w', previewTabs: false }).map((row) => row.preview), [false, false]);
});

test('fileTabRows: repeated basenames get the folder descriptions turnEditFolderHints computes', () => {
  const rows = M.fileTabRows([{ path: '/w/one/notes.md' }, { path: '/w/two/notes.md' }], { cwd: '/w' });
  assert.equal(rows[0].description, 'one');
  assert.equal(rows[1].description, 'two');
  assert.equal(M.fileTabRows([{ path: '/w/unique.txt' }], { cwd: '/w' })[0].description, undefined);
});

test('fileTabMenuSections: the trailing reveal item becomes its own section after the file items', () => {
  const reveal = { action: 'reveal-in-tree', label: 'Reveal in file tree' };
  const close = { action: 'close', label: 'Close file' };
  assert.deepEqual(M.fileTabMenuSections([close, { kind: 'separator' }, reveal]),
    { items: [close], extraSections: [{ key: 'reveal', items: [reveal] }] });
  assert.deepEqual(M.fileTabMenuSections([close]), { items: [close], extraSections: [] });
});

test('SourceFileTabs renders through the shared ViewTabBar with the 104px floor', () => {
  const markup = renderToStaticMarkup(React.createElement(M.SourceFileTabs, {
    tabs: [{ path: 'a.txt' }, { path: 'sub/b.txt' }], cwd: '/w', activePath: 'a.txt',
    onActivate: () => {}, onClose: () => {},
  }));
  assert.match(markup, /data-view-tab-bar=""/);
  assert.match(markup, /role="tablist" aria-label="Open files"/);
  assert.equal((markup.match(/data-vtb-id="/g) || []).length, 2);
  assert.match(markup, /min-width:104px/);
  assert.match(markup, /class="[^"]*source-view-tabs/);
});
