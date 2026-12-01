import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeMessage, compatibilityResponse, describeMessage } = require('../electron/browser/compat.cjs');

test('browser compatibility normalizes tool id and argument aliases', () => {
  assert.deepEqual(normalizeMessage({ type: 'execute_tool', toolUseId: 'u1', params: { name: 'tabs', arguments: { limit: 2 } } }), {
    method: 'execute_tool', tool_use_id: 'u1', params: { name: 'tabs', arguments: { limit: 2 }, args: { limit: 2 } },
  });
  assert.deepEqual(normalizeMessage({ method: 'tools/list', id: 'u2' }), { method: 'tools/list', params: {}, tool_use_id: 'u2' });
});

test('browser compatibility rejects unknown or malformed messages', () => {
  assert.equal(normalizeMessage({ method: 'unknown' }), null);
  assert.throws(() => compatibilityResponse({ method: 'unknown' }), /Unsupported/);
  assert.throws(() => compatibilityResponse({ method: 'execute_tool', params: {} }), /safe params\.name/);
  assert.throws(() => compatibilityResponse({ method: 'execute_tool', params: { name: 'navigate', args: [] } }), /args must be an object/);
  assert.throws(() => compatibilityResponse({ method: 'tool_response', params: { result: 1 } }), /needs a tool_use_id/);
  assert.throws(() => compatibilityResponse({ method: 'cancel_tool', params: {} }), /needs a tool_use_id/);
  assert.throws(() => compatibilityResponse({ method: 'execute_tool', params: { name: 'navigate' }, tool_use_id: 'a'.repeat(201) }), /invalid tool_use_id/);
  assert.throws(() => compatibilityResponse({ method: 'notification', params: { type: 'has space' } }), /params\.type is invalid/);
  assert.throws(() => compatibilityResponse({ method: 'permission_request', params: { type: 'x'.repeat(65) } }), /params\.type is invalid/);
});

test('browser compatibility blocks prototype pollution and pathological trees', () => {
  const polluted = JSON.parse('{"method":"execute_tool","params":{"name":"navigate","args":{"__proto__":{"polluted":true}}}}');
  assert.throws(() => normalizeMessage(polluted), /forbidden key: __proto__/);
  assert.equal({}.polluted, undefined, 'nothing was written to Object.prototype');
  const deep = { method: 'execute_tool', params: { name: 'navigate', args: {} } };
  let cursor = deep.params.args;
  for (let depth = 0; depth < 20; depth++) cursor = cursor.next = {};
  assert.throws(() => normalizeMessage(deep), /nested too deeply/);
  const wide = { method: 'notification', params: { type: 'hello', items: new Array(20_001).fill(0) } };
  assert.throws(() => normalizeMessage(wide), /too complex/);
});

test('browser compatibility refuses dangerous tool names', () => {
  for (const name of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', '1navigate', 'nav igation', 'x'.repeat(65)]) {
    assert.throws(() => normalizeMessage({ method: 'execute_tool', params: { name } }), /safe params\.name/, name);
  }
  assert.equal(normalizeMessage({ method: 'execute_tool', params: { name: 'browser_batch' } }).params.name, 'browser_batch');
});

test('browser compatibility normalizes error codes and keeps extra data', () => {
  assert.deepEqual(normalizeMessage({
    method: 'tool_response',
    tool_use_id: 'toolu_1',
    params: { error: { code: 'bad code!', message: 'nope', host: 'a.test' } },
  }), {
    method: 'tool_response',
    tool_use_id: 'toolu_1',
    params: { error: { code: 'tool_error', message: 'nope', data: { host: 'a.test' } } },
  });
  assert.deepEqual(normalizeMessage({ method: 'tool_response', tool_use_id: 'toolu_2', params: { error: { code: 'stale_ref' } } }).params.error, { code: 'stale_ref' });
  assert.throws(() => normalizeMessage({ method: 'tool_response', tool_use_id: 'toolu_3', params: { error: 'nope' } }), /params\.error must be an object/);
});

test('browser compatibility logs methods and ids but never params', () => {
  const line = describeMessage({ method: 'execute_tool', params: { name: 'navigate', args: { url: 'https://bank.test/?token=secret', text: 'account 1234' } }, tool_use_id: 'toolu_1' });
  assert.equal(line, 'execute_tool navigate [toolu_1]');
  for (const secret of ['bank.test', 'secret', 'account', '1234']) assert.equal(line.includes(secret), false, secret);
  assert.equal(describeMessage({ method: 'notification', params: { type: 'tab_changed', url: 'https://bank.test/' }, tool_use_id: null }), 'notification tab_changed');
  assert.equal(describeMessage({ method: 'tool_response', params: { error: { code: 'stale_ref', message: 'ref_3 is gone' } }, tool_use_id: 'toolu_2' }), 'tool_response error stale_ref [toolu_2]');
  assert.equal(describeMessage({ method: 'execute_tool', params: { name: 'not a name' }, tool_use_id: 'bad id' }), 'execute_tool');
});
