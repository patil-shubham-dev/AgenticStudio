// Browser safety: automatic takeover detection, fresh-observation gating, one-time approval
// tokens, sensitive-field refusal, redaction and synthetic-input disclosure.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { processWorld, worldOptions } from './fixtures/preview-r3b-world.mjs';

const require = createRequire(import.meta.url);
const { createPreviewService } = require('../electron/preview-service.cjs');

function fakeElectron() {
  const windows = new Map();
  const cdp = [];
  let nextId = 1;
  const partition = { handlers: {}, setPermissionRequestHandler(fn) { this.handlers.request = fn; }, setPermissionCheckHandler(fn) { this.handlers.check = fn; },
    on(event, fn) { this.handlers[event] = fn; }, webRequest: { onBeforeRequest(filter, fn) { partition.handlers.beforeRequest = fn; } }, getUserAgent: () => 'UA' };
  const fake = { isolated: null, cdpHook: null };
  class Contents extends EventEmitter {
    constructor() {
      super();
      this.id = nextId++; this.url = ''; this.title = ''; this.entries = []; this.index = -1; this.session = partition; this.devtools = false; this.destroyed = false;
      this.navigationHistory = { canGoBack: () => this.index > 0, canGoForward: () => this.index < this.entries.length - 1, goBack: () => {}, goForward: () => {} };
      this.debugger = { attached: false, attach: () => { this.debugger.attached = true; }, isAttached: () => this.debugger.attached, on() {},
        sendCommand: async (method, params) => { cdp.push([method, params]); const hooked = fake.cdpHook?.(method, params); return hooked ?? (method === 'Page.captureScreenshot' ? { data: Buffer.from('png').toString('base64') } : {}); } };
    }
    isDestroyed() { return this.destroyed; }
    setWindowOpenHandler(fn) { this.openHandler = fn; }
    async loadURL(url) {
      this.emit('did-start-loading');
      this.entries.push(url); this.index = this.entries.length - 1; this.url = url; this.title = `Title of ${url}`;
      this.emit('did-navigate', {}, url);
      setImmediate(() => { this.emit('did-finish-load'); this.emit('did-stop-loading'); });
    }
    getURL() { return this.url; }
    getTitle() { return this.title; }
    isDevToolsOpened() { return this.devtools; }
    openDevTools() { this.devtools = true; } closeDevTools() { this.devtools = false; }
    reload() {} stop() {} focus() {} close() { this.destroyed = true; }
    async executeJavaScriptInIsolatedWorld(worldId, sources, gesture) {
      const code = sources?.[0]?.code ?? '';
      return fake.isolated ? fake.isolated(code, gesture) : { ok: true };
    }
  }
  class WebContentsView {
    constructor(options) { this.options = options; this.webContents = new Contents(); this.webContents.session = options.webPreferences.session; }
    setBounds() {} setVisible() {} setBackgroundColor() {}
  }
  class BrowserWindow extends EventEmitter {
    constructor(options = {}) { super(); this.options = options; this.children = new Set(); this.destroyed = false; this.contentView = { addChildView: (view) => this.children.add(view), removeChildView: (view) => this.children.delete(view) }; }
    isDestroyed() { return this.destroyed; } isVisible() { return this.options.show !== false; } destroy() { this.destroyed = true; this.emit('closed'); }
    static fromWebContents(sender) { return windows.get(sender) ?? null; }
  }
  fake.electron = { WebContentsView, BrowserWindow, session: { fromPartition: () => partition }, shell: { openExternal: async () => {}, openPath: async () => '' }, nativeTheme: { shouldUseDarkColors: false } };
  fake.cdp = cdp;
  fake.sender = () => {
    const contents = Object.assign(new EventEmitter(), { sent: [], isDestroyed: () => false, getZoomFactor: () => 1, send(channel, event) { this.sent.push(event); }, focus() {} });
    windows.set(contents, new BrowserWindow({ show: true }));
    return contents;
  };
  return fake;
}

const world = processWorld();
function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-safety-'));
  const fake = fakeElectron();
  const instance = createPreviewService({ ...worldOptions(world), electron: fake.electron, getSession: (id) => (id === 's1' || id === 's2' ? { id, cwd } : null), logger: { warn() {} } });
  t.after(async () => { await instance.dispose(); fs.rmSync(cwd, { recursive: true, force: true }); });
  const agent = instance.forSession({ id: 's1', cwd }, { requestApproval: async () => true });
  const sender = fake.sender();
  return { cwd, fake, instance, agent, sender };
}

