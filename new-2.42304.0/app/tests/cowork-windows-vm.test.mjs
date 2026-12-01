import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { connectWindowsCoworkVm } from '../electron/cowork-runtime/windows-vm.mjs';

function fakeRpc() {
  const rpc = new EventEmitter();
  rpc.requests = [];
  rpc.closed = false;
  rpc.request = async (method, params) => {
    rpc.requests.push([method, params]);
    if (method === 'isGuestConnected') return { connected: true };
    if (method === 'isRunning') return { running: true };
    if (method === 'isProcessRunning') return { running: true };
    if (method === 'spawn') return { failedMounts: [] };
    return {};
  };
  rpc.close = () => { rpc.closed = true; };
  return rpc;
}

test('Windows Cowork VM configures and subscribes before starting the VM', async () => {
  const rpc = fakeRpc();
  const result = await connectWindowsCoworkVm({
    connect: async () => rpc,
    userDataName: 'tester',
    userDataRoot: 'local',
  });
  const statuses = [];
  await result.vm.setEventCallbacks(() => {}, () => {}, () => {}, () => {},
    value => statuses.push(['network', value]), () => {}, () => {});
  await result.vm.startVM('C:\\cowork.vhdx', 4, 2);
  assert.deepEqual(rpc.requests, [
    ['configure', { userDataName: 'tester', userDataRoot: 'local' }],
    ['subscribeEvents', { userDataName: 'tester', userDataRoot: 'local' }],
    ['startVM', { bundlePath: 'C:\\cowork.vhdx', memoryGB: 4, cpuCount: 2 }],
  ]);
  assert.equal(await result.vm.isGuestConnected(), true);
  assert.equal(await result.vm.isRunning(), true);
});

test('Windows Cowork VM maps guest events and keeps process ids intact', async () => {
  const rpc = fakeRpc();
  const result = await connectWindowsCoworkVm({ connect: async () => rpc });
  const statuses = [], stdout = [], stderr = [], exits = [], errors = [], connections = [];
  await result.vm.setEventCallbacks(
    (id, data) => stdout.push([id, data]),
    (id, data) => stderr.push([id, data]),
    (id, code, signal) => exits.push([id, code, signal]),
    (id, message) => errors.push([id, message]),
    value => statuses.push(['network', value]),
    value => statuses.push(['reachability', value]),
    value => statuses.push(['startup', value]),
  );
  result.events.on('guestConnectionChanged', value => connections.push(value));
  rpc.emit('event', { type: 'stdout', id: 'p1', data: 'out' });
  rpc.emit('event', { type: 'stderr', id: 'p1', text: 'err' });
  rpc.emit('event', { type: 'exit', id: 'p1', exitCode: 143, signal: 'SIGTERM' });
  rpc.emit('event', { type: 'error', id: 'p1', message: 'boom' });
  rpc.emit('event', { type: 'networkStatus', status: 'online' });
  rpc.emit('event', { type: 'apiReachability', status: 'reachable' });
  rpc.emit('event', { type: 'startupStep', step: 'disk-ready' });
  rpc.emit('event', { type: 'guestConnectionChanged', connected: false });
  assert.deepEqual(stdout, [['p1', 'out']]);
  assert.deepEqual(stderr, [['p1', 'err']]);
  assert.deepEqual(exits, [['p1', 143, 'SIGTERM']]);
  assert.deepEqual(errors, [['p1', 'boom']]);
  assert.deepEqual(connections, [false]);
  assert.deepEqual(statuses, [['network', 'online'], ['reachability', 'reachable'], ['startup', { type: 'startupStep', step: 'disk-ready' }]]);
});

test('Windows Cowork VM refuses a real connection without a pinned service identity', async () => {
  await assert.rejects(() => connectWindowsCoworkVm({ connect: undefined }), /not configured/);
});

test('Windows Cowork VM closes the RPC transport', async () => {
  const rpc = fakeRpc();
  const result = await connectWindowsCoworkVm({ connect: async () => rpc });
  await result.close();
  assert.equal(rpc.closed, true);
});
