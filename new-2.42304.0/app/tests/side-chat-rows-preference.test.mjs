// E81: Show › Side chats (upstream 3.6556.2 shared-11 lf / uf). The flag lives in the official fallback key because this
// tree's 2.42304.0 sections slice has no view.show.sideChats; the module is the host store both the Code sidebar and the
// Code Sessions page read through source-sidebar-sections-adapters.jsx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSideChatRows, writeSideChatRows, subscribeSideChatRows, sideChatRowsStorageKey } from '../src/side-chat-rows-preference.mjs';

// The renderer's localStorage, injected: the module never reaches for the real one when a storage is given.
const fakeStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return { data, getItem: key => data.has(key) ? data.get(key) : null, setItem: (key, value) => data.set(key, String(value)) };
};
const blockedStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };

test('default off: only the stored string "true" turns Show › Side chats on', () => {
  assert.equal(sideChatRowsStorageKey, 'code-session-list:side-chats-v1');
  assert.equal(readSideChatRows(fakeStorage()), false);
  assert.equal(readSideChatRows(fakeStorage({ [sideChatRowsStorageKey]: '1' })), false);
  assert.equal(readSideChatRows(fakeStorage({ [sideChatRowsStorageKey]: 'false' })), false);
  assert.equal(readSideChatRows(fakeStorage({ [sideChatRowsStorageKey]: 'TRUE' })), false);
  assert.equal(readSideChatRows(fakeStorage({ [sideChatRowsStorageKey]: 'true' })), true);
  // no storage at all (SSR, tests): the in-memory value, still off until something writes
  assert.equal(readSideChatRows(null), false);
  assert.equal(readSideChatRows(blockedStorage), false);
});

test('write stores the flag, tells subscribers and returns the value written', () => {
  const storage = fakeStorage();
  let calls = 0;
  const unsubscribe = subscribeSideChatRows(() => calls++);
  try {
    assert.equal(writeSideChatRows(true, storage), true);
    assert.equal(storage.data.get(sideChatRowsStorageKey), 'true');
    assert.equal(calls, 1);
    assert.equal(readSideChatRows(storage), true);
    assert.equal(writeSideChatRows(false, storage), false);
    assert.equal(storage.data.get(sideChatRowsStorageKey), 'false');
    assert.equal(calls, 2);
    // only the boolean true turns it on
    assert.equal(writeSideChatRows('true', storage), false);
    assert.equal(storage.data.get(sideChatRowsStorageKey), 'false');
    unsubscribe();
    writeSideChatRows(true, storage);
    assert.equal(calls, 3);
  } finally {
    unsubscribe();
    writeSideChatRows(false, storage);
  }
});

test('a throwing or absent storage falls back to the in-memory value', () => {
  try {
    assert.equal(writeSideChatRows(true, blockedStorage), true);
    assert.equal(readSideChatRows(blockedStorage), true);
    assert.equal(readSideChatRows(null), true);
    assert.equal(readSideChatRows(undefined), true);
    assert.equal(writeSideChatRows(false, blockedStorage), false);
    assert.equal(readSideChatRows(blockedStorage), false);
  } finally {
    writeSideChatRows(false, null);
  }
});