// Classify which isolated-world script the service asked for and let a test override the result.
function scriptHandler(overrides = {}) {
  return (code) => {
    if (code.includes('passwordFields')) return overrides.snapshot?.() ?? { url: 'http://localhost:3000/', passwordFields: [], otpFields: [], textFields: [], captcha: {}, dialogs: [], headings: [], buttons: [], text: '', focused: null };
    if (code.includes('shadowRoots += 1')) return overrides.readPage?.() ?? { text: 'Page text', truncated: false, title: 'App', url: 'http://localhost:3000/', refs: 0 };
    if (code.includes('document.querySelector("main, article')) return overrides.pageText?.() ?? { text: 'Visible text', truncated: false, title: 'App', url: 'http://localhost:3000/' };
    if (code.includes('inShadowDom:') && code.includes('cssX')) return overrides.locate?.() ?? { x: 10, y: 12, cssX: 10, cssY: 12, tag: 'button', type: 'button', label: 'Button', sensitive: false };
    if (code.includes('const deepAt =')) return overrides.pointMeta?.() ?? { x: 5, y: 6, tag: 'button', label: 'Button', sensitive: false };
    if (code.includes('sensitive: SENSITIVE_FIELD.test(meta)')) return overrides.activeField?.() ?? { tag: 'input', type: 'text', name: 'q', label: 'Search', sensitive: false, formMethod: 'get' };
    if (code.includes('const fire = () =>')) return overrides.fill?.() ?? { filled: 'input', value: 'ok' };
    if (code.includes('PointerEvent("pointerdown"')) return overrides.domClick?.() ?? { ok: true, tag: 'button', button: 'left' };
    if (code.includes('const query = ') && code.includes('shadowDomTraversed')) return overrides.find?.() ?? { matches: ['- button "Go" [ref_1]'], more: false, shadowDomTraversed: true };
    if (code.includes('const wanted = [')) return overrides.inspect?.() ?? { tag: 'a', attributes: { href: 'http://localhost:3000/', 'aria-label': 'Go' }, box: { x: 0, y: 0, width: 10, height: 10 }, styles: {}, text: 'Go', inShadowDom: false, isCanvas: false };
    return overrides.fallback?.() ?? { ok: true };
  };
}

test('automatic login takeover blocks input and return requires a fresh observation', async (t) => {
  const { fake, instance, agent, sender } = setup(t);
  let login = true;
  fake.isolated = scriptHandler({
    snapshot: () => login
      ? { url: 'http://localhost:3000/login', passwordFields: [{ name: 'password' }], otpFields: [], textFields: [], captcha: {}, dialogs: [], headings: ['Sign in'], buttons: ['Sign in'], text: 'Sign in' }
      : { url: 'http://localhost:3000/app', passwordFields: [], otpFields: [], textFields: [], captcha: {}, dialogs: [], headings: [], buttons: [], text: '' },
    readPage: () => ({ text: 'Dashboard', truncated: false, title: 'App', url: 'http://localhost:3000/app', refs: 0 }),
  });
  await agent.navigate('http://localhost:3000/login');
  let state = await instance.call(sender, 'preview-state', { sessionId: 's1' });
  assert.equal(state.takeover?.status, 'waiting_user');
  assert.equal(state.takeover?.automatic, true);
  assert.equal(state.takeover?.kind, 'login');
  assert.equal(state.lastDetection?.needed, true);
  await assert.rejects(agent.click({ selector: 'button' }), /under user control/);
  login = false;
  await instance.call(sender, 'preview-takeover-return', { sessionId: 's1' });
  await assert.rejects(agent.click({ selector: 'button' }), /Observe it again/);
  const observed = await agent.readPage();
  assert.match(observed.text, /Dashboard/);
  const clicked = await agent.click({ selector: 'button' });
  assert.equal(clicked.clicked, 'Button');
  state = await instance.call(sender, 'preview-state', { sessionId: 's1' });
  assert.equal(state.actionReceipts.at(-1).kind, 'click');
  assert.equal(state.actionReceipts.at(-1).schemaVersion, 1);
});

