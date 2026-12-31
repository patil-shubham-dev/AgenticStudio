import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { computerUseCapabilities } = require('../electron/computer-use/capabilities.cjs');

test('Windows Computer Use advertises the complete native capability surface', () => {
  const result = computerUseCapabilities({ platform: 'win32', nativeAvailable: true });
  for (const capability of ['capture', 'input', 'accessibility', 'uiaActions', 'windowIdentity', 'wheel', 'drag']) assert.equal(result[capability], true, capability);
  assert.equal(result.reason, null);
});

test('Windows Computer Use fails closed when the native driver is unavailable', () => {
  const result = computerUseCapabilities({ platform: 'win32', nativeAvailable: false });
  assert.equal(result.capture, false);
  assert.equal(result.input, false);
  assert.equal(result.reason, 'win32_native_driver_required');
  assert.deepEqual(result.required, ['desktop-capture', 'SendInput', 'uia-tree', 'uia-actions']);
});
