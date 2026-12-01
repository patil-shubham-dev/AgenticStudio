import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  DEEP_LINK_SCHEMES, isDeepLink, parseDeepLink, deepLinkEvent, continueActivityUrl, deepLinkRegistrationPolicy,
  createDeepLinkRouter,
} = require('../electron/deep-links.cjs');

test('deep links normalize supported Claude, Code, and Cowork routes', () => {
  assert.deepEqual(DEEP_LINK_SCHEMES, ['claude', 'agentic-studio']);
  assert.equal(isDeepLink('claude://code/new'), true);
  assert.equal(isDeepLink('agentic-studio://code/new'), true);
  assert.equal(isDeepLink('https://claude.ai/new'), false);
  assert.equal(isDeepLink('not a url'), false);
  assert.equal(parseDeepLink('https://claude.ai/new'), null);
  assert.equal(parseDeepLink('claude://code/new?source=desktop').kind, 'new-code');
  assert.equal(parseDeepLink('agentic-studio://code/new?source=desktop').kind, 'new-code');
  assert.equal(parseDeepLink('agentic-studio://cowork/shared-artifact?uuid=abc').query.uuid, 'abc');
  assert.equal(parseDeepLink('agentic-studio://unknown/path'), null);
  assert.equal(parseDeepLink('claude://cowork/shared-artifact?uuid=abc').query.uuid, 'abc');
  assert.equal(parseDeepLink('claude://claude.ai/new').kind, 'new-chat');
  assert.equal(parseDeepLink('claude://claude.ai/settings/memory').kind, 'claude-web-route');
  assert.equal(parseDeepLink('claude://login/callback?code=redacted').kind, 'login');
  assert.equal(parseDeepLink('claude://unknown/path'), null);
});

test('deep links accept trailing slashes and the documented comment/needs-input shapes', () => {
  assert.equal(parseDeepLink('claude://claude.ai/new/').kind, 'new-chat');
  assert.equal(parseDeepLink('claude://code/new/').kind, 'new-code');
  assert.equal(parseDeepLink('claude://code/continue/?session=last').kind, 'continue-code');
  assert.equal(parseDeepLink('claude://code/continue?session=thread-1').query.session, 'thread-1');
  assert.equal(parseDeepLink('claude://code/needs-input/').kind, 'needs-input');
  assert.equal(parseDeepLink('claude://cowork/new/?file=a.txt&folder=docs').kind, 'new-cowork');
  assert.equal(parseDeepLink('claude://cowork/shared-artifact/?uuid=abc').pathname, '/cowork/shared-artifact');
  assert.equal(parseDeepLink('claude://claude.com/settings/usage/').kind, 'claude-web-route');
});

test('deep links reject a foreign scheme, host, or route instead of opening a page', () => {
  assert.equal(parseDeepLink(''), null);
  assert.equal(parseDeepLink('not a url'), null);
  assert.equal(parseDeepLink('https://claude.ai/code/new'), null);
  assert.equal(parseDeepLink('claude://claude.ai.evil.test/new'), null);
  assert.equal(parseDeepLink('claude://new'), null);
  assert.equal(parseDeepLink('claude://claude.ai/'), null);
  assert.equal(parseDeepLink('claude://code/unknown'), null);
});

test('the deep-link event keeps the event kind even when the link query has a kind', () => {
  const link = parseDeepLink('claude://code/new?kind=overwritten');
  const event = deepLinkEvent(link);
  assert.equal(event.kind, 'deep-link');
  assert.equal(event.link.kind, 'new-code');
  assert.equal(event.link.query.kind, 'overwritten');
});

test('continue-activity forwards only a supported link URL', () => {
  assert.equal(continueActivityUrl({ webpageURL: 'claude://code/new' }), 'claude://code/new');
  assert.equal(continueActivityUrl(null, { webpageURL: 'claude://code/continue' }), 'claude://code/continue');
  assert.equal(continueActivityUrl({ webpageURL: 'agentic-studio://code/new' }), 'agentic-studio://code/new');
  assert.equal(continueActivityUrl({ webpageURL: 'https://claude.ai/new' }), null);
  assert.equal(continueActivityUrl({}, {}), null);
});

test('registration policy is packaged-only and honours the managed disable only there', () => {
  assert.deepEqual(deepLinkRegistrationPolicy({ isPackaged: false, env: {}, config: {} }), { allowed: false, reason: 'unpackaged' });
  assert.deepEqual(deepLinkRegistrationPolicy({ isPackaged: true, env: {}, config: {} }), { allowed: true, reason: null });
  assert.deepEqual(deepLinkRegistrationPolicy({ isPackaged: true, env: {}, config: { disableDeepLinkRegistration: true } }), { allowed: false, reason: 'managed' });
  assert.deepEqual(deepLinkRegistrationPolicy({ isPackaged: false, env: {}, config: { disableDeepLinkRegistration: true } }), { allowed: false, reason: 'unpackaged' });
  assert.deepEqual(deepLinkRegistrationPolicy({ isPackaged: true, env: { OPENCLAUDE_DISABLE_DEEP_LINKS: '1' }, config: {} }), { allowed: false, reason: 'environment' });
});

test('deep links queue during cold start and flush once the desktop is ready', () => {
  let ready = false;
  const delivered = [];
  const router = createDeepLinkRouter({ ready: () => ready, deliver: (item) => delivered.push(item) });
  router.accept('claude://code/new');
  assert.equal(delivered.length, 0);
  assert.equal(router.pending().length, 1);
  ready = true;
  router.flush();
  assert.deepEqual(delivered.map((item) => item.kind), ['new-code']);
  assert.equal(router.pending().length, 0);
});

test('the cold-start queue stays bounded and a disabled router drops links', () => {
  const delivered = [];
  const router = createDeepLinkRouter({ ready: () => false, deliver: (item) => delivered.push(item), maxPending: 2 });
  router.accept('claude://code/new');
  router.accept('claude://claude.ai/new');
  router.accept('claude://code/needs-input');
  assert.deepEqual(router.pending().map((item) => item.kind), ['new-chat', 'needs-input']);
  const disabled = createDeepLinkRouter({ ready: () => true, disabled: () => true, deliver: (item) => delivered.push(item) });
  assert.equal(disabled.accept('claude://code/new'), null);
  assert.equal(delivered.length, 0);
});
