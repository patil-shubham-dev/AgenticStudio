'use strict';

const net = require('node:net');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { encodeRelayFrame, RelayFrameDecoder, redactSshEnvelope } = require('../electron/ssh-askpass-protocol.cjs');

const FIXTURE_PIPE = '\\\\.\\pipe\\openclaude-ssh-broker-fixture';
const REAL_HINT = /cowork-vm-service|claude-ssh-broker\.exe$/i;

// Local, harmless stand-in for claude-ssh-broker.exe. It only echoes validated
// envelope shapes. The real helper's private frame semantics are still unknown,
// so this fixture proves the clone's own contract, not the shipped wire format.
class SshBrokerFixture extends EventEmitter {
  constructor({ pipeName = FIXTURE_PIPE, answer = 'fixture-secret', log = () => {} } = {}) {
    super();
    if (typeof pipeName !== 'string' || !/^\\\\\.\\pipe\\[^\\/]+$/.test(pipeName)) throw new Error('SSH broker fixture pipe name is invalid.');
    if (REAL_HINT.test(pipeName)) throw new Error('SSH broker fixture must not impersonate a production pipe or executable.');
    this.pipeName = pipeName;
    this.answer = answer;
    this.log = log;
    this.server = null;
    this.sockets = new Set();
  }
  start() {
    if (this.server) return Promise.resolve(this.pipeName);
    this.server = net.createServer(socket => this.accept(socket));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.pipeName, () => {
        this.server.off('error', reject);
        this.server.on('error', error => this.emitError(error));
        resolve(this.pipeName);
      });
    });
  }
  emitError(error) { if (this.listenerCount('error') > 0) this.emit('error', error); }
  accept(socket) {
    this.sockets.add(socket);
    const decoder = new RelayFrameDecoder();
    decoder.on('message', message => this.handle(socket, message));
    decoder.on('error', () => socket.destroy());
    socket.on('data', chunk => decoder.push(chunk));
    socket.on('error', () => this.sockets.delete(socket));
    socket.on('close', () => this.sockets.delete(socket));
  }
  send(socket, value) {
    if (!socket.destroyed) socket.write(encodeRelayFrame(value));
  }
  handle(socket, message) {
    this.log({ envelope: redactSshEnvelope(message) });
    if (message === null || typeof message !== 'object' || Array.isArray(message)) return;
    const replyId = message.frame?.id;
    const base = {
      v: 1,
      chain: [...(Array.isArray(message.chain) ? message.chain : []), replyId].filter(Boolean),
      client_pid: typeof message.client_pid === 'number' ? message.client_pid : undefined,
      pid: process.pid,
      exe: path.basename(process.execPath),
    };
    if (message.close === true) {
      this.send(socket, { ...base, close: true, reply: { v: 1, ok: true, ...(replyId ? { id: replyId } : {}) } });
      return;
    }
    if (typeof replyId !== 'string' || !replyId) return;
    if (message.frame?.kind === 'askpass') {
      this.send(socket, { ...base, reply: { v: 1, id: replyId, ok: true, answer: this.answer } });
      return;
    }
    this.send(socket, { ...base, reply: { v: 1, id: replyId, ok: true } });
  }
  async stop() {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise(resolve => server.close(() => resolve()));
  }
}

module.exports = { FIXTURE_PIPE, SshBrokerFixture };

if (require.main === module) {
  const index = process.argv.indexOf('--pipe');
  const pipeName = index >= 0 ? process.argv[index + 1] : FIXTURE_PIPE;
  const fixture = new SshBrokerFixture({ pipeName, log: entry => console.log(JSON.stringify(entry)) });
  fixture.on('error', error => console.error(JSON.stringify({ protocolError: error.message })));
  fixture.start().then(
    address => console.log(JSON.stringify({ address, pid: process.pid })),
    error => { console.error(error.message); process.exitCode = 1; },
  );
  const shutdown = () => { void fixture.stop().then(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
