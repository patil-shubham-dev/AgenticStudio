'use strict';

const net = require('node:net');
const { EventEmitter } = require('node:events');

const FIXTURE_PIPE = '\\\\.\\pipe\\openclaude-cowork-fixture';
const REAL_PIPE = '\\\\.\\pipe\\cowork-vm-service';
const MAX_FRAME = 16 * 1024 * 1024;
const REDACT_KEY = /token|authorization|secret|password|api[-_]?key|cookie/i;

// Diagnostic records for this fixture must never carry credentials. The
// service protocol sends OAuth tokens by design, so redaction happens here
// before anything reaches a log sink.
function redactCoworkParams(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(entry => redactCoworkParams(entry, depth + 1));
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (REDACT_KEY.test(key)) result[key] = '[redacted]';
    else if (key === 'env' && entry && typeof entry === 'object' && !Array.isArray(entry)) result[key] = redactCoworkParams(entry, depth + 1);
    else result[key] = redactCoworkParams(entry, depth + 1);
  }
  return result;
}

function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (body.length > MAX_FRAME) throw new Error('Cowork fixture frame is too large.');
  const frame = Buffer.allocUnsafe(4 + body.length);
  frame.writeUInt32BE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

class CoworkFixtureService extends EventEmitter {
  constructor({ pipeName = FIXTURE_PIPE, log = () => {} } = {}) {
    super();
    if (pipeName === REAL_PIPE) throw new Error('The Cowork fixture must never impersonate the installed service pipe.');
    if (typeof pipeName !== 'string' || !/^\\\\\.\\pipe\\[^\\/]+$/.test(pipeName)) throw new Error('Cowork fixture pipe name is invalid.');
    this.pipeName = pipeName;
    this.log = log;
    this.server = null;
    this.sockets = new Set();
    this.subscribed = false;
    this.configured = false;
    this.running = false;
    this.guestConnected = false;
    this.sdkInstalled = false;
    this.processes = new Map();
  }

