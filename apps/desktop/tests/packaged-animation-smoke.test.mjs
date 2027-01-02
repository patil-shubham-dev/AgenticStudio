// Packaged animation smoke helpers and the deterministic app-server fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import {
  FIXTURE_PATH,
  allowedResourceError,
  createFixtureProfile,
  findPackagedApp,
  fixtureWrapperContent,
  parseCliArgs,
  usage,
} from '../scripts/packaged-animation-smoke.mjs';

test('parseCliArgs handles exe, report, screenshots, timeout and errors', () => {
  const defaults = parseCliArgs([], { cwd: 'C:/work', env: {} });
  assert.equal(defaults.errors.length, 0);
  assert.match(defaults.exe, /releases[\\/]Agentic Studio-win32-x64[\\/]Agentic Studio\.exe$/);
  assert.equal(defaults.timeoutMs, 90000);

  const parsed = parseCliArgs(['--exe', 'C:/installed/Agentic Studio.exe', '--report=out.json', '--screenshots', 'shots', '--timeout=45000', '--json', '--keep-profile'], { cwd: 'C:/work', env: {} });
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.exe, path.resolve('C:/work', 'C:/installed/Agentic Studio.exe'));
  assert.equal(parsed.reportPath, path.resolve('C:/work', 'out.json'));
  assert.equal(parsed.screenshotsDir, path.resolve('C:/work', 'shots'));
  assert.equal(parsed.timeoutMs, 45000);
  assert.equal(parsed.json, true);
  assert.equal(parsed.keepProfile, true);

  assert.ok(parseCliArgs(['--wat'], { cwd: 'C:/work', env: {} }).errors.some((error) => error.includes('Unknown argument')));
  assert.ok(parseCliArgs(['--timeout=abc'], { cwd: 'C:/work', env: {} }).errors.some((error) => error.includes('--timeout')));
  assert.equal(parseCliArgs(['--help'], { cwd: 'C:/work', env: {} }).help, true);
  const envExe = parseCliArgs([], { cwd: 'C:/work', env: { AGENTIC_STUDIO_EXE: 'C:/custom/Agentic Studio.exe' } });
  assert.equal(envExe.exe, path.resolve('C:/work', 'C:/custom/Agentic Studio.exe'));
  assert.match(usage(), /--exe/);
});

test('allowedResourceError tolerates only the pre-existing missing CSS links', () => {
  assert.equal(allowedResourceError({ url: 'file:///C:/assets/legacy-utilities.css', text: 'Failed to load resource: net::ERR_FILE_NOT_FOUND' }), 'pre-existing_missing_css_link');
  assert.equal(allowedResourceError({ url: 'file:///C:/assets/current-chat/layout.css', text: 'net::ERR_FILE_NOT_FOUND' }), 'pre-existing_missing_css_link');
  assert.equal(allowedResourceError({ url: 'file:///C:/assets/legacy-utilities.css', text: 'net::ERR_CONNECTION_REFUSED' }), null);
  assert.equal(allowedResourceError({ url: 'file:///C:/Users/x/resources/app.asar/dist/assets/clawd.json', text: 'net::ERR_FILE_NOT_FOUND' }), null);
  assert.equal(allowedResourceError({ url: 'file:///C:/assets/animation.css', text: 'Failed to load resource: net::ERR_FILE_NOT_FOUND' }), null);
  assert.equal(allowedResourceError({ url: 'file:///C:/x/foo.woff2', errorText: 'net::ERR_ABORTED' }), null);
});

