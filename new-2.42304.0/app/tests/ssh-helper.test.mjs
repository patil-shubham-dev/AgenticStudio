import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { helperPaths, buildHelperLaunch } = require('../electron/ssh-helper.cjs');
const {
  decodeAskpassReply,
  encodeAskpassReply,
  decodeBrokerEnvelope,
  encodeRelayFrame,
  RelayFrameDecoder,
  redactSshEnvelope,
  verifyBrokerPeer,
} = require('../electron/ssh-askpass-protocol.cjs');

test('SSH helper launch matches the shipped proxy command-file boundary without embedding secrets', () => {
  const paths = helperPaths('C:\\OpenClaude\\helpers');
  assert.match(paths.proxy, /claude-ssh-proxy\.exe$/);
  const launch = buildHelperLaunch({ kind: 'proxy', root: 'C:\\OpenClaude\\helpers', sessionId: 's1', commandFile: 'C:\\OpenClaude\\ssh.cmd', relayFile: 'C:\\OpenClaude\\relay' });
  assert.deepEqual(launch.args, ['C:\\OpenClaude\\ssh.cmd']);
  assert.equal(launch.env.CLAUDE_SSH_ASKPASS_RELAY, 'C:\\OpenClaude\\relay');
});

test('SSH helper protocol validates observed askpass and broker envelope fields', () => {
  const encoded = encodeAskpassReply({ id: 'r1', answer: 'yes' });
  assert.deepEqual(decodeAskpassReply(JSON.parse(encoded)), { v: 1, ok: true, id: 'r1', answer: 'yes' });
  assert.deepEqual(decodeBrokerEnvelope({ chain: [], frame: {}, reply: {}, close: false }), { chain: [], frame: {}, reply: {}, close: false });
  assert.throws(() => decodeBrokerEnvelope({ nothing: true }), /Unknown/);
  assert.throws(() => decodeBrokerEnvelope({ v: 2, chain: [] }), /version/);
  assert.throws(() => decodeBrokerEnvelope({ client_pid: '1' }), /process identity/);
  assert.throws(() => decodeBrokerEnvelope({ exe: 42 }), /executable identity/);
});

test('SSH relay framing handles split and coalesced frames and rejects malformed input', () => {
  const decoder = new RelayFrameDecoder(), messages = [], errors = [];
  decoder.on('message', value => messages.push(value));
  decoder.on('error', error => errors.push(error.message));
  const bytes = Buffer.concat([encodeRelayFrame({ frame: { id: 'a' } }), encodeRelayFrame({ reply: { id: 'a', ok: true } })]);
  decoder.push(bytes.subarray(0, 5)); decoder.push(bytes.subarray(5, 12)); decoder.push(bytes.subarray(12));
  assert.deepEqual(messages, [{ frame: { id: 'a' } }, { reply: { id: 'a', ok: true } }]);
  assert.deepEqual(errors, []);
  const empty = new RelayFrameDecoder(), emptyErrors = [];
  empty.on('error', error => emptyErrors.push(error.message));
  empty.push(Buffer.alloc(4));
  assert.match(emptyErrors[0], /empty frame/);
});

test('SSH relay redaction removes answers, proofs, and keys from diagnostics', () => {
  const redacted = redactSshEnvelope({
    frame: { id: 'a', prompt: 'Password:' },
    reply: { id: 'a', ok: true, answer: 'hunter2', proof: 'proof-value' },
    privateKey: '-----BEGIN PRIVATE KEY-----',
  });
  assert.deepEqual(redacted, {
    frame: { id: 'a', prompt: 'Password:' },
    reply: { id: 'a', ok: true, answer: '[redacted]', proof: '[redacted]' },
    privateKey: '[redacted]',
  });
  assert.equal(JSON.stringify(redacted).includes('hunter2'), false);
});

test('SSH broker peer verification rejects foreign clients and executables', () => {
  assert.deepEqual(verifyBrokerPeer({ client_pid: process.pid, exe: 'C:\\helpers\\claude-ssh-broker.exe' }, { expectedClientPid: process.pid }), { client_pid: process.pid, exe: 'C:\\helpers\\claude-ssh-broker.exe' });
  assert.throws(() => verifyBrokerPeer({ client_pid: process.pid + 1 }, { expectedClientPid: process.pid }), /unexpected client process/);
  assert.throws(() => verifyBrokerPeer({ exe: 'C:\\Windows\\System32\\evil.exe' }, { expectedClientPid: process.pid }), /not trusted/);
});
