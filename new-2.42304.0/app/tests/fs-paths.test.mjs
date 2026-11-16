// fs-paths.cjs retry helpers: Windows replaces an existing file by rename, and a
// real-time antivirus holding the fresh tmp file for its on-write scan makes that
// rename transiently fail with EPERM/EBUSY/EACCES. The preferences writer and the
// cowork session-row writer rely on these riding the hold out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renameSyncRetry, renameRetry } from '../electron/fs-paths.cjs';

const fakeWaitLog = () => { const waits = []; return { waits, wait: (ms) => waits.push(ms) }; };

test('renameSyncRetry rides out transient sharing errors and succeeds', () => {
  const errors = [{ code: 'EPERM', message: 'held' }, { code: 'EBUSY', message: 'held' }];
  const calls = [];
  const { waits, wait } = fakeWaitLog();
  const result = renameSyncRetry('a', 'b', {
    platform: 'win32',
    rename: (from, to) => { calls.push([from, to]); if (errors.length) throw errors.shift(); return 'renamed'; },
    wait,
  });
  assert.equal(result, 'renamed');
  assert.deepEqual(calls, [['a', 'b'], ['a', 'b'], ['a', 'b']]);
  assert.deepEqual(waits, [20, 50]);
});

test('renameSyncRetry throws a non-sharing error immediately', () => {
  let attempts = 0;
  assert.throws(() => renameSyncRetry('a', 'b', {
    platform: 'win32',
    rename: () => { attempts += 1; throw Object.assign(new Error('gone'), { code: 'ENOENT' }); },
    wait: fakeWaitLog().wait,
  }), /gone/);
  assert.equal(attempts, 1);
});

test('renameSyncRetry passes an EPERM through untouched off Windows', () => {
  let attempts = 0;
  assert.throws(() => renameSyncRetry('a', 'b', {
    platform: 'linux',
    rename: () => { attempts += 1; throw Object.assign(new Error('held'), { code: 'EPERM' }); },
    wait: fakeWaitLog().wait,
  }), /held/);
  assert.equal(attempts, 1);
});

test('renameSyncRetry rethrows after the last delay is spent', () => {
  let attempts = 0;
  const { waits, wait } = fakeWaitLog();
  assert.throws(() => renameSyncRetry('a', 'b', {
    platform: 'win32',
    rename: () => { attempts += 1; throw Object.assign(new Error('held'), { code: 'EACCES' }); },
    wait,
  }), /held/);
  assert.equal(attempts, 6); // first attempt + one per delay
  assert.deepEqual(waits, [20, 50, 100, 200, 400]);
});

test('renameRetry rides out a transient sharing error across awaits', async () => {
  let attempts = 0;
  const waits = [];
  const result = await renameRetry('a', 'b', {
    platform: 'win32',
    rename: async () => { attempts += 1; if (attempts === 1) { const error = new Error('held'); error.code = 'EPERM'; throw error; } return 'renamed'; },
    wait: async (ms) => { waits.push(ms); },
  });
  assert.equal(result, 'renamed');
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [20]);
});

test('renameSyncRetry works against the real filesystem', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-paths-retry-'));
  const from = path.join(root, 'from.json'), to = path.join(root, 'to.json');
  fs.writeFileSync(from, '{"ok":true}');
  renameSyncRetry(from, to);
  assert.equal(fs.readFileSync(to, 'utf8'), '{"ok":true}');
  assert.ok(!fs.existsSync(from));
  fs.rmSync(root, { recursive: true, force: true });
});
