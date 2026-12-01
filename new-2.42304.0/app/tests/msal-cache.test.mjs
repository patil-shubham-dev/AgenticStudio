import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMsalCache, MAX_CACHE_BYTES } from '../electron/office/msal-cache.cjs';

test('MSAL cache uses the OS encryption boundary and never writes plaintext', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaude-msal-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'cache.bin');
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: (value) => Buffer.from(`encrypted:${value}`), decryptString: (value) => value.toString().replace(/^encrypted:/, '') };
  const cache = createMsalCache({ file, safeStorage });
  cache.write('{"AccessToken":"fixture"}');
  assert.notEqual(fs.readFileSync(file, 'utf8'), Buffer.from('{"AccessToken":"fixture"}').toString('base64'));
  assert.equal(cache.read(), '{"AccessToken":"fixture"}');
  assert.deepEqual(fs.readdirSync(root), ['cache.bin']);
  cache.clear();
  assert.equal(fs.existsSync(file), false);
});

test('MSAL cache refuses oversized payloads and unencrypted storage', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaude-msal-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'cache.bin');
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() };
  const cache = createMsalCache({ file, safeStorage });
  assert.throws(() => cache.write('x'.repeat(MAX_CACHE_BYTES + 1)), /exceeds the supported size/);
  fs.writeFileSync(file, Buffer.alloc(MAX_CACHE_BYTES + 1));
  assert.throws(() => cache.read(), /exceeds the supported size/);
  const unavailable = createMsalCache({ file: path.join(root, 'off.bin'), safeStorage: { isEncryptionAvailable: () => false } });
  assert.throws(() => unavailable.write('cache'), /encryption is unavailable/);
});