test('findPackagedApp requires the executable and resources/app.asar', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-anim-find-'));
  try {
    const appDir = path.join(root, 'Agentic Studio-win32-x64');
    fs.mkdirSync(path.join(appDir, 'resources'), { recursive: true });
    const exe = path.join(appDir, 'Agentic Studio.exe');
    fs.writeFileSync(exe, 'placeholder');
    assert.equal(findPackagedApp(exe).error, 'app_asar_missing');
    fs.writeFileSync(path.join(appDir, 'resources', 'app.asar'), 'placeholder');
    const found = findPackagedApp(exe);
    assert.equal(found.error, null);
    assert.equal(found.packaged, true);
    assert.equal(findPackagedApp(path.join(root, 'missing.exe')).error, 'executable_missing');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createFixtureProfile seeds an isolated Code home and fixture wrapper', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-anim-profile-'));
  try {
    const seeded = createFixtureProfile(profile);
    const prefs = JSON.parse(fs.readFileSync(path.join(profile, 'preferences.json'), 'utf8'));
    assert.equal(prefs.cwd, seeded.workspace);
    assert.equal(prefs.model, 'fixture');
    assert.equal(prefs.mode, 'code');
    assert.equal(prefs.onboarded, true);
    assert.equal(fs.existsSync(path.join(profile, 'workspaces', 'chat')), true);
    assert.equal(fs.existsSync(path.join(profile, 'workspaces', 'cowork')), true);
    assert.equal(fs.existsSync(seeded.codexHome), true);
    const wrapper = fixtureWrapperContent('C:\\node.exe', 'C:\\fixture.cjs');
    assert.match(wrapper, /^@echo off\r\n/);
    assert.match(wrapper, /"C:\\node\.exe" "C:\\fixture\.cjs" %\*/);
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('animation fixture runs the minimal app-server protocol and streams fixture:hold', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-anim-fixture-'));
  const child = spawn(process.execPath, [FIXTURE_PATH], {
    env: { ...process.env, CODE_DESKTOP_DATA: profile, CODEX_HOME: path.join(profile, 'codex-home'), CODEX_ANIMATION_HOLD_CHUNKS: '3', CODEX_ANIMATION_HOLD_MS: '40' },
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const lines = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += String(chunk);
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const waitFor = async (predicate, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = lines.find(predicate);
      if (found) return found;
      await delay(20);
    }
    throw new Error('fixture response timeout');
  };
  try {
    send({ id: 1, method: 'initialize', params: {} });
    const init = await waitFor((line) => line.id === 1);
    assert.equal(init.result.userAgent, 'codex-animation-fixture/1');
    assert.equal(init.result.codexHome, path.join(profile, 'codex-home'));
    send({ id: 2, method: 'thread/start', params: { cwd: profile } });
    const started = await waitFor((line) => line.id === 2);
    const threadId = started.result.thread.id;
    assert.equal(started.result.thread.historyMode, 'paginated');
    send({ id: 3, method: 'turn/start', params: { threadId, input: [{ type: 'text', text: 'fixture:hold' }] } });
    const turnStarted = await waitFor((line) => line.id === 3);
    const turnId = turnStarted.result.turn.id;
    await waitFor((line) => line.method === 'item/agentMessage/delta' && line.params.itemId === `reply-${turnId}`);
    const completed = await waitFor((line) => line.method === 'turn/completed' && line.params.turn.id === turnId);
    assert.equal(completed.params.turn.status, 'completed');
    assert.equal(completed.params.turn.items.at(-1).text.split('\n\n').filter(Boolean).length, 3);
    send({ id: 4, method: 'thread/list', params: {} });
    const listed = await waitFor((line) => line.id === 4);
    assert.equal(listed.result.data.some((thread) => thread.id === threadId), true);
    send({ id: 5, method: 'turn/start', params: { threadId, input: [{ type: 'text', text: 'fixture:complete' }] } });
    const quick = await waitFor((line) => line.method === 'turn/completed' && line.params.turn.id !== turnId);
    assert.equal(quick.params.turn.status, 'completed');
    send({ id: 6, method: 'wat/method', params: {} });
    const unknown = await waitFor((line) => line.id === 6);
    assert.equal(unknown.error.code, -32601);
  } finally {
    child.kill();
    await delay(100);
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