test('cancelled takeover also requires a fresh observation before mutating actions', async (t) => {
  const { fake, instance, agent, sender } = setup(t);
  fake.isolated = scriptHandler();
  await agent.navigate('http://localhost:3000/');
  const pending = agent.takeover({ reason: 'Finish login', pendingAction: 'click save' });
  await new Promise((resolve) => setImmediate(resolve));
  await instance.call(sender, 'preview-takeover-cancel', { sessionId: 's1' });
  assert.deepEqual(await pending, { resumed: false, status: 'cancelled' });
  await assert.rejects(agent.click({ selector: 'button' }), /Observe it again/);
  await agent.readPage();
  assert.equal((await agent.click({ selector: 'button' })).clicked, 'Button');
});

test('consequential clicks issue one-time, target-bound approval tokens', async (t) => {
  const { fake, instance, agent } = setup(t);
  fake.isolated = scriptHandler({ locate: () => ({ x: 10, y: 10, tag: 'button', label: 'Delete account', type: 'button', sensitive: false }) });
  await agent.navigate('http://localhost:3000/');
  const first = await agent.click({ selector: '#delete' });
  assert.equal(first.requiresApproval, true);
  assert.equal(first.risk.code, 'delete');
  assert.equal(typeof first.approvalToken, 'string');
  assert.equal(first.clicked, null);
  // A token is bound to the exact action target.
  const wrongTarget = await agent.click({ selector: '#other', approvalToken: first.approvalToken });
  assert.equal(wrongTarget.requiresApproval, true);
  // A bogus token is refused and a fresh token is issued.
  const bogus = await agent.click({ selector: '#delete', approvalToken: 'not-a-token' });
  assert.equal(bogus.requiresApproval, true);
  assert.notEqual(bogus.approvalToken, 'not-a-token');
  const allowed = await agent.click({ selector: '#delete', approvalToken: bogus.approvalToken });
  assert.equal(allowed.clicked, 'Delete account');
  assert.equal(allowed.synthetic, true);
  // One-time: replaying the consumed token asks for approval again.
  const replay = await agent.click({ selector: '#delete', approvalToken: bogus.approvalToken });
  assert.equal(replay.requiresApproval, true);
  const state = await instance.call(fake.sender(), 'preview-state', { sessionId: 's1' });
  assert.equal(state.actionReceipts.at(-1).kind, 'click');
});

test('type/press/fill classify submissions and choices, and sensitive fields require takeover', async (t) => {
  const { fake, agent } = setup(t);
  let active = { tag: 'input', type: 'email', name: 'email', label: 'Email', sensitive: false, formMethod: 'post' };
  let located = { x: 10, y: 10, tag: 'input', type: 'text', label: 'Email', sensitive: false };
  let fillResult = () => ({ filled: 'input', value: 'ok' });
  fake.isolated = scriptHandler({
    activeField: () => active,
    locate: () => located,
    fill: () => fillResult(),
  });
  await agent.navigate('http://localhost:3000/');

  const typedRisk = await agent.type({ text: 'a@b.c', selector: '#email', submit: true });
  assert.equal(typedRisk.requiresApproval, true);
  assert.equal(typedRisk.risk.code, 'send');
  const typed = await agent.type({ text: 'a@b.c', selector: '#email', submit: true, approvalToken: typedRisk.approvalToken });
  assert.equal(typed.typed, 5);

  active = { tag: 'input', type: 'text', name: 'note', label: 'Note', sensitive: false, formMethod: 'get' };
  const sensitiveType = await agent.type({ text: 'x', selector: '#email' });
  assert.ok(sensitiveType.typed >= 0);
  active = { tag: 'input', type: 'password', name: 'password', label: 'Password', sensitive: true };
  const refusedType = await agent.type({ text: 'hunter2', selector: '#password' });
  assert.equal(refusedType.requiresTakeover, true);
  assert.equal(refusedType.typed, 0);
  assert.ok(!fake.cdp.some(([method, params]) => method === 'Input.insertText' && params?.text === 'hunter2'));
  const refusedPress = await agent.press({ keys: 'Enter' });
  assert.equal(refusedPress.requiresTakeover, true);
  assert.deepEqual(refusedPress.pressed, []);

  active = { tag: 'input', type: 'text', name: 'q', label: 'Delete account', sensitive: false, formMethod: 'get' };
  const pressRisk = await agent.press({ keys: 'Enter' });
  assert.equal(pressRisk.requiresApproval, true);
  assert.equal(pressRisk.risk.code, 'delete');
  const pressOk = await agent.press({ keys: 'Enter', approvalToken: pressRisk.approvalToken });
  assert.deepEqual(pressOk.pressed, ['Enter']);
  assert.equal(pressOk.synthetic, true);

  located = { x: 10, y: 10, tag: 'select', type: 'select-one', label: 'Account action', sensitive: false };
  const selectRisk = await agent.fill({ selector: '#action', value: 'Delete account' });
  assert.equal(selectRisk.requiresApproval, true);
  assert.equal(selectRisk.risk.code, 'delete');
  const selectOk = await agent.fill({ selector: '#action', value: 'Delete account', approvalToken: selectRisk.approvalToken });
  assert.equal(selectOk.synthetic, true);

  fillResult = () => ({ error: 'This field is sensitive. Use preview_takeover and let the user enter it.', sensitive: true });
  const sensitiveFill = await agent.fill({ selector: '#password', value: 'secret' });
  assert.equal(sensitiveFill.requiresTakeover, true);
  assert.equal(sensitiveFill.sensitive, true);
});

