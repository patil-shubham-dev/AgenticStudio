// P0 live verification: the OpenCode core in the real app UI against the user's
// running OpenCode service (Mode A attach). Flow: discover the live model list in
// the Model menu, select a free model, send a message, watch streaming growth,
// stop mid-turn, and verify the session created on the user's service is removed
// afterwards (set hash unchanged).
//
// Deviations from the older *-ui-test.mjs scripts, on purpose:
// - No integrity() gate: dist/ was produced here from the working tree (the
//   committed build-info.json describes a different upstream snapshot).
// - Windows executablePath (node_modules/electron/dist/electron.exe).
// - The user's service registration is read locally; the password never leaves
//   this process and is never printed.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { _electron as electron } from '../../tools/node_modules/playwright/index.mjs';

const root = path.resolve(import.meta.dirname, '..');
const project = path.dirname(root);
const evidence = path.join(project, 'analysis', `opencode-ui-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const profile = path.join(evidence, 'profile');
const workspace = path.join(profile, 'workspace');
await fs.mkdir(workspace, { recursive: true });

const atom = async (file, value) => { const p = path.join(profile, file); await fs.writeFile(`${p}.tmp`, JSON.stringify(value)); await fs.rename(`${p}.tmp`, p); };
await atom('preferences.json', { cwd: workspace, theme: 'light', mode: 'code', model: '', permission: 'auto', threadIds: [], onboarded: true });

// --- the user's OpenCode service: registration (password stays in memory), session set hashes
const registration = JSON.parse(await fs.readFile(path.join(process.env.USERPROFILE || process.env.HOME, '.local', 'state', 'opencode', 'service.json'), 'utf8'));
const auth = `Basic ${Buffer.from(`${registration.username || 'opencode'}:${registration.password}`).toString('base64')}`;
const sessions = async () => {
  const response = await fetch(`${registration.url}/api/session`, { headers: { authorization: auth } });
  if (!response.ok) throw new Error(`session list failed: HTTP ${response.status}`);
  const body = await response.json();
  const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : [];
  return list.map((s) => s.id).sort();
};
const hash = (ids) => createHash('sha256').update(ids.join('\n')).digest('hex');
const before = await sessions();
const beforeHash = hash(before);

const report = { at: new Date().toISOString(), service: registration.url, before: { sessions: before.length, hash: beforeHash }, checks: [], rendererErrors: [], consoleErrors: [], cleanupErrors: [], metrics: {}, passed: false };
let app, page, created = [];

const poll = async (fn, label, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return; } catch {} await new Promise((r) => setTimeout(r, 100)); } throw new Error(`Timed out: ${label}`); };

try {
  const executablePath = process.platform === 'win32' ? path.join(root, 'node_modules/electron/dist/electron.exe') : path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  const env = { ...process.env, CODE_DESKTOP_DATA: profile, CODE_DESKTOP_CORE: 'opencode' };
  delete env.ELECTRON_RUN_AS_NODE; delete env.CODE_DESKTOP_DEV_URL;
  app = await electron.launch({ args: [root], executablePath, env, timeout: 120000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => report.rendererErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') report.consoleErrors.push(m.text()); });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1324, 860));
  await page.waitForFunction(() => document.querySelector('[data-cds=ChatComposer]'));

  // 1. the sidebar names the running core
  await poll(async () => /OpenCode/.test(await page.locator('.sidebar, [data-sidebar], aside').first().innerText()), 'sidebar names OpenCode', 30000);
  report.checks.push('The sidebar names the running core (OpenCode)');

  // 2. the model menu lists the live provider models
  await poll(async () => (await page.locator('[data-cds=ModelSelector], button[aria-label="Model"]').count()) > 0, 'model trigger present', 30000);
  await page.locator('[data-cds=ModelSelector], button[aria-label="Model"]').first().click();
  await poll(async () => (await page.locator('[data-model-id]').count()) > 0, 'model menu lists options', 30000);
  const options = await page.locator('[data-model-id]').evaluateAll((items) => items.map((n) => ({ id: n.getAttribute('data-model-id'), text: n.innerText.trim(), checked: n.getAttribute('aria-checked') === 'true' })));
  report.metrics.modelOptions = options.map(({ id, text }) => ({ id, text }));
  assert.ok(options.length >= 1, 'the live model list is not empty');
  report.checks.push(`The Model menu lists ${options.length} live models from the running service`);

  // 3. select a free model when the live list has one
  const chosen = options.find((o) => /free/i.test(o.id) || /free/i.test(o.text)) ?? options[0];
  report.metrics.chosen = { id: chosen.id, text: chosen.text };
  await page.locator(`[data-model-id="${chosen.id.replaceAll('"', '\\"')}"]`).click();
  await poll(async () => (await page.locator('[data-model-id]').count()) === 0, 'model menu closed after selection');
  const triggerText = (await page.locator('[data-cds=ModelSelector], button[aria-label="Model"]').first().innerText()).trim();
  report.metrics.triggerText = triggerText;
  assert.ok(triggerText.length > 0, 'the trigger shows the selected model');
  report.checks.push(`Selecting "${chosen.id}" from the menu updates the composer model trigger`);

  // 4. send a long-output prompt; the live service either streams or answers 429
  const prompt = 'Write the numbers 1 to 300, one per line, with no other text.';
  await page.locator('[data-cds=ChatComposerEditor]').first().click();
  await page.keyboard.type(prompt);
  await page.keyboard.press('Enter');
  report.checks.push('Sending a chat message submits the turn to the running service');
  const assistant = page.locator('[data-cds=AssistantMessage]').last();
  const noticePattern = /usage limit|rate limit|limiting requests|Too many requests|renews in/i;
  const samples = [];
  let notice = '';
  const end = Date.now() + 90000;
  while (Date.now() < end) {
    const length = (await assistant.innerText().catch(() => '')).length;
    if (length && (!samples.length || length > samples.at(-1))) samples.push(length);
    const body = await page.locator('body').innerText().catch(() => '');
    const line = body.split('\n').find((l) => noticePattern.test(l));
    if (line) { notice = line.trim(); break; }
    if (samples.length >= 3 && samples.at(-1) > 40) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  report.metrics.streamSamples = samples;
  report.metrics.notice = notice;

  // Record sessions this run created as soon as the turn is underway, so a later
  // assertion failure still cleans them up (finally below deletes exactly these).
  const during = await sessions().catch(() => []);
  created = during.filter((id) => !before.includes(id));

  if (notice) {
    // 5a. the live free-tier 429 renders as a visible rate-limit notice
    assert.ok(samples.length === 0, 'no assistant text before the limit notice');
    report.checks.push(`The live rate-limit response renders in the transcript: "${notice}"`);
    await page.screenshot({ path: path.join(evidence, 'rate-limited.png') });
  } else {
    // 5b. streaming: the assistant text grows over time
    assert.ok(samples.length >= 2 && samples.at(-1) > samples[0], `streaming observed: ${JSON.stringify(samples)}`);
    report.checks.push(`Streaming text grows in the transcript (${samples[0]} to ${samples.at(-1)} chars in ${samples.length} samples)`);
    await page.screenshot({ path: path.join(evidence, 'streaming.png') });

    // 6. stop mid-turn
    const stopButton = page.locator('button[aria-label="Stop response"], button[aria-label="Stop"]').first();
    if (await stopButton.count()) {
      await stopButton.click();
      await poll(async () => (await page.locator('button[aria-label="Stop response"], button[aria-label="Stop"]').count()) === 0, 'stop control clears', 20000);
      await new Promise((r) => setTimeout(r, 800));
      report.metrics.afterStop = (await assistant.innerText().catch(() => '')).slice(0, 400);
      report.checks.push('Stop cancels the running turn (the stop control clears and the transcript settles)');
    } else {
      report.checks.push('Turn finished before a stop control appeared (stop not exercised)');
    }
    await page.screenshot({ path: path.join(evidence, 'stopped.png') });
  }

  // 7. sessions this run created are collected again here (a tool may create one
  // late); deletion and the set-hash assertion happen in finally, on every path.
  const after = await sessions();
  created = [...new Set([...created, ...after.filter((id) => !before.includes(id))])];
  report.metrics.createdSessions = created.length;

  assert.deepEqual(report.rendererErrors, [], 'no renderer page errors');
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
  if (page) await page.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
} finally {
  await app?.close().catch(() => {});
  for (const id of created) {
    try {
      const response = await fetch(`${registration.url}/api/session/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { authorization: auth } });
      if (!response.ok && response.status !== 404) report.cleanupErrors.push(`delete ${id}: HTTP ${response.status}`);
    } catch (error) {
      report.cleanupErrors.push(`delete ${id}: ${error.message}`);
    }
  }
  try {
    const done = await sessions();
    report.after = { sessions: done.length, hash: hash(done) };
    report.sessionSetUnchanged = done.length === before.length && done.every((id, index) => id === before[index]);
    if (report.sessionSetUnchanged) {
      report.checks.push(`The ${created.length} session(s) this run created were deleted; the service session set hash is unchanged`);
    } else {
      report.cleanupErrors.push(`session set changed: ${JSON.stringify(before)} -> ${JSON.stringify(done)}`);
    }
  } catch (error) {
    report.cleanupErrors.push(`session list: ${error.message}`);
  }
  report.passed &&= report.checks.some((c) => c.startsWith('Streaming text grows') || c.startsWith('The live rate-limit response')) && report.sessionSetUnchanged === true && report.cleanupErrors.length === 0;
  await fs.writeFile(path.join(evidence, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}
