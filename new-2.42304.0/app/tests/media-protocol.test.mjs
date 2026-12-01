import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const {
  mediaUrl, parseRange, verifyMediaSignature, createMediaHandler, createMediaHandleStore,
} = require('../electron/media-protocol.cjs');

async function fixture(t, name = 'a.png', data = '0123456789') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openclaude-media-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, name), Buffer.from(data));
  return root;
}

test('media URLs are HMAC signed and reject tampering', () => {
  const url = mediaUrl('test-secret', 'session-1', 'images/a.png');
  const parsed = new URL(url);
  assert.equal(parsed.protocol, 'claude-media:');
  assert.equal(verifyMediaSignature('test-secret', 'session-1', 'images/a.png', parsed.searchParams.get('sig')), true);
  assert.equal(verifyMediaSignature('test-secret', 'session-1', 'images/b.png', parsed.searchParams.get('sig')), false);
});

test('media range parsing handles full, suffix, and invalid ranges', () => {
  assert.deepEqual(parseRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.equal(parseRange('bytes=100-', 100), 'unsatisfiable');
});

test('media handler serves only signed contained image files and honors ranges', async (t) => {
  const root = await fixture(t);
  const handler = createMediaHandler({ secret: 'test-secret', resolveRoot: async () => root });
  const url = mediaUrl('test-secret', 'session-1', 'a.png');
  const response = await handler(new Request(url, { headers: { range: 'bytes=2-5' } }));
  assert.equal(response.status, 206);
  assert.equal(await response.text(), '2345');
  const tampered = await handler(new Request(url.replace('sig=', 'sig=x')));
  assert.equal(tampered.status, 404);
  const escaped = await handler(new Request(mediaUrl('test-secret', 'session-1', '../a.png')));
  assert.equal(escaped.status, 404);
});

test('transient handles are unguessable, signed, expiring and bounded', () => {
  let now = 1_000;
  const store = createMediaHandleStore({ secret: 'handle-secret', ttlMs: 500, maxHandles: 2, now: () => now });
  const first = store.create(path.resolve('a.png'));
  assert.equal(store.size(), 1);
  assert.equal(new URL(first.url).hostname, 'h');
  assert.equal(first.url.includes('a.png'), false);
  const parsed = new URL(first.url);
  const id = parsed.pathname.split('/').filter(Boolean)[0];
  assert.deepEqual(store.resolve({ id, exp: first.expiresAt, sig: parsed.searchParams.get('sig') }), { path: path.resolve('a.png'), expiresAt: 1_500 });
  assert.equal(store.resolve({ id, exp: first.expiresAt, sig: 'tampered' }), null);
  assert.equal(store.resolve({ id, exp: first.expiresAt + 1, sig: parsed.searchParams.get('sig') }), null);

  const second = store.create(path.resolve('b.png'));
  const third = store.create(path.resolve('c.png'));
  assert.equal(store.size(), 2);
  assert.equal(second.id !== third.id, true);
  assert.equal(store.resolve({ id, exp: first.expiresAt, sig: parsed.searchParams.get('sig') }), null);

  now = first.expiresAt;
  const thirdUrl = new URL(third.url);
  assert.equal(store.resolve({ id: thirdUrl.pathname.split('/').filter(Boolean)[0], exp: third.expiresAt, sig: thirdUrl.searchParams.get('sig') }), null);
  assert.equal(store.size(), 0);
});

test('transient handles serve images with ranges and refuse expired, tampered, non-image or oversized files', async (t) => {
  const root = await fixture(t);
  let now = 10_000;
  const store = createMediaHandleStore({ secret: 'handle-secret', ttlMs: 100, now: () => now });
  const handle = store.create(path.join(root, 'a.png'));
  const handler = createMediaHandler({ secret: 'handle-secret', handles: store, resolveRoot: async () => root });
  const response = await handler(new Request(handle.url, { headers: { range: 'bytes=2-5' } }));
  assert.equal(response.status, 206);
  assert.equal(await response.text(), '2345');
  assert.equal((await handler(new Request(handle.url.replace('sig=', 'sig=x')))).status, 404);
  assert.equal((await handler(new Request(handle.url))).status, 200);

  const text = store.create(path.join(root, 'a.txt'));
  await fs.writeFile(path.join(root, 'a.txt'), 'not an image');
  assert.equal((await handler(new Request(text.url))).status, 404);

  const huge = createMediaHandleStore({ secret: 'handle-secret' });
  const hugeHandler = createMediaHandler({ secret: 'handle-secret', handles: huge, resolveRoot: async () => root, maxBytes: 5 });
  assert.equal((await hugeHandler(new Request(huge.create(path.join(root, 'a.png')).url))).status, 404);

  now += 101;
  assert.equal((await handler(new Request(handle.url))).status, 404);
  assert.equal((await createMediaHandler({ secret: 'handle-secret', resolveRoot: async () => root })(new Request(handle.url))).status, 404);
});
