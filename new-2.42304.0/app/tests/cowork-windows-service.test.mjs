import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  CoworkWindowsService,
  PIPE_NAME,
  assertPipeName,
  isWindowsAppsPath,
  serviceIdentityFromEnv,
  serviceStartPlan,
  verifyServiceIdentity,
} = require('../electron/cowork-runtime/windows-service.cjs');

const HASH = 'a'.repeat(64);

test('Cowork service uses the observed service name and named pipe', () => {
  assert.equal(PIPE_NAME, '\\\\.\\pipe\\cowork-vm-service');
  assert.deepEqual(serviceStartPlan(), { command: 'sc.exe', args: ['start', 'CoworkVMService'], windowsHide: true });
  assert.equal(assertPipeName(PIPE_NAME), undefined);
  assert.throws(() => assertPipeName('C:\\temp\\cowork.sock'), /pipe name/);
  assert.throws(() => assertPipeName('\\\\.\\pipe\\..\\evil'), /pipe name/);
});

test('Cowork service refuses the installed signed Claude service', async () => {
  const installed = 'C:\\Program Files\\WindowsApps\\Claude_5.11492.5.0_x64__pzs8sxrjxfjjc\\cowork-svc.exe';
  assert.equal(isWindowsAppsPath(installed), true);
  await assert.rejects(
    () => verifyServiceIdentity({ executablePath: installed, expectedSha256: HASH, platform: 'win32' }),
    /untrusted clone/,
  );
});

test('Cowork service identity requires an absolute path, hash pin, and unlinked file', async () => {
  await assert.rejects(() => verifyServiceIdentity({ executablePath: 'cowork-svc.exe', expectedSha256: HASH, platform: 'win32' }), /absolute/);
  await assert.rejects(() => verifyServiceIdentity({ executablePath: 'C:\\clone\\cowork-svc.exe', expectedSha256: 'nope', platform: 'win32' }), /hash pin/);
  await assert.rejects(() => verifyServiceIdentity({
    executablePath: 'C:\\clone\\cowork-svc.exe', expectedSha256: HASH, platform: 'win32',
    realpath: async () => 'C:\\elsewhere\\cowork-svc.exe',
    stat: async () => ({ isFile: () => true, size: 10 }),
    hashFile: async () => HASH,
  }), /link/);
  await assert.rejects(() => verifyServiceIdentity({
    executablePath: 'C:\\clone\\cowork-svc.exe', expectedSha256: HASH, platform: 'win32',
    realpath: async file => file,
    stat: async () => ({ isFile: () => true, size: 10 }),
    hashFile: async () => 'b'.repeat(64),
  }), /pinned hash/);
  assert.deepEqual(await verifyServiceIdentity({
    executablePath: 'C:\\clone\\cowork-svc.exe', expectedSha256: HASH, platform: 'win32',
    realpath: async file => file,
    stat: async () => ({ isFile: () => true, size: 10 }),
    hashFile: async () => HASH.toUpperCase(),
  }), { executablePath: 'C:\\clone\\cowork-svc.exe', sha256: HASH.toUpperCase(), bytes: 10 });
});

test('Cowork service identity configuration fails closed when unpinned', () => {
  assert.throws(() => serviceIdentityFromEnv({}), /OPENCLAUDE_COWORK_SERVICE/);
  assert.deepEqual(serviceIdentityFromEnv({
    OPENCLAUDE_COWORK_SERVICE: 'C:\\clone\\cowork-svc.exe',
    OPENCLAUDE_COWORK_SERVICE_SHA256: HASH,
  }), { executablePath: 'C:\\clone\\cowork-svc.exe', expectedSha256: HASH });
});

test('Cowork Windows service verifies identity before it connects', async () => {
  const connected = [], verified = [];
  const identity = { executablePath: 'C:\\clone\\cowork-svc.exe', expectedSha256: HASH };
  const client = new EventEmitter();
  client.request = async (method, params) => ({ method, params });
  const service = new CoworkWindowsService({
    platform: 'win32',
    requireIdentity: true,
    verifyIdentity: async value => { verified.push(value); return { ...value, sha256: HASH, bytes: 10 }; },
    connect: async options => { connected.push(options); return client; },
  });
  await assert.rejects(() => service.open(), /identity is required/);
  const events = [];
  service.on('event', event => events.push(event));
  await service.open({ identity, pipeName: PIPE_NAME });
  assert.deepEqual(verified, [identity]);
  assert.deepEqual(connected, [{ pipeName: PIPE_NAME }]);
  assert.deepEqual(await service.request('isRunning'), { method: 'isRunning', params: {} });
  client.emit('event', { type: 'ready' });
  assert.deepEqual(events, [{ type: 'ready' }]);
  await service.close();
  await assert.rejects(() => service.request('isRunning'), /not open/);
});

test('Cowork Windows service fails closed without a connector', async () => {
  const service = new CoworkWindowsService({ platform: 'win32', connect: null });
  await assert.rejects(() => service.open(), /connector/);
});
