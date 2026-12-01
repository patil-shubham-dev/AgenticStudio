import test from 'node:test';
import assert from 'node:assert/strict';
import { deepLinkIntent, needsInputSession } from '../src/deep-link-model.mjs';

const sessions = [
  { id: 'code-new', archived: false },
  { id: 'chat-old', archived: false },
  { id: 'cowork-old', archived: false },
  { id: 'code-archived', archived: true },
];
const metadata = {
  'chat-old': { surface: 'chat' },
  'cowork-old': { surface: 'cowork' },
};

test('new-chat and new-code open the matching home surface', () => {
  assert.deepEqual(deepLinkIntent({ kind: 'new-chat' }, { sessions, metadata }), { type: 'navigate', sessionId: null, surface: 'chat' });
  assert.deepEqual(deepLinkIntent({ kind: 'new-code' }, { sessions, metadata }), { type: 'navigate', sessionId: null, surface: 'code' });
});

test('continue-code prefers an explicit live session, then the latest code session', () => {
  assert.deepEqual(deepLinkIntent({ kind: 'continue-code', query: { session: 'code-new' } }, { sessions, metadata }),
    { type: 'navigate', sessionId: 'code-new', surface: 'code' });
  assert.deepEqual(deepLinkIntent({ kind: 'continue-code', query: { session: 'chat-old' } }, { sessions, metadata }),
    { type: 'navigate', sessionId: 'chat-old', surface: 'chat' });
  assert.deepEqual(deepLinkIntent({ kind: 'continue-code', query: { session: 'last' } }, { sessions, metadata }),
    { type: 'navigate', sessionId: 'code-new', surface: 'code' });
  assert.deepEqual(deepLinkIntent({ kind: 'continue-code' }, { sessions, metadata }),
    { type: 'navigate', sessionId: 'code-new', surface: 'code' });
});

test('continue-code reports an unknown explicit session and never falls back to an archived row', () => {
  assert.deepEqual(deepLinkIntent({ kind: 'continue-code', query: { session: 'missing' } }, { sessions, metadata }),
    { type: 'navigate', sessionId: null, surface: 'code', notice: 'unknown-session' });
  assert.deepEqual(deepLinkIntent({ kind: 'continue-code', query: { session: 'code-archived' } }, { sessions, metadata }),
    { type: 'navigate', sessionId: null, surface: 'code', notice: 'unknown-session' });
  assert.deepEqual(deepLinkIntent({ kind: 'continue-code' }, { sessions: [{ id: 'archived', archived: true }], metadata }),
    { type: 'navigate', sessionId: null, surface: 'code' });
});

test('needs-input opens the session that owns a pending approval', () => {
  assert.deepEqual(deepLinkIntent({ kind: 'needs-input' }, { sessions, metadata, needsInputSessionId: 'chat-old' }),
    { type: 'navigate', sessionId: 'chat-old', surface: 'chat' });
  assert.deepEqual(deepLinkIntent({ kind: 'needs-input', query: { session: 'code-new' } }, { sessions, metadata, needsInputSessionId: 'chat-old' }),
    { type: 'navigate', sessionId: 'code-new', surface: 'code' });
  assert.deepEqual(deepLinkIntent({ kind: 'needs-input' }, { sessions, metadata, needsInputSessionId: 'archived' }),
    { type: 'navigate', sessionId: 'code-new', surface: 'code' });
});

test('Cowork, login, web and unknown shapes stay explicitly unsupported', () => {
  assert.deepEqual(deepLinkIntent({ kind: 'new-cowork' }), { type: 'unsupported', reason: 'cowork' });
  assert.deepEqual(deepLinkIntent({ kind: 'shared-cowork-artifact' }), { type: 'unsupported', reason: 'cowork' });
  assert.deepEqual(deepLinkIntent({ kind: 'login' }), { type: 'unsupported', reason: 'login' });
  assert.deepEqual(deepLinkIntent({ kind: 'claude-web-route' }), { type: 'unsupported', reason: 'web' });
  assert.deepEqual(deepLinkIntent({ kind: 'something-else' }), { type: 'unsupported', reason: 'unknown' });
  assert.deepEqual(deepLinkIntent(null), { type: 'none' });
});

test('a child approval maps to the live parent session', () => {
  const approvals = [{ params: { threadId: 'child' } }];
  assert.equal(needsInputSession(approvals, () => 'code-new', sessions), 'code-new');
  assert.equal(needsInputSession(approvals, () => 'archived', sessions), null);
  assert.equal(needsInputSession(approvals, () => 'missing', sessions), null);
  assert.equal(needsInputSession(null, () => 'code-new', sessions), null);
});
