import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  MAX_TOOLS,
  discoverBrowserToolCatalog,
  validateToolCatalog,
  redactSchema,
  redactToolCatalog,
  captureBrowserCatalogFixture,
} = require('../electron/browser/catalog.cjs');

test('browser catalog validates official-style tools/list responses without guessing names', async () => {
  const catalog = await discoverBrowserToolCatalog({ request: async (request) => { assert.deepEqual(request, { method: 'tools/list', params: {} }); return { tools: [{ name: 'browser_navigate', inputSchema: { type: 'object' } }] }; } });
  assert.deepEqual(catalog.names, ['browser_navigate']);
  assert.equal(catalog.count, 1);
  assert.equal(catalog.nextCursor, null);
  assert.equal(catalog.pages, 1);
});

test('browser catalog preserves unknown fields from future tools', () => {
  const catalog = validateToolCatalog({ tools: [{ name: 'future_tool', description: 'x', inputSchema: { type: 'object' }, annotations: { readOnly: true }, outputSchema: { type: 'string' } }] });
  assert.deepEqual(catalog.tools[0].annotations, { readOnly: true });
  assert.deepEqual(catalog.tools[0].outputSchema, { type: 'string' });
  assert.ok(Object.isFrozen(catalog.tools[0]));
});

test('browser catalog rejects malformed, duplicate, or oversized tools', () => {
  assert.throws(() => validateToolCatalog({ tools: [{ name: 'x' }, { name: 'x' }] }), /duplicated/);
  assert.throws(() => validateToolCatalog({ tools: [{ name: '' }] }), /unsafe or missing name/);
  assert.throws(() => validateToolCatalog({ tools: [{ name: 'x y' }] }), /unsafe or missing name/);
  assert.throws(() => validateToolCatalog({ tools: [{ name: 'x', description: 'd'.repeat(32_769) }] }), /invalid description/);
  assert.throws(() => validateToolCatalog({ tools: [{ name: 'x', inputSchema: [] }] }), /invalid inputSchema/);
  assert.throws(() => validateToolCatalog({}), /no tools array/);
  assert.throws(() => validateToolCatalog({ tools: new Array(MAX_TOOLS + 1).fill(0).map((_, index) => ({ name: `tool_${index}` })) }), /too many tools/);
  assert.throws(() => validateToolCatalog({ tools: [], nextCursor: 'c'.repeat(513) }), /nextCursor is invalid/);
  assert.throws(() => validateToolCatalog({ tools: [], nextCursor: 7 }), /nextCursor is invalid/);
});

test('browser catalog pages with cursor, refusing duplicates, loops, and runaway pages', async () => {
  const pages = [
    { tools: [{ name: 'one' }], nextCursor: 'p2' },
    { tools: [{ name: 'two' }], nextCursor: 'p3' },
    { tools: [{ name: 'three' }] },
  ];
  const requests = [];
  const catalog = await discoverBrowserToolCatalog({ request: async (request) => { requests.push(request); return pages[requests.length - 1]; } });
  assert.deepEqual(catalog.names, ['one', 'two', 'three']);
  assert.deepEqual(requests, [
    { method: 'tools/list', params: {} },
    { method: 'tools/list', params: { cursor: 'p2' } },
    { method: 'tools/list', params: { cursor: 'p3' } },
  ]);
  await assert.rejects(discoverBrowserToolCatalog({ request: async () => ({ tools: [], nextCursor: 'p2' }), maxPages: 2 }), /repeated a cursor/);
  await assert.rejects(discoverBrowserToolCatalog({ request: async (request) => ({ tools: [], nextCursor: request.params.cursor === 'a' ? 'b' : 'a' }), maxPages: 2 }), /did not finish within 2 pages/);
  await assert.rejects(discoverBrowserToolCatalog({ request: async () => ({ tools: [{ name: 'x' }], nextCursor: 'n' }) }), /duplicated across pages/);
});

test('browser catalog redaction keeps structure but drops page-derived text, enums, and examples', () => {
  const schema = {
    type: 'object',
    description: 'Search a bank account page',
    properties: {
      query: { type: 'string', description: 'account 1234', enum: ['secret'], default: 'x', format: 'uri', examples: ['https://bank.test/'] },
      tags: { type: 'array', items: { type: 'string' }, minItems: 1 },
      mode: { anyOf: [{ type: 'string' }, { type: 'number' }] },
    },
    required: ['query'],
    additionalProperties: false,
    title: 'Page title',
  };
  assert.deepEqual(redactSchema(schema), {
    type: 'object',
    properties: {
      query: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' }, minItems: 1 },
      mode: { anyOf: [{ type: 'string' }, { type: 'number' }] },
    },
    required: ['query'],
    additionalProperties: false,
  });
  assert.equal(redactSchema(null), null);
});

test('browser catalog fixture is redacted and records its source', async () => {
  const fixture = await captureBrowserCatalogFixture({
    request: async () => ({ tools: [{ name: 'navigate', description: 'Open https://bank.test/?token=secret', inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'bank.test', default: 'https://bank.test/' } } } }] }),
    now: () => new Date('2026-01-02T03:04:05.000Z'),
  });
  assert.equal(fixture.redacted, true);
  assert.equal(fixture.source, 'live tools/list');
  assert.equal(fixture.capturedAt, '2026-01-02T03:04:05.000Z');
  assert.deepEqual(fixture.names, ['navigate']);
  assert.equal(fixture.tools[0].description, '');
  assert.deepEqual(fixture.tools[0].inputSchema, { type: 'object', properties: { url: { type: 'string' } } });
  const text = JSON.stringify(fixture);
  for (const secret of ['bank.test', 'secret', 'token']) assert.equal(text.includes(secret), false, secret);
});

test('browser catalog redaction needs a validated catalog', () => {
  const catalog = validateToolCatalog({ tools: [{ name: 'x' }] });
  assert.deepEqual(redactToolCatalog(catalog).tools, [{ name: 'x', description: '', inputSchema: null }]);
  assert.throws(() => redactToolCatalog({ tools: 'nope' }), /validated browser catalog/);
});
