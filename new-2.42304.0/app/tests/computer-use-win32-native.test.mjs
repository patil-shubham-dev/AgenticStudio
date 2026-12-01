import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'native/computer-use/win32/computer_use_win32.cpp'), 'utf8');
const builder = fs.readFileSync(path.join(root, 'native/computer-use/build-win.mjs'), 'utf8');

test('Win32 computer-use driver contains real capture and input paths', () => {
  assert.match(source, /GetDC\(nullptr\)/);
  assert.match(source, /BitBlt\(/);
  assert.match(source, /SetCursorPos\(/);
  assert.match(source, /mouse_event\(/);
  assert.match(source, /SendInput\(/);
  assert.match(source, /KEYEVENTF_UNICODE/);
  assert.match(source, /IUIAutomation/);
  assert.match(source, /ElementFromHandle/);
  assert.match(source, /napi_register_module_v1/);
});

test('Win32 native build links against the Electron Node-API export and system input libraries', () => {
  assert.match(builder, /gendef/);
  assert.match(builder, /electron\.lib/);
  assert.match(builder, /-luser32/);
  assert.match(builder, /-lgdi32/);
  assert.match(builder, /win32-x64/);
});
