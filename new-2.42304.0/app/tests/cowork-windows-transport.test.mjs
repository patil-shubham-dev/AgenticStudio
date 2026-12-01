import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { encodeFrame, CoworkFrameDecoder, CoworkRpcClient } = require('../electron/cowork-runtime/windows-transport.cjs');

function socketPair() {
  const writes = [], listeners = {};
  return {
    writes,
    socket: { on: (kind, fn) => { (listeners[kind] ||= []).push(fn); }, write: (frame, done) => { writes.push(frame); done?.(); }, destroy() {} },
    emit: (kind, value) => { for (const fn of listeners[kind] || []) fn(value); },
  };
}

test('Cowork Windows transport decodes split and coalesced frames', () => {
  const decoder = new CoworkFrameDecoder(), messages = [], errors = [];
  decoder.on('message', value => messages.push(value)); decoder.on('error', error => errors.push(error));
  const bytes = Buffer.concat([encodeFrame({ method: 'ready' }), encodeFrame({ method: 'event', value: 1 })]);
  decoder.push(bytes.subarray(0, 3)); decoder.push(bytes.subarray(3));
  assert.deepEqual(messages, [{ method: 'ready' }, { method: 'event', value: 1 }]); assert.deepEqual(errors, []);
});

test('Cowork Windows transport rejects empty, oversized, and invalid frames', () => {
  const empty = Buffer.alloc(4), emptyDecoder = new CoworkFrameDecoder(), emptyErrors = [];
  emptyDecoder.on('error', error => emptyErrors.push(error.message));
  emptyDecoder.push(empty);
  assert.match(emptyErrors[0], /empty frame/);
  const oversizedDecoder = new CoworkFrameDecoder(), oversizedErrors = [];
  oversizedDecoder.on('error', error => oversizedErrors.push(error.message));
  const oversized = Buffer.alloc(4); oversized.writeUInt32BE(16 * 1024 * 1024 + 1, 0);
  oversizedDecoder.push(oversized);
  assert.match(oversizedErrors[0], /too large/);
  const invalid = new CoworkFrameDecoder(), invalidErrors = [];
  invalid.on('error', error => invalidErrors.push(error.message));
  const body = Buffer.from('{nope', 'utf8'), frame = Buffer.alloc(4 + body.length);
  frame.writeUInt32BE(body.length, 0); body.copy(frame, 4); invalid.push(frame);
  assert.match(invalidErrors[0], /invalid JSON/);
});

test('Cowork RPC uses the shipped big-endian id/success response envelope', async () => {
  const { writes, socket, emit } = socketPair();
  const client = new CoworkRpcClient(socket, { timeoutMs: 1000 });
  const response = client.request('configure', { sessionOnly: true });
  const request = JSON.parse(writes[0].subarray(4).toString('utf8'));
  assert.deepEqual(request, { method: 'configure', id: 1, params: { sessionOnly: true } });
  emit('data', encodeFrame({ id: 1, success: true, result: { ok: true } }));
  assert.deepEqual(await response, { ok: true });
});

test('Cowork RPC emits service events without settling look-alike process events', async () => {
  const { writes, socket, emit } = socketPair();
  const client = new CoworkRpcClient(socket, { timeoutMs: 1000 });
  const events = [];
  client.on('event', event => events.push(event));
  const response = client.request('spawn', { id: 'p1' });
  // A guest stdout event carries the process id, which must never be mistaken
  // for the numeric request id in flight.
  emit('data', encodeFrame({ type: 'stdout', id: 1, data: 'hello' }));
  emit('data', encodeFrame({ type: 'startupStep', step: 'disk-ready' }));
  emit('data', encodeFrame({ id: 1, success: true, result: {} }));
  assert.deepEqual(await response, {});
  assert.deepEqual(events, [{ type: 'stdout', id: 1, data: 'hello' }, { type: 'startupStep', step: 'disk-ready' }]);
  assert.equal(writes.length, 1);
});

test('Cowork RPC rejects pending work on timeout and disconnect', async () => {
  const { socket, emit } = socketPair();
  const client = new CoworkRpcClient(socket, { timeoutMs: 20 });
  await assert.rejects(() => client.request('isRunning'), /timed out/);
  const pending = client.request('isGuestConnected');
  emit('close');
  await assert.rejects(() => pending, /closed/);
  await assert.rejects(() => client.request('isRunning'), /closed/);
});

test('Cowork RPC surfaces service failures and ignores unknown response ids', async () => {
  const { socket, emit } = socketPair();
  const client = new CoworkRpcClient(socket, { timeoutMs: 1000 });
  const response = client.request('startVM');
  emit('data', encodeFrame({ id: 99, success: false, error: 'unknown id' }));
  emit('data', encodeFrame({ id: 1, success: false, error: 'Virtual machine is not running.' }));
  await assert.rejects(() => response, /not running/);
});
