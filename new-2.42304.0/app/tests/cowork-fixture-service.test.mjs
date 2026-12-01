import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { connectCoworkPipe } from '../electron/cowork-runtime/windows-service.cjs';
import { connectWindowsCoworkVm } from '../electron/cowork-runtime/windows-vm.mjs';

const require = createRequire(import.meta.url);
const { CoworkFixtureService, REAL_PIPE, redactCoworkParams } = require('../scripts/cowork-fixture-service.cjs');

test('Cowork fixture never impersonates the installed service pipe', () => {
  assert.throws(() => new CoworkFixtureService({ pipeName: REAL_PIPE }), /impersonate/);
});

test('Cowork fixture redacts tokens, environment credentials, and authorization headers', () => {
  const redacted = redactCoworkParams({
    oauthToken: 'tok-live',
    authorization: 'Bearer abc',
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'env-live', PATH: 'C:\\bin' },
    nested: [{ apiKey: 'sk-live' }],
  });
  assert.deepEqual(redacted, {
    oauthToken: '[redacted]',
    authorization: '[redacted]',
    env: { CLAUDE_CODE_OAUTH_TOKEN: '[redacted]', PATH: 'C:\\bin' },
    nested: [{ apiKey: '[redacted]' }],
  });
  assert.equal(JSON.stringify(redacted).includes('tok-live'), false);
  assert.equal(JSON.stringify(redacted).includes('env-live'), false);
});

test('Cowork fixture drives the observed lifecycle over a named pipe', async t => {
  const logs = [];
  const pipeName = `\\\\.\\pipe\\openclaude-cowork-test-${process.pid}-${Date.now()}`;
  const service = new CoworkFixtureService({ pipeName, log: entry => logs.push(entry) });
  service.on('error', () => {});
  await service.start();
  t.after(() => service.stop());
  const result = await connectWindowsCoworkVm({
    connect: options => connectCoworkPipe({ ...options, pipeName }),
    userDataName: 'tester',
    userDataRoot: 'local',
  });
  t.after(() => result.close());

  const stdout = [], exits = [], stopped = [];
  await result.vm.setEventCallbacks(
    (id, data) => stdout.push([id, data]),
    () => {}, (id, code, signal) => exits.push([id, code, signal]), () => {}, () => {}, () => {}, () => {});
  result.events.on('vmStopped', () => stopped.push(true));

  assert.deepEqual(await result.vm.startVM('C:\\cowork.vhdx', 4, 2), {});
  assert.equal(await result.vm.isGuestConnected(), true);
  assert.deepEqual(await result.vm.installSdk('sdk/1.2.3', '1.2.3'), { installed: true });

  await result.vm.spawn('p1', 'echo', 'echo', [], '/work',
    { CLAUDE_CODE_OAUTH_TOKEN: 'env-secret-value' }, { work: { path: 'work', mode: 'rwd' } },
    false, ['example.com'], false, true, 'tok-secret-value');
  await result.vm.writeStdin('p1', 'hello\n');
  assert.deepEqual(await result.vm.isProcessRunning('p1'), true);
  assert.deepEqual(await result.vm.sendGuestResponse('p1', { ok: true }), { accepted: true });
  assert.deepEqual(await result.vm.kill('p1', 'SIGTERM'), {});
  assert.deepEqual(stdout, [['p1', 'spawned echo\n'], ['p1', 'hello\n']]);
  assert.deepEqual(exits, [['p1', 143, 'SIGTERM']]);
  assert.equal(await result.vm.isProcessRunning('p1'), false);

  await result.vm.stopVM(true);
  assert.deepEqual(stopped, [true]);
  assert.deepEqual(logs.slice(0, 3).map(entry => entry.method), ['configure', 'subscribeEvents', 'startVM']);
  const serialized = JSON.stringify(logs);
  assert.equal(serialized.includes('tok-secret-value'), false);
  assert.equal(serialized.includes('env-secret-value'), false);
  assert.deepEqual(logs.find(entry => entry.method === 'spawn').params.additionalMounts, { work: { path: 'work', mode: 'rwd' } });
});