test('developer-origin approval is session-scoped and bound to the approved origin at execution', async (t) => {
  const { fake, instance, agent } = setup(t);
  fake.isolated = scriptHandler();
  fake.cdpHook = (method) => method === 'Runtime.evaluate' ? { result: { type: 'string', value: 'token=abc123' } } : null;
  await agent.navigate('http://localhost:3000/');
  const origin = 'http://localhost:3000';
  await assert.rejects(agent.evaluate({ expression: '1+1', origin }), /not approved/);
  assert.equal(agent.grantDeveloperOrigin(origin), origin);
  const result = await agent.evaluate({ expression: '1+1', origin });
  assert.ok(result.text.includes('token=[redacted]'));
  assert.ok(!result.text.includes('abc123'));
  const other = instance.forSession({ id: 's2', cwd: instance._previews.get('s1').cwd }, { requestApproval: async () => true });
  await other.navigate('http://localhost:3000/');
  assert.equal(other.developerOrigin(origin), false, 'grant is not shared across sessions');
  await assert.rejects(other.evaluate({ expression: '1+1', origin }), /not approved/);
  const contents = instance._previews.get('s1').view.webContents;
  contents.url = 'http://127.0.0.1:3000/';
  await assert.rejects(agent.evaluate({ expression: '1+1', origin }), /origin changed/);
  await assert.rejects(agent.evaluate({ expression: '1+1' }), /not approved/);
  contents.url = 'http://localhost:3000/';
  await instance.call(fake.sender(), 'preview-developer-origin-revoke', { origin });
  assert.equal(agent.developerOrigin(origin), false);
  await assert.rejects(agent.evaluate({ expression: '1+1', origin }), /not approved/);
});

test('reads, console, network, evaluate and receipts redact secrets and URLs', async (t) => {
  const { fake, instance, agent } = setup(t);
  fake.isolated = scriptHandler({
    readPage: () => ({ text: 'Title\npassword=supersecret Authorization: Bearer abcdefghijklmnop', truncated: false, title: 'password=titlepass', url: 'http://localhost:3000/page?token=abc123&x=1', refs: 0 }),
    pageText: () => ({ text: 'Contact admin@example.com?password=hunter2', truncated: false, title: 'App', url: 'http://localhost:3000/page?access_token=abc123' }),
    find: () => ({ matches: ['- textbox "token=findsecret" [ref_1]'], more: false, shadowDomTraversed: true }),
    inspect: () => ({ tag: 'a', attributes: { href: 'http://localhost:3000/x?token=hrefsecret', 'aria-label': 'password=labelsecret' }, box: { x: 0, y: 0, width: 5, height: 5 }, styles: {}, text: 'password=inspectsecret', inShadowDom: false, isCanvas: false }),
    locate: () => ({ x: 10, y: 10, tag: 'button', label: 'Send token=clicksecret', type: 'button', sensitive: false }),
  });
  await agent.navigate('http://localhost:3000/');
  const page = await agent.readPage();
  assert.ok(!page.text.includes('supersecret'));
  assert.ok(!page.text.includes('abcdefghijklmnop'));
  assert.ok(!page.title.includes('titlepass'));
  assert.ok(!page.url.includes('abc123'));
  const text = await agent.pageText();
  assert.ok(text.text.includes('admin@example.com'));
  assert.ok(!text.text.includes('hunter2'));
  assert.ok(!text.url.includes('abc123'));
  const found = await agent.find({ query: 'token' });
  assert.ok(!found.matches.join(' ').includes('findsecret'));
  const inspected = await agent.inspect({ selector: 'a' });
  assert.ok(!JSON.stringify(inspected).includes('hrefsecret'));
  assert.ok(!JSON.stringify(inspected).includes('labelsecret'));
  assert.ok(!JSON.stringify(inspected).includes('inspectsecret'));

  const clicked = await agent.click({ selector: '#send', approved: true });
  assert.equal(clicked.clicked, 'Send token=clicksecret');

  const entry = instance._previews.get('s1');
  entry.console.push({ level: 'error', text: 'Authorization: Bearer console-secret-token', url: 'http://localhost:3000/a?token=console-secret', line: 1 });
  entry.network.push({ method: 'GET', url: 'http://localhost:3000/api?access_token=network-secret', status: 500, failed: 'password=network-secret', type: 'Fetch' });
  const logs = agent.consoleMessages({});
  assert.ok(!JSON.stringify(logs).includes('console-secret'));
  const network = agent.networkRequests({});
  assert.ok(!JSON.stringify(network).includes('network-secret'));

  const state = await instance.call(fake.sender(), 'preview-state', { sessionId: 's1' });
  const receipt = state.actionReceipts.at(-1);
  assert.ok(!JSON.stringify(receipt).includes('clicksecret'));
  assert.ok(!JSON.stringify(state).includes('console-secret'));
});

