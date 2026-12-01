'use strict';

const { EventEmitter } = require('node:events');

const MAX_FRAME = 16 * 1024 * 1024;
const MAX_PENDING = 1024;

function encodeFrame(value) {
  let body;
  try { body = Buffer.from(JSON.stringify(value), 'utf8'); }
  catch { throw new Error('Cowork service message is not JSON-serializable.'); }
  if (body.length > MAX_FRAME) throw new Error('Cowork service frame is too large.');
  const frame = Buffer.allocUnsafe(4 + body.length);
  frame.writeUInt32BE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

class CoworkFrameDecoder extends EventEmitter {
  constructor() {
    super();
    this.buffer = Buffer.alloc(0);
    this.closed = false;
  }
  push(chunk) {
    if (this.closed) return;
    if (!Buffer.isBuffer(chunk)) throw new TypeError('Cowork service chunks must be buffers.');
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk);
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32BE(0);
      // The shipped service never sends zero-length frames; a zero here means
      // the stream is desynchronised and nothing after it can be trusted.
      if (size === 0 || size > MAX_FRAME) {
        this.closed = true;
        this.emit('error', new Error(size === 0 ? 'Cowork service sent an empty frame.' : 'Cowork service frame is too large.'));
        return;
      }
      if (this.buffer.length < size + 4) return;
      const body = this.buffer.subarray(4, size + 4);
      this.buffer = this.buffer.subarray(size + 4);
      let message;
      try { message = JSON.parse(body.toString('utf8')); }
      catch {
        this.closed = true;
        this.emit('error', new Error('Cowork service sent invalid JSON.'));
        return;
      }
      this.emit('message', message);
    }
  }
}

class CoworkRpcClient extends EventEmitter {
  constructor(socket, { timeoutMs = 30000, maxPending = MAX_PENDING } = {}) {
    super();
    if (!socket || typeof socket.write !== 'function' || typeof socket.on !== 'function') throw new Error('Cowork RPC requires a duplex socket.');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Cowork RPC timeout must be positive.');
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.maxPending = maxPending;
    this.nextId = 1;
    this.pending = new Map();
    this.decoder = new CoworkFrameDecoder();
    this.closed = false;
    // Legacy hook: windows-vm historically assigned onEvent directly. Keep it
    // working while the EventEmitter surface is the supported contract.
    this.onEvent = null;
    this.decoder.on('message', message => this.receive(message));
    this.decoder.on('error', error => this.fail(error));
    socket.on('data', chunk => this.decoder.push(chunk));
    socket.on('error', error => this.fail(error));
    socket.on('close', () => this.fail(new Error('Cowork RPC pipe closed.')));
  }
  isResponse(message) {
    // Guest process events also carry an `id` (the process id), so correlation
    // requires the response envelope fields, never id alone.
    return message !== null && typeof message === 'object' && !Array.isArray(message) &&
      (typeof message.success === 'boolean' || 'result' in message || 'error' in message);
  }
  receive(message) {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      this.fail(new Error('Cowork service sent a malformed message.'));
      return;
    }
    const pending = this.isResponse(message) ? this.pending.get(message.id) : undefined;
    if (pending) {
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.success === false) {
        pending.reject(new Error(typeof message.error === 'string' ? message.error : 'Cowork RPC request failed.'));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (this.isResponse(message)) return;
    this.dispatchEvent(message);
  }
  dispatchEvent(event) {
    try { this.onEvent?.(event); } catch { /* A status consumer must not break correlation. */ }
    this.emit('event', event);
  }
  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    // `error` is only emitted when observed; EventEmitter throws for unhandled
    // error events, and a pipe drop is already delivered to every request.
    if (this.listenerCount('error') > 0) this.emit('error', error);
    this.emit('close', error);
  }
  request(method, params) {
    if (this.closed) return Promise.reject(new Error('Cowork RPC client is closed.'));
    if (typeof method !== 'string' || !method) return Promise.reject(new Error('Cowork RPC method is required.'));
    if (this.pending.size >= this.maxPending) return Promise.reject(new Error('Cowork RPC has too many pending requests.'));
    const id = this.nextId++;
    const message = { method, id, ...(params === undefined ? {} : { params }) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`Cowork RPC request timed out: ${method}`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.write(encodeFrame(message), error => {
          if (!error || !this.pending.has(id)) return;
          this.pending.delete(id);
          clearTimeout(timer);
          reject(error);
        });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  close() {
    if (this.closed) return;
    this.fail(new Error('Cowork RPC client closed.'));
    this.socket.destroy?.();
  }
}

module.exports = { MAX_FRAME, encodeFrame, CoworkFrameDecoder, CoworkRpcClient };
