import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createPkce,
  authorizationUrl,
  exchangeCode,
  refreshAccessToken,
  graphRequest,
  createOfficeAuthSession,
  validateScope,
} = require('../electron/office/microsoft-auth.cjs');

test('Microsoft auth builds PKCE authorization and exchanges without storing tokens', async () => {
  const pkce = createPkce(), url = authorizationUrl({ clientId: 'client', redirectUri: 'http://127.0.0.1/callback', state: 'state', challenge: pkce.challenge });
  assert.equal(new URL(url).searchParams.get('code_challenge_method'), 'S256');
  const result = await exchangeCode({ clientId: 'client', redirectUri: 'http://127.0.0.1/callback', code: 'code', verifier: pkce.verifier, fetchImpl: async () => ({ ok: true, json: async () => ({ access_token: 'test-token', expires_in: 3600 }) }) });
  assert.deepEqual(result, { accessToken: 'test-token', refreshToken: null, expiresIn: 3600, scope: null, tokenType: null });
});

test('Microsoft auth refreshes tokens and rejects off-scope or malformed requests', async () => {
  let form;
  const result = await refreshAccessToken({
    clientId: 'client', refreshToken: 'refresh-token', scope: 'User.Read',
    fetchImpl: async (url, options) => { form = Object.fromEntries(options.body); return { ok: true, json: async () => ({ access_token: 'new-token', expires_in: 60 }) }; },
  });
  assert.equal(form.grant_type, 'refresh_token');
  assert.equal(form.scope, 'User.Read');
  assert.equal(result.accessToken, 'new-token');
  await assert.rejects(() => refreshAccessToken({ clientId: 'client', refreshToken: 'r', scope: 'User.Read https://evil.invalid', fetchImpl: fetch }), /scope is invalid/);
  assert.equal(validateScope('  User.Read   Mail.Read  '), 'User.Read Mail.Read');
  assert.throws(() => validateScope('User.Read\nhttps://evil'), /scope is invalid/);
});

test('Graph adapter restricts origin, method, and path and sends bearer auth', async () => {
  let request;
  const value = await graphRequest({ accessToken: 'token', path: '/me', fetchImpl: async (url, options) => { request = { url, options }; return { ok: true, status: 200, text: async () => '{"displayName":"Test"}' }; } });
  assert.deepEqual(value, { displayName: 'Test' });
  assert.equal(request.url, 'https://graph.microsoft.com/me');
  assert.equal(request.options.headers.authorization, 'Bearer token');
  await assert.rejects(() => graphRequest({ accessToken: 'token', path: 'https://evil.invalid/', fetchImpl: fetch }), /invalid/);
  await assert.rejects(() => graphRequest({ accessToken: 'token', path: '/me#fragment', fetchImpl: fetch }), /invalid/);
  await assert.rejects(() => graphRequest({ accessToken: 'token', path: '/me', method: 'TRACE', fetchImpl: fetch }), /method is not allowed/);
});

test('Office auth session keeps tokens out of snapshots and clears the cache on logout', async () => {
  const cleared = [], responses = [
    { access_token: 'access-one', refresh_token: 'refresh-one', expires_in: 3600, scope: 'User.Read' },
    { access_token: 'access-two', refresh_token: 'refresh-two', expires_in: 60, scope: 'User.Read' },
  ];
  const session = createOfficeAuthSession({
    clientId: 'client', redirectUri: 'http://127.0.0.1/callback', cache: { clear: () => cleared.push(true) },
    fetchImpl: async () => ({ ok: true, json: async () => responses.shift() }),
    now: () => 1000,
  });
  const login = session.beginLogin();
  assert.equal(new URL(login.url).searchParams.get('state'), login.state);
  await assert.rejects(() => session.completeLogin('code', 'wrong-state'), /state does not match/);
  const snapshot = await session.completeLogin('code', login.state);
  assert.deepEqual(snapshot, { authenticated: true, expiresAt: 3_601_000, scope: 'User.Read' });
  assert.equal(session.currentAccessToken(), 'access-one');
  assert.equal(JSON.stringify(snapshot).includes('access-one'), false);
  assert.equal(JSON.stringify(session.snapshot()).includes('refresh-one'), false);
  const refreshed = await session.refresh();
  assert.equal(refreshed.authenticated, true);
  assert.equal(session.currentAccessToken(), 'access-two');
  assert.deepEqual(session.logout(), { authenticated: false, expiresAt: 0, scope: null });
  assert.equal(cleared.length, 1);
  assert.equal(session.currentAccessToken(), null);
});
