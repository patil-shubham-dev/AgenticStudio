import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'native/computer-use/win32/computer_use_win32.cpp'), 'utf8');
const builder = fs.readFileSync(path.join(root, 'native/computer-use/build-win.mjs'), 'utf8');
const identity = JSON.parse(fs.readFileSync(path.join(root, 'native/computer-use/win32/identity.json'), 'utf8'));
const { checkWindowsCall } = require('../electron/computer-use/windows-params.cjs');
const { createNative } = require('../electron/computer-use/native.cjs');
const { bundleIdForExecutable } = require('../electron/computer-use/win32-identity.cjs');

test('Win32 driver walks the UI Automation tree recursively and keeps stable indexes with runtime ids', () => {
  assert.match(source, /GetFirstChildElement/);
  assert.match(source, /GetNextSiblingElement/);
  assert.match(source, /walkChildren\(tree\.p, root\.p, 0, out\)/);
  assert.match(source, /GetRuntimeId/);
  assert.match(source, /SAFEARRAY/);
  assert.match(source, /summaryId/);
  assert.match(source, /listed_element_gone/);
  assert.match(source, /role_mismatch/);
});

test('Win32 driver targets elements through their patterns instead of clicking blindly', () => {
  assert.match(source, /UIA_InvokePatternId/);
  assert.match(source, /UIA_TogglePatternId/);
  assert.match(source, /UIA_SelectionItemPatternId/);
  assert.match(source, /UIA_ValuePatternId/);
  assert.match(source, /UIA_ScrollPatternId/);
  assert.match(source, /SetScrollPercent/);
  assert.match(source, /ElementFromPoint/);
  assert.match(source, /GetCurrentPatternAs/);
});

test('Win32 driver refuses secure, elevated and unlocked-only surfaces', () => {
  assert.match(source, /get_CurrentIsPassword/);
  assert.match(source, /secure_input_active/);
  assert.match(source, /OpenInputDesktop/);
  assert.match(source, /screen_locked/);
  assert.match(source, /elevated_target/);
  assert.match(source, /anotherWindowIsOnTopAtThePressPoint/);
  // A password control's name is never put into a summary either.
  assert.match(source, /!element\.secure/);
});

test('Win32 driver maps a window through its own executable image, never a requested bundle id', () => {
  assert.match(source, /QueryFullProcessImageNameW/);
  assert.match(source, /identity_generated\.h/);
  assert.match(source, /kCuIdentities/);
  assert.match(source, /foreign_pid/);
  assert.match(source, /EnumWindows/);
  assert.match(source, /PrintWindow/);
  assert.match(builder, /identity\.json/);
  assert.match(builder, /identity_generated\.h/);
  assert.equal(identity.executables['chrome.exe'], 'com.google.Chrome');
  assert.equal(identity.executables['msedge.exe'], 'com.microsoft.edgemac');
  assert.equal(bundleIdForExecutable('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'), 'com.google.Chrome');
  assert.equal(bundleIdForExecutable('Some Unknown App.exe'), 'win32.some-unknown-app');
  assert.equal(bundleIdForExecutable(''), null);
});

test('Win32 driver sends modifier chords, wheel notches, click counts and interpolated drags', () => {
  assert.match(source, /sendChord/);
  assert.match(source, /KEYEVENTF_UNICODE/);
  assert.match(source, /MOUSEEVENTF_HWHEEL/);
  assert.match(source, /MOUSEEVENTF_WHEEL/);
  assert.match(source, /MOUSEEVENTF_RIGHTDOWN/);
  assert.match(source, /MOUSEEVENTF_MIDDLEDOWN/);
  assert.match(source, /std::lround\(from\.x \+ \(to\.x - from\.x\) \* t\)/);
  assert.match(source, /"meta", VK_CONTROL/);
});

test('Win32 call guards reject malformed element targets before native dispatch', () => {
  assert.throws(() => checkWindowsCall('axClick', { elementIndex: 2 }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('axClick', { elementIndex: -1, expectRole: 'AXButton' }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('axClick', { elementIndex: 1.5, expectRole: 'AXButton' }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('axType', { elementIndex: 0, expectRole: 'AXTextField' }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('axKey', { focused: true, combo: 'ctrl+a', summaryId: -2 }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('axType', { focused: true, text: 'x', winLocalPt: [1, 2] }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('axScroll', { focused: true, dy: Number.NaN }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('rawWheel', { delta: 0 }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('rawWheel', { delta: 1, times: 99 }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('drag', { points: [{ screenPt: [0, 0] }] }), (error) => error.code === 'invalid_params');
  assert.throws(() => checkWindowsCall('rawClick', { button: 'button4', screenPt: [1, 1] }), (error) => error.code === 'invalid_params');
  const valid = checkWindowsCall('axClick', { bundleId: 'com.google.Chrome', windowId: 7, elementIndex: 3, expectRole: 'AXButton', summaryId: 12, count: 2 });
  assert.deepEqual(valid, { bundleId: 'com.google.Chrome', windowId: 7, elementIndex: 3, expectRole: 'AXButton', summaryId: 12, count: 2 });
  assert.deepEqual(checkWindowsCall('rawWheel', { delta: -2, horizontal: true, times: 3 }), { delta: -2, horizontal: true, times: 3 });
});

test('the native wrapper refuses an invalid Windows target without calling the addon', async () => {
  const calls = [];
  const native = createNative({
    platform: 'win32',
    file: 'fake.node',
    load: () => ({ call: async (method, params) => { calls.push([method, params]); return JSON.stringify({ ok: true, result: { outcome: 'ok' } }); } }),
  });
  await assert.rejects(native.call('axClick', { elementIndex: 0 }), (error) => error.code === 'invalid_params');
  assert.deepEqual(calls, []);
  const answer = await native.call('axClick', { elementIndex: 0, expectRole: 'AXButton', summaryId: 5, windowId: 9 });
  assert.deepEqual(answer, { outcome: 'ok' });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0][1]), { elementIndex: 0, expectRole: 'AXButton', summaryId: 5, windowId: 9 });
});
