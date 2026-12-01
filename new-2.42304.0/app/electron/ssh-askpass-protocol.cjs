'use strict';

const { EventEmitter } = require('node:events');
const path = require('node:path');

const MAX_FRAME = 1024 * 1024;

// Static protocol facts recovered from Claude 5.11492's Go helpers. This is a
// validator/codec only; it never reads the installed helper's relay files.
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }

function decodeAskpassReply(value) {
  if (!object(value) || value.v !== undefined && value.v !== 1 || typeof value.ok !== 'boolean') throw new Error('Invalid SSH askpass reply.');
  return { v: value.v ?? 1, ok: value.ok, ...(typeof value.id === 'string' ? { id: value.id } : {}), ...(typeof value.answer === 'string' ? { answer: value.answer } : {}), ...(typeof value.proof === 'string' ? { proof: value.proof } : {}), ...(value.gone === true ? { gone: true } : {}) };
}

function encodeAskpassReply({ id, answer, proof, ok = true, gone = false } = {}) {
  if (typeof id !== 'string' || !id) throw new Error('SSH askpass reply requires an id.');
  return JSON.stringify({ v: 1, id, ok: ok === true, ...(typeof answer === 'string' ? { answer } : {}), ...(typeof proof === 'string' ? { proof } : {}), ...(gone ? { gone: true } : {}) });
}

function decodeBrokerEnvelope(value) {
  if (!object(value)) throw new Error('Invalid SSH broker envelope.');
  const known = ['chain', 'frame', 'reply', 'close', 'conn', 'pipe', 'client_pid', 'pid', 'exe', 'v'];
  if (!known.some(key => Object.hasOwn(value, key))) throw new Error('Unknown SSH broker envelope.');
  if (value.v !== undefined && value.v !== 1) throw new Error('Unsupported SSH broker envelope version.');
  for (const key of ['client_pid', 'pid']) {
    if (value[key] !== undefined && (!Number.isSafeInteger(value[key]) || value[key] <= 0)) throw new Error('Invalid SSH broker process identity.');
  }
  if (value.exe !== undefined && (typeof value.exe !== 'string' || !value.exe || value.exe.length > 1024)) throw new Error('Invalid SSH broker executable identity.');
  for (const key of ['chain']) {
    if (value[key] !== undefined && !Array.isArray(value[key])) throw new Error('Invalid SSH broker chain.');
  }
  if (value.close !== undefined && typeof value.close !== 'boolean') throw new Error('Invalid SSH broker close flag.');
  return value;
}

// The exact byte framing of the private relay is not established by static
// strings. This length-prefixed JSON frame is the fixture contract used by the
// clone's own broker; the real helper transcript still has to confirm it.
function encodeRelayFrame(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (!body.length || body.length > MAX_FRAME) throw new Error('SSH relay frame is too large.');
  const frame = Buffer.allocUnsafe(4 + body.length);
  frame.writeUInt32BE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

class RelayFrameDecoder extends EventEmitter {
  constructor() {
    super();
    this.buffer = Buffer.alloc(0);
    this.closed = false;
  }
  push(chunk) {
    if (this.closed) return;
    if (!Buffer.isBuffer(chunk)) throw new TypeError('SSH relay chunks must be buffers.');
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk);
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32BE(0);
      if (size === 0 || size > MAX_FRAME) {
        this.closed = true;
        this.emit('error', new Error(size === 0 ? 'SSH relay sent an empty frame.' : 'SSH relay frame is too large.'));
        return;
      }
      if (this.buffer.length < size + 4) return;
      const body = this.buffer.subarray(4, size + 4);
      this.buffer = this.buffer.subarray(size + 4);
      let message;
      try { message = JSON.parse(body.toString('utf8')); }
      catch {
        this.closed = true;
        this.emit('error', new Error('SSH relay sent invalid JSON.'));
        return;
      }
      this.emit('message', message);
    }
  }
}

const SECRET_KEY = /^(?:answer|proof|passphrase|password|token|secret|private[-_]?key)$/i;

function redactSshEnvelope(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(entry => redactSshEnvelope(entry, depth + 1));
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    result[key] = SECRET_KEY.test(key) ? '[redacted]' : redactSshEnvelope(entry, depth + 1);
  }
  return result;
}

function verifyBrokerPeer(envelope, { expectedClientPid = process.pid, allowedExecutables = ['claude-ssh-broker.exe', 'node.exe'] } = {}) {
  const message = decodeBrokerEnvelope(envelope);
  if (message.client_pid !== undefined && message.client_pid !== expectedClientPid) {
    throw new Error('SSH broker reported an unexpected client process.');
  }
  if (message.exe !== undefined) {
    const base = path.basename(message.exe).toLowerCase();
    if (!allowedExecutables.some(name => name.toLowerCase() === base)) {
      throw new Error('SSH broker executable is not trusted.');
    }
  }
  return message;
}

module.exports = {
  MAX_FRAME,
  decodeAskpassReply,
  encodeAskpassReply,
  decodeBrokerEnvelope,
  encodeRelayFrame,
  RelayFrameDecoder,
  redactSshEnvelope,
  verifyBrokerPeer,
};
