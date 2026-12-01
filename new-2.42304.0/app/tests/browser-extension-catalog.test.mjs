// claude-ext/service-worker.js answers tools/list with its own catalog. This runs the worker in a VM with a stub of
// the chrome APIs, then feeds the answer through the app's real validator: the two sides cannot drift silently.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { validateToolCatalog, redactToolCatalog } = require('../electron/browser/catalog.cjs');
const { EXTENSION_ID } = require('../electron/browser/protocol.cjs');
const WORKER = fileURLToPath(new URL('../../claude-ext/service-worker.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/browser-tool-catalog.json', import.meta.url));

function runWorker() {
  const sent = [];
  const listeners = [];
  const port = {
    postMessage: (message) => sent.push(message),
    onMessage: { addListener: (fn) => listeners.push(fn) },
    onDisconnect: { addListener: () => {} },
  };
  const chrome = {
    runtime: {
      id: EXTENSION_ID,
      lastError: null,
      connectNative: () => port,
      getManifest: () => ({ version: '0.1.0' }),
      onStartup: { addListener: () => {} },
      onInstalled: { addListener: () => {} },
    },
  };
  // The worker's imports are backed by browser APIs not under test here; list/catalog routing needs none of them.
  const source = fs.readFileSync(WORKER, 'utf8').replace(/^import .*;$/gm, '');
  const sandbox = {
    chrome,
    navigator: { userAgent: 'browser-extension-catalog-test' },
    console: { debug: () => {}, warn: () => {}, log: () => {} },
    setTimeout,
    clearTimeout,
    AbortController,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: WORKER });
  assert.equal(listeners.length, 1, 'the worker holds one native port listener');
  return { sent, onMessage: listeners[0] };
}

test('the extension lists exactly the tools it implements, in the app-validated shape', () => {
  const { sent, onMessage } = runWorker();
  assert.equal(sent[0].method, 'notification', 'the worker introduces itself on connect');
  assert.equal(sent[0].params.type, 'hello');

  onMessage({ method: 'tools/list', params: {}, tool_use_id: 'toolu_list' });
  const response = sent.find((message) => message.method === 'tool_response' && message.tool_use_id === 'toolu_list');
  assert.ok(response, 'tools/list is answered');
  // The catalog crosses Chrome's JSON wire, so validate the serialized form (also gives it this realm's prototypes).
  const catalog = validateToolCatalog(JSON.parse(JSON.stringify(response.params.result)));
  assert.deepEqual(catalog.names, ['ping', 'navigate', 'tabs_create', 'tabs_context', 'read_page', 'find', 'form_input', 'computer', 'javascript_tool', 'browser_batch']);
  for (const tool of catalog.tools) {
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    assert.ok(tool.description.length > 0, tool.name);
  }
  const batch = catalog.tools.find((tool) => tool.name === 'browser_batch');
  assert.deepEqual(batch.inputSchema.properties.actions.items.properties.name.enum, ['navigate', 'tabs_create', 'tabs_context', 'read_page', 'find', 'form_input', 'computer', 'javascript_tool']);
  assert.doesNotMatch(JSON.stringify(catalog), /https?:\/\//, 'descriptions carry no page URLs');

  const before = sent.length;
  onMessage({ method: 'tools/list', params: {} });
  assert.equal(sent.length, before, 'a tools/list without a tool_use_id is ignored');
});

test('the committed redacted fixture matches the extension catalog', () => {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const { sent, onMessage } = runWorker();
  onMessage({ method: 'tools/list', params: {}, tool_use_id: 'toolu_fixture' });
  const result = JSON.parse(JSON.stringify(sent.find((message) => message.tool_use_id === 'toolu_fixture').params.result));
  const redacted = redactToolCatalog(validateToolCatalog(result));
  assert.equal(fixture.redacted, true);
  assert.equal(fixture.version, 1);
  assert.match(fixture.source, /official catalog is not extractable/);
  assert.equal(fixture.count, redacted.count);
  assert.deepEqual(fixture.names, [...redacted.names]);
  assert.deepEqual(fixture.tools, redacted.tools);
  assert.equal(JSON.stringify(fixture).includes('http'), false, 'no URLs or descriptions survive redaction');
});