test('off-screen hover, wheel and scroll disclose synthetic DOM input', async (t) => {
  const { fake, agent } = setup(t);
  fake.isolated = scriptHandler({ fallback: () => ({ ok: true }) });
  await agent.navigate('http://localhost:3000/');
  assert.equal((await agent.hover({ selector: '#a' })).synthetic, true);
  assert.equal((await agent.wheel({ deltaY: 200 })).synthetic, true);
  const scrolled = await agent.scroll({ selector: '#a' });
  assert.equal(scrolled.synthetic, true);
  const pressed = await agent.press({ keys: 'Tab' });
  assert.equal(pressed.synthetic, true);
});

test('chrome-devtools CDP activity drives the visible cursor, glow and HUD state for a tab', async (t) => {
  const { fake, instance, agent } = setup(t);
  const cursorScripts = [];
  const base = scriptHandler();
  fake.isolated = (code, gesture) => {
    if (code.includes('__agentic_studio_preview_cursor__')) cursorScripts.push(code);
    return base(code, gesture);
  };
  await agent.navigate('http://localhost:3000/');
  const entry = instance._previews.get('s1');
  const key = entry.tabId;

  await instance.devtools.activity(key, { phase: 'start', action: 'Click', kind: 'click', x: 42, y: 24, pulse: true });
  assert.equal(entry.agentActivity.active, true);
  assert.equal(entry.agentActivity.action, 'Click');
  assert.equal(entry.agentActivity.kind, 'click');
  assert.equal(entry.agentActivity.x, 42);
  assert.equal(entry.agentActivity.y, 24);
  assert.equal(entry.agentActivity.pulse, true);
  assert.deepEqual(entry.cursor, { x: 42, y: 24 });
  assert.ok(cursorScripts.at(-1).includes('const state = "working"'));
  assert.ok(cursorScripts.at(-1).includes('const x = 42;'));
  assert.ok(cursorScripts.at(-1).includes('const y = 24;'));
  const working = instance.snapshot('s1');
  assert.equal(working.agentActivity.active, true);
  assert.equal(working.agentActivity.kind, 'click');
  assert.equal(working.tabs.find((tab) => tab.id === key).agentActivity.kind, 'click');

  // Drag move updates the position and kind without restarting the action.
  await instance.devtools.activity(key, { phase: 'move', action: 'Drag', kind: 'drag', x: 60, y: 70 });
  assert.equal(entry.agentActivity.active, true);
  assert.equal(entry.agentActivity.kind, 'drag');
  assert.equal(entry.agentActivity.x, 60);
  assert.equal(entry.agentActivity.y, 70);
  assert.ok(cursorScripts.at(-1).includes('const x = 60;'));
  assert.ok(cursorScripts.at(-1).includes('const y = 70;'));

  await instance.devtools.activity(key, { phase: 'end', x: 60, y: 70 });
  assert.equal(entry.agentActivity.active, false);
  assert.equal(entry.agentActivity.failed, false);
  assert.ok(cursorScripts.at(-1).includes('const state = "complete"'));
  assert.equal(instance.snapshot('s1').agentActivity.active, false);

  // A slow completion from an earlier action cannot clear a newer action.
  await instance.devtools.activity(key, { phase: 'start', action: 'Click', kind: 'click', x: 5, y: 6, pulse: true });
  const finishing = instance.devtools.activity(key, { phase: 'end' });
  await instance.devtools.activity(key, { phase: 'start', action: 'Type', kind: 'type', x: 7, y: 8 });
  await finishing;
  assert.equal(entry.agentActivity.active, true, 'newer action stays active');
  assert.equal(entry.agentActivity.action, 'Type');
  await instance.devtools.activity(key, { phase: 'fail', x: 7, y: 8 });
  assert.equal(entry.agentActivity.active, false);
  assert.equal(entry.agentActivity.failed, true);
  assert.ok(cursorScripts.at(-1).includes('const state = "failed"'));
});

