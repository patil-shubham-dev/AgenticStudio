// P0 deterministic rate-limit verification: the app attaches (via
// XDG_STATE_HOME registration) to a loopback fake of the OpenCode 2.2.6 service
// whose prompt route answers the free tier's 429 with retryAfterMs. The real UI
// must show the rate-limit notice, and the bridge must have called the measured
// v2 routes (session create, model sync, prompt). The user's real service is
// never touched.
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { _electron as electron } from '../../tools/node_modules/playwright/index.mjs';

const root = path.resolve(import.meta.dirname, '..');
const project = path.dirname(root);
const evidence = path.join(project, 'analysis', `opencode-ratelimit-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const profile = path.join(evidence, 'profile');
const stateHome = path.join(evidence, 'state');
await fs.mkdir(path.join(profile, 'workspace'), { recursive: true });
await fs.mkdir(path.join(stateHome, 'opencode'), { recursive: true });
const atom = async (file, value) => { await fs.writeFile(`${file}.tmp`, JSON.stringify(value)); await fs.rename(`${file}.tmp`, file); };
await atom(path.join(profile, 'preferences.json'), { cwd: path.join(profile, 'workspace'), theme: 'light', mode: 'code', model: '', permission: 'auto', threadIds: [], onboarded: true });

// ---- the fake 2.2.6-compatible service (measured shapes: index.js fetchProviders, v2.js)
const hits = [];
const sockets = new Set();
let session = null;
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    hits.push({ method: req.method, path: req.url, auth: /^Basic /.test(req.headers.authorization ?? ''), body: raw.slice(0, 200) });
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const send = (body) => json(200, { location: 'local', data: body });
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/info') return json(200, { version: '2.2.6', pid: process.pid });
    if (url.pathname === '/global/health') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>OpenCode</title>'); }
    if (url.pathname === '/api/event') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':ok\n\n'); sockets.add(res); req.on('close', () => sockets.delete(res)); return; }
    if (url.pathname === '/api/model') return send([{ providerID: 'fake', modelID: 'fake-free', name: 'Fake Free', status: 'available', variants: [] }]);
    if (url.pathname === '/api/model/default') return send({ providerID: 'fake', modelID: 'fake-free' });
    if (url.pathname === '/api/provider') return send([{ id: 'fake', name: 'Fake Provider' }]);
    if (url.pathname === '/api/config') return send({});
    if (url.pathname === '/api/session' && req.method === 'GET') return send(session ? [session] : []);
    if (url.pathname === '/api/session' && req.method === 'POST') { session = { id: 'ses_p0_fake', directory: profile, time: { created: Date.now() }, title: 'P0 rate limit' }; return send(session); }
    if (/^\/api\/session\/[^/]+$/.test(url.pathname)) return send(session ?? { id: 'ses_p0_fake' });
    if (/\/prompt$/.test(url.pathname)) {
      // The measured free-tier 429: retryAfterMs on the error body the bridge reads (v2.js httpRateLimit).
      return json(429, { type: 'rate_limit', message: 'Free usage limit reached. Free models work in OpenCode; subscribe to OpenCode Go to keep going.', retryAfterMs: 3600000, data: { type: 'rate_limit', message: 'Free usage limit reached.', retryAfterMs: 3600000 } });
    }
    if (/\/model$|\/agent$/.test(url.pathname)) return send({});
    return send({});
  });
})
;
await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
const serviceUrl = `http://127.0.0.1:${fake.address().port}`;
await atom(path.join(stateHome, 'opencode', 'service.json'), { url: serviceUrl, password: 'p0-fake-password' });

const report = { at: new Date().toISOString(), service: serviceUrl, checks: [], rendererErrors: [], metrics: {}, passed: false };
let app, page;
const poll = async (fn, label, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return; } catch {} await new Promise((r) => setTimeout(r, 100)); } throw new Error(`Timed out: ${label}`); };

try {
  const executablePath = process.platform === 'win32' ? path.join(root, 'node_modules/electron/dist/electron.exe') : path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  const env = { ...process.env, CODE_DESKTOP_DATA: profile, CODE_DESKTOP_CORE: 'opencode', XDG_STATE_HOME: stateHome };
  delete env.ELECTRON_RUN_AS_NODE; delete env.CODE_DESKTOP_DEV_URL;
  app = await electron.launch({ args: [root], executablePath, env, timeout: 120000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => report.rendererErrors.push(e.message));
  await page.waitForFunction(() => document.querySelector('[data-cds=ChatComposer]'));

  await poll(async () => /OpenCode/.test(await page.locator('.sidebar, [data-sidebar], aside').first().innerText()), 'sidebar names OpenCode', 45000);
  report.checks.push('The app attaches to the registered service (sidebar names OpenCode)');

  await poll(async () => (await page.locator('[data-cds=ModelSelector], button[aria-label="Model"]').count()) > 0, 'model trigger present', 30000);
  await page.locator('[data-cds=ModelSelector], button[aria-label="Model"]').first().click();
  await poll(async () => (await page.locator('[data-model-id="fake/fake-free"]').count()) > 0, 'fake model listed', 30000);
  report.metrics.models = await page.locator('[data-model-id]').evaluateAll((items) => items.map((n) => n.getAttribute('data-model-id')));
  await page.locator('[data-model-id="fake/fake-free"]').click();
  await poll(async () => (await page.locator('[data-model-id]').count()) === 0, 'menu closed');
  report.checks.push('The fake service’s model list renders and selects in the Model menu');

  await page.locator('[data-cds=ChatComposerEditor]').first().click();
  await page.keyboard.type('ping');
  await page.keyboard.press('Enter');

  const pattern = /temporarily limiting|Too many requests|renews in|usage limit/i;
  let notice = '';
  await poll(async () => {
    const body = await page.locator('body').innerText();
    notice = body.split('\n').find((line) => pattern.test(line)) ?? '';
    return notice.length > 0;
  }, 'rate-limit notice visible', 90000);
  report.metrics.notice = notice;
  report.metrics.limitLines = (await page.locator('body').innerText()).split('\n').filter((line) => /limit|renews/i.test(line)).slice(0, 8);
  report.checks.push(`The scripted 429 renders in the UI: "${notice.slice(0, 160)}"`);
  const renews = /renews in/i.test(await page.locator('body').innerText());
  report.metrics.renews = renews;
  if (renews) report.checks.push('The notice carries the bridge’s renews-in message (retryAfterMs rendered)');
  await page.screenshot({ path: path.join(evidence, 'rate-limited.png') });

  const paths = hits.map((hit) => `${hit.method} ${hit.path.split('?')[0]}`);
  report.metrics.routes = [...new Set(paths)];
  assert.ok(paths.includes('POST /api/session'), 'session create reached the service');
  assert.ok(paths.some((p) => /^POST \/api\/session\/[^/]+\/prompt$/.test(p)), 'prompt reached the service');
  assert.ok(hits.every((hit) => hit.auth), 'every bridge request carries Basic auth');
  report.checks.push(`The bridge used the measured v2 routes (${report.metrics.routes.length} unique) with Basic auth`);
  assert.deepEqual(report.rendererErrors, []);
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
  if (page) await page.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
} finally {
  await app?.close().catch(() => {});
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => fake.close(resolve));
  await fs.writeFile(path.join(evidence, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}
