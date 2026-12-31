'use strict';

const crypto = require('node:crypto');

const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const DEFAULT_SCOPE = 'openid profile offline_access User.Read Mail.Read Calendars.Read Files.Read.All';
const GRAPH_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
const base64url = value => Buffer.from(value).toString('base64url');

function validateScope(scope) {
  if (typeof scope !== 'string' || !scope.trim()) throw new Error('Microsoft OAuth scope is required.');
  const parts = scope.trim().split(/\s+/);
  if (parts.length > 50 || parts.some(part => !/^[A-Za-z0-9_.-]{1,128}$/.test(part))) throw new Error('Microsoft OAuth scope is invalid.');
  return parts.join(' ');
}

function createPkce() {
  const verifier = base64url(crypto.randomBytes(32));
  return { verifier, challenge: base64url(crypto.createHash('sha256').update(verifier).digest()) };
}

function authorizationUrl({ clientId, tenantId = 'common', redirectUri, scope = DEFAULT_SCOPE, state, challenge } = {}) {
  if (!clientId || !redirectUri || !state || !challenge) throw new Error('Microsoft OAuth requires clientId, redirectUri, state, and PKCE challenge.');
  const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize`);
  url.search = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: validateScope(scope), state, code_challenge: challenge, code_challenge_method: 'S256' });
  return url.href;
}

async function tokenRequest({ tenantId = 'common', form, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  const body = await response.json();
  if (!response.ok || typeof body.access_token !== 'string') throw new Error(typeof body.error_description === 'string' ? body.error_description : 'Microsoft OAuth token request failed.');
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
    expiresIn: Number.isFinite(body.expires_in) ? body.expires_in : null,
    scope: typeof body.scope === 'string' ? body.scope : null,
    tokenType: typeof body.token_type === 'string' ? body.token_type : null,
  };
}

async function exchangeCode({ clientId, tenantId = 'common', redirectUri, code, verifier, fetchImpl = fetch } = {}) {
  if (!clientId || !redirectUri || !code || !verifier) throw new Error('Microsoft OAuth code exchange is incomplete.');
  return tokenRequest({ tenantId, fetchImpl, form: { client_id: clientId, grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier } });
}

async function refreshAccessToken({ clientId, tenantId = 'common', refreshToken, scope, fetchImpl = fetch } = {}) {
  if (!clientId || !refreshToken) throw new Error('Microsoft OAuth refresh is incomplete.');
  return tokenRequest({
    tenantId, fetchImpl,
    form: { client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken, ...(scope ? { scope: validateScope(scope) } : {}) },
  });
}

async function graphRequest({ accessToken, path, method = 'GET', body, fetchImpl = fetch } = {}) {
  if (!accessToken || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\\\u0000-\u001f#]/.test(path)) throw new Error('Microsoft Graph request is invalid.');
  const verb = String(method).toUpperCase();
  if (!GRAPH_METHODS.has(verb)) throw new Error('Microsoft Graph method is not allowed.');
  const response = await fetchImpl(`${GRAPH_ORIGIN}${path}`, { method: verb, headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text(); let result; try { result = text ? JSON.parse(text) : null; } catch { result = { value: text }; }
  if (!response.ok) throw Object.assign(new Error(result?.error?.message || 'Microsoft Graph request failed.'), { status: response.status, graph: result?.error || null });
  return result;
}

// In-memory consent session for the Office MCP child. Tokens never enter the
// snapshot, the app state file, or an error message; the optional cache is the
// caller's OS-encrypted MSAL cache and is only cleared on logout.
function createOfficeAuthSession({ clientId, tenantId = 'common', redirectUri, scope = DEFAULT_SCOPE, cache = null, fetchImpl = fetch, now = Date.now } = {}) {
  if (!clientId || !redirectUri) throw new Error('Office auth session requires a clientId and redirectUri.');
  let tokens = null, verifier = null, expectedState = null, expiresAt = 0;
  return Object.freeze({
    beginLogin() {
      const pkce = createPkce();
      verifier = pkce.verifier;
      expectedState = base64url(crypto.randomBytes(16));
      return { url: authorizationUrl({ clientId, tenantId, redirectUri, scope, state: expectedState, challenge: pkce.challenge }), state: expectedState };
    },
    async completeLogin(code, state) {
      if (!verifier || !expectedState || state !== expectedState) throw new Error('Microsoft OAuth state does not match the login attempt.');
      const pending = verifier;
      verifier = null; expectedState = null;
      try {
        tokens = await exchangeCode({ clientId, tenantId, redirectUri, code, verifier: pending, fetchImpl });
      } catch (error) { tokens = null; throw error; }
      expiresAt = tokens.expiresIn ? now() + tokens.expiresIn * 1000 : 0;
      return this.snapshot();
    },
    async refresh() {
      if (!tokens?.refreshToken) throw new Error('Microsoft OAuth session has no refresh token.');
      tokens = await refreshAccessToken({ clientId, tenantId, refreshToken: tokens.refreshToken, scope, fetchImpl });
      expiresAt = tokens.expiresIn ? now() + tokens.expiresIn * 1000 : 0;
      return this.snapshot();
    },
    logout() {
      tokens = null; verifier = null; expectedState = null; expiresAt = 0;
      cache?.clear?.();
      return this.snapshot();
    },
    currentAccessToken() { return tokens?.accessToken ?? null; },
    snapshot() {
      return { authenticated: Boolean(tokens?.accessToken), expiresAt: tokens ? expiresAt : 0, scope: tokens?.scope ?? null };
    },
  });
}

module.exports = { GRAPH_ORIGIN, DEFAULT_SCOPE, GRAPH_METHODS, validateScope, createPkce, authorizationUrl, exchangeCode, refreshAccessToken, graphRequest, createOfficeAuthSession };
