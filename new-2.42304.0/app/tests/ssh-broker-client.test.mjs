import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createRequire } from 'node:module';
import { SshRelayClient } from '../electron/ssh-broker-client.cjs';

const require = createRequire(import.meta.url);
const { SshBrokerFixture } = require('../scripts/ssh-broker-fixture.cjs');

function connectPipe(pipeName) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipeName);
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

function frame(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const result = Buffer.alloc(4 + body.length);
  result.writeUInt32BE(body.length, 0);
  body.copy(result, 4);
  return result;
}

function fakeSocket() {
  const listeners = {}, writes = [];
  return {
    writes,
    socket: { on: (kind, fn) => { (listeners[kind] ||= []).push(fn); }, write: (value, done) => { writes.push(value); done?.(); }, destroy() {} },
    emit: (kind, value) => { for (const fn of listeners[kind] || []) fn(value); },
  };
}

test('SSH relay connects and completes an askpass round-trip over a named pipe', async t => {
  const logs = [];
  const pipeName = `\\\\.\\pipe\\openclaude-ssh-test-${process.pid}-${Date.now()}`;
  const fixture = new SshBrokerFixture({ pipeName, answer: 'fixture-secret', log: entry => logs.push(entry) });
  fixture.on('error', () => {});
  await fixture.start();
  t.after(() => fixture.stop());
  const client = new SshRelayClient(await connectPipe(pipeName));
  t.after(() => client.close());

  const connected = await client.connect();
  assert.deepEqual(connected.peer, { pid: process.pid, exe: 'node.exe' });
  const reply = await client.askpass('Password for fixture:');
  assert.deepEqual(reply, { ok: true, answer: 'fixture-secret', gone: false });
  assert.equal(JSON.stringify(logs).includes('fixture-secret'), false);
});

test('SSH relay rejects a peer that reports another client process', async () => {
  const { socket, emit } = fakeSocket();
  const client = new SshRelayClient(socket, { timeoutMs: 1000 });
  const closes = [];
  client.on('close', error => closes.push(error.message));
  const pending = client.askpass('Password:');
  emit('data', frame({ v: 1, client_pid: process.pid + 1, reply: { v: 1, id: 'askpass-1', ok: true, answer: 'x' } }));
  await assert.rejects(() => pending, /unexpected client process/);
  assert.match(closes[0], /unexpected client process/);
});

test('SSH relay times out and rejects pending work when the broker closes', async () => {
  const { socket, emit } = fakeSocket();
  const client = new SshRelayClient(socket, { timeoutMs: 20 });
  await assert.rejects(() => client.askpass('Password:'), /timed out/);
  const pending = client.askpass('Again:');
  emit('close');
  await assert.rejects(() => pending, /closed/);
  await assert.rejects(() => client.connect(), /closed/);
});

test('SSH broker fixture never claims a production pipe name', () => {
  assert.throws(() => new SshBrokerFixture({ pipeName: '\\\\.\\pipe\\cowork-vm-service' }), /production pipe/);
});