test('automatic takeover classifier covers login, MFA, CAPTCHA, consent, permission and modal prompts', () => {
  const { classifyTakeoverSnapshot, authWallFromUrl } = require('../electron/browser-takeover-detector.cjs');
  const empty = { url: 'https://example.com/', passwordFields: [], otpFields: [], textFields: [], captcha: {}, dialogs: [], headings: [], buttons: [], text: '' };

  assert.equal(classifyTakeoverSnapshot(empty).needed, false);
  // Ordinary search form must not be misclassified as an auth wall.
  const search = classifyTakeoverSnapshot({ ...empty, textFields: [{ name: 'q', type: 'search', placeholder: 'Search' }], buttons: ['Search'], text: 'Search the site' });
  assert.equal(search.needed, false);

  const password = classifyTakeoverSnapshot({ ...empty, passwordFields: [{ name: 'password', type: 'password' }] });
  assert.equal(password.needed, true);
  assert.equal(password.kind, 'login');

  const otp = classifyTakeoverSnapshot({ ...empty, url: 'https://example.com/verify', otpFields: [{ name: 'otp', type: 'text', autocomplete: 'one-time-code' }] });
  assert.equal(otp.kind, 'mfa');
  assert.ok(otp.signals.includes('otp_field'));

  const mfaPrompt = classifyTakeoverSnapshot({ ...empty, headingText: '', headings: ['Two-factor authentication'], text: 'Enter the code from your authenticator app' });
  assert.equal(mfaPrompt.kind, 'mfa');

  const captchaWidget = classifyTakeoverSnapshot({ ...empty, captcha: { found: true, matches: ['iframe[src*="recaptcha"]'] } });
  assert.equal(captchaWidget.kind, 'captcha');
  assert.ok(captchaWidget.signals.includes('captcha_widget'));

  const captchaPrompt = classifyTakeoverSnapshot({ ...empty, dialogs: [{ label: 'Security check', text: 'Verify you are human', buttons: ['Continue'] }] });
  assert.equal(captchaPrompt.kind, 'captcha');

  const consent = classifyTakeoverSnapshot({ ...empty, dialogs: [{ label: 'We use cookies', text: 'Accept all cookies to continue', buttons: ['Accept all', 'Reject all'] }] });
  assert.equal(consent.kind, 'consent');
  assert.ok(consent.signals.includes('consent_dialog'));

  const permission = classifyTakeoverSnapshot({ ...empty, dialogs: [{ label: 'Allow access', text: 'This site wants to access your microphone', buttons: ['Allow', 'Block'] }] });
  assert.equal(permission.kind, 'permission');
  assert.ok(permission.signals.includes('permission_dialog'));

  const modal = classifyTakeoverSnapshot({ ...empty, url: 'https://example.com/modal', dialogs: [{ role: 'dialog', label: 'Session expired', text: 'Sign in again to continue', buttons: ['Sign in'] }] });
  assert.ok(['login', 'auth_wall'].includes(modal.kind));
  assert.equal(modal.needed, true);

  assert.equal(authWallFromUrl('https://example.com/oauth/authorize?client_id=1').segment, 'oauth');
  assert.equal(authWallFromUrl('https://example.com/app?next=/login'), null);
});