  start() {
    if (this.server) return Promise.resolve(this.pipeName);
    this.server = net.createServer(socket => this.accept(socket));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.pipeName, () => {
        this.server.off('error', reject);
        this.server.on('error', error => this.emit('error', error));
        resolve(this.pipeName);
      });
    });
  }

  accept(socket) {
    this.sockets.add(socket);
    let buffer = Buffer.alloc(0);
    let closed = false;
    const reject = message => {
      if (closed) return;
      closed = true;
      socket.destroy();
      this.sockets.delete(socket);
      this.emit('protocolError', new Error(message));
    };
    socket.on('data', chunk => {
      if (closed) return;
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
      while (buffer.length >= 4) {
        const size = buffer.readUInt32BE(0);
        if (size === 0 || size > MAX_FRAME) { reject('Cowork fixture received an invalid frame length.'); return; }
        if (buffer.length < size + 4) return;
        const body = buffer.subarray(4, size + 4);
        buffer = buffer.subarray(size + 4);
        let message;
        try { message = JSON.parse(body.toString('utf8')); }
        catch { reject('Cowork fixture received invalid JSON.'); return; }
        this.handle(socket, message);
      }
    });
    socket.on('error', () => { this.sockets.delete(socket); });
    socket.on('close', () => { this.sockets.delete(socket); });
  }

  send(socket, message) {
    if (socket.destroyed) return;
    try { socket.write(encodeFrame(message)); }
    catch (error) { this.emit('protocolError', error); }
  }

  event(message) {
    if (!this.subscribed) return;
    for (const socket of this.sockets) this.send(socket, message);
  }

  handle(socket, message) {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      this.send(socket, { id: null, success: false, error: 'Malformed request.' });
      return;
    }
    const { method, id } = message;
    const params = message.params && typeof message.params === 'object' ? message.params : {};
    this.log({ method: String(method), params: redactCoworkParams(params) });
    try {
      const result = this.dispatch(method, params, id);
      this.send(socket, id === undefined ? { success: true, result } : { id, success: true, result });
    } catch (error) {
      const text = error?.message || 'Cowork fixture request failed.';
      this.send(socket, id === undefined ? { success: false, error: text } : { id, success: false, error: text });
    }
  }

  requireRunning() {
    if (!this.running) throw new Error('Virtual machine is not running.');
  }

  dispatch(method, params, requestId) {
    switch (method) {
      case 'configure':
        this.configured = true;
        return {};
      case 'subscribeEvents':
        this.subscribed = true;
        return {};
      case 'startVM':
        if (!this.configured) throw new Error('Cowork service is not configured.');
        if (typeof params.bundlePath !== 'string' || !params.bundlePath) throw new Error('bundlePath is required.');
        this.running = true;
        this.guestConnected = true;
        this.event({ type: 'startupStep', step: 'vm-started' });
        this.event({ type: 'guestConnectionChanged', connected: true });
        return {};
      case 'stopVM':
        for (const [processId, process] of this.processes) {
          if (!process.alive) continue;
          process.alive = false;
          this.event({ type: 'exit', id: processId, exitCode: 0, signal: null });
        }
        this.processes.clear();
        this.running = false;
        this.guestConnected = false;
        this.event({ type: 'vmStopped' });
        return {};
      case 'isRunning':
        return { running: this.running };
      case 'isGuestConnected':
        return { connected: this.guestConnected };
      case 'installSdk':
        this.requireRunning();
        this.sdkInstalled = true;
        return { installed: true };
      case 'spawn': {
        this.requireRunning();
        if (!this.guestConnected) throw new Error('Guest is not connected.');
        if (typeof params.id !== 'string' || !params.id) throw new Error('spawn id is required.');
        if (this.processes.has(params.id)) throw new Error('Process id already exists.');
        this.processes.set(params.id, { alive: true, name: params.name, requestId });
        this.event({ type: 'stdout', id: params.id, data: `spawned ${String(params.name ?? 'process')}\n` });
        return { failedMounts: [] };
      }
      case 'kill': {
        const process = this.processes.get(params.id);
        if (!process) throw new Error('Process not found.');
        if (process.alive) {
          process.alive = false;
          const signal = typeof params.signal === 'string' ? params.signal : 'SIGTERM';
          const exitCode = signal === 'SIGKILL' ? 137 : signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 0;
          this.event({ type: 'exit', id: params.id, exitCode, signal });
        }
        this.processes.delete(params.id);
        return {};
      }
      case 'writeStdin': {
        const process = this.processes.get(params.id);
        if (!process?.alive) throw new Error('Process not found.');
        if (typeof params.data !== 'string') throw new Error('stdin data is required.');
        // Harmless echo runtime: nothing is executed, written data returns on stdout.
        if (params.data) this.event({ type: 'stdout', id: params.id, data: params.data });
        return {};
      }
      case 'isProcessRunning':
        return { running: this.processes.get(params.id)?.alive === true };
      case 'sendGuestResponse':
        this.requireRunning();
        return { accepted: true };
      case 'addApprovedOauthToken':
        return { accepted: typeof params.token === 'string' && params.token.length > 0 };
      default:
        throw new Error(`Unsupported Cowork fixture method: ${String(method)}.`);
    }
  }

  async stop() {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.processes.clear();
    this.running = false;
    this.guestConnected = false;
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise(resolve => server.close(() => resolve()));
  }
}

module.exports = { FIXTURE_PIPE, REAL_PIPE, MAX_FRAME, redactCoworkParams, encodeFrame, CoworkFixtureService };

if (require.main === module) {
  const args = process.argv.slice(2);
  const index = args.indexOf('--pipe');
  const pipeName = index >= 0 ? args[index + 1] : FIXTURE_PIPE;
  const service = new CoworkFixtureService({ pipeName, log: entry => console.log(JSON.stringify(entry)) });
  service.on('protocolError', error => console.error(JSON.stringify({ protocolError: error.message })));
  service.start().then(
    address => { console.log(JSON.stringify({ address, pid: process.pid })); },
    error => { console.error(error.message); process.exitCode = 1; },
  );
  const shutdown = () => { void service.stop().then(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
