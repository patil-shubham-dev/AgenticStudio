import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { computerUseCapabilities } = require('../electron/computer-use/capabilities.cjs');

test('Windows computer-use reports required native capabilities instead of pretending to work', () => {
  const result = computerUseCapabilities({ platform: 'win32' });
  assert.equal(result.capture, false);
  assert.equal(result.uiaActions, false);
  assert.equal(result.reason, 'win32_native_driver_required');
  assert.deepEqual(result.required, ['desktop-capture', 'SendInput', 'uia-tree', 'uia-actions']);
});

test('Windows native capture/input reports the verified UI Automation tree and action surface', () => {
  const result = computerUseCapabilities({ platform: 'win32', nativeAvailable: true });
  assert.equal(result.capture, true);
  assert.equal(result.input, true);
  assert.equal(result.accessibility, true);
  assert.equal(result.uiaActions, true);
  assert.equal(result.wheel, true);
  assert.equal(result.reason, null);
});
