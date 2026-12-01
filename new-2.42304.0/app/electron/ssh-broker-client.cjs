'use strict';

const { EventEmitter } = require('node:events');
const {
  decodeAskpassReply,
  encodeRelayFrame,
  RelayFrameDecoder,
  verifyBrokerPeer,
} = require('./ssh-askpass-protocol.cjs');

const MAX_PENDING = 64;

// Client for the clone's local SSH relay/broker fixture. The observed helper
// exports only field names (chain, frame, reply, close, conn, pipe,
// client_pid, pid, exe); this envelope is the fixture contract until a real
// signed-helper transcript confirms the private wire format.
class SshRelayClient extends EventEmitter {
  constructor(socket, {
    timeoutMs = 30000,
    expectedClientPid = process.pid,
    allowedExecutables = ['claude-ssh-broker.exe', 'node.exe'],
    verifyPeer = true,
  } = {}) {
    super();
    if (!socket || typeof socket.write !== 'function' || typeof socket.on !== 'function') throw new Error('SSH relay requires a duplex socket.');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('SSH relay timeout must be positive.');
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.expectedClientPid = expectedClientPid;
    this.allowedExecutables = allowedExecutables;
    this.verifyPeer = verifyPeer;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.peer = null;
    this.decoder = new RelayFrameDecoder();
    this.decoder.on('message', message => this.receive(message));
    this.decoder.on('error', error => this.fail(error));
    socket.on('data', chunk => this.decoder.push(chunk));
    socket.on('error', error => this.fail(error));
    socket.on('close', () => this.fail(new Error('SSH relay closed.')));
  }
  envelope(extra) {
    return { v: 1, chain: [], close: false, client_pid: this.expectedClientPid, ...extra };
  }
  receive(message) {
    let envelope;
    try {
      envelope = this.verifyPeer ? verifyBrokerPeer(message, { expectedClientPid: this.expectedClientPid, allowedExecutables: this.allowedExecutables }) : message;
    } catch (error) {
      this.fail(error);
      return;
    }
    if (envelope.pid !== undefined || envelope.exe !== undefined) this.peer = { pid: envelope.pid, exe: envelope.exe };
    if (envelope.close === true) {
      this.fail(new Error('SSH relay closed the session.'));
      return;
    }
    const reply = envelope.reply;
    if (!reply || typeof reply !== 'object') {
      this.emit('frame', envelope.frame ?? envelope);
      return;
    }
    const id = typeof reply.id === 'string' ? reply.id : envelope.frame?.id;
    const pending = typeof id === 'string' ? this.pending.get(id) : undefined;
    if (!pending) {
      this.emit('frame', envelope);
      return;
    }
    this.pending.delete(id);
    clearTimeout(pending.timer);
    pending.resolve(reply);
  }
  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (this.listenerCount('error') > 0) this.emit('error', error);
    this.emit('close', error);
  }
  request(frame, { timeoutMs = this.timeoutMs } = {}) {
    if (this.closed) return Promise.reject(new Error('SSH relay is closed.'));
    if (this.pending.size >= MAX_PENDING) return Promise.reject(new Error('SSH relay has too many pending requests.'));
    if (frame === null || typeof frame !== 'object' || typeof frame.id !== 'string' || !frame.id) {
      return Promise.reject(new Error('SSH relay frame requires an id.'));
    }
    if (this.pending.has(frame.id)) return Promise.reject(new Error('SSH relay frame id is already pending.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(frame.id)) return;
        this.pending.delete(frame.id);
        reject(new Error('SSH relay request timed out.'));
      }, timeoutMs);
      this.pending.set(frame.id, { resolve, reject, timer });
      this.write(this.envelope({ frame }), reject);
    });
  }
  askpass(prompt) {
    if (typeof prompt !== 'string' || !prompt) return Promise.reject(new Error('SSH askpass requires a prompt.'));
    const id = `askpass-${this.nextId++}`;
    return this.request({ v: 1, id, prompt, kind: 'askpass' }).then(reply => {
      const value = decodeAskpassReply(reply);
      if (value.id !== undefined && value.id !== id) throw new Error('SSH askpass reply id does not match the request.');
      return { ok: value.ok, answer: value.answer, gone: value.gone === true };
    });
  }
  connect() {
    if (this.closed) return Promise.reject(new Error('SSH relay is closed.'));
    const id = `conn-${this.nextId++}`;
    return this.request({ v: 1, id, kind: 'connect' }).then(reply => {
      if (reply.ok !== true) throw new Error('SSH relay refused the connection.');
      return { peer: this.peer, reply };
    });
  }
  write(message, reject) {
    try {
      this.socket.write(encodeRelayFrame(message), error => {
        if (error) {
          this.fail(error);
          reject?.(error);
        }
      });
    } catch (error) {
      this.fail(error);
      reject?.(error);
    }
  }
  close() {
    if (this.closed) return;
    this.fail(new Error('SSH relay client closed.'));
    this.socket.destroy?.();
  }
}

module.exports = { SshRelayClient };
