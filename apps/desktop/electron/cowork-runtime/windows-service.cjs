'use strict';

const { EventEmitter } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { CoworkRpcClient } = require('./windows-transport.cjs');

const PIPE_NAME = '\\\\.\\pipe\\cowork-vm-service';
const SERVICE_NAME = 'CoworkVMService';
const SERVICE_EXECUTABLE = 'cowork-svc.exe';
const SERVICE_PATH_ENV = 'OPENCLAUDE_COWORK_SERVICE';
const SERVICE_HASH_ENV = 'OPENCLAUDE_COWORK_SERVICE_SHA256';

function serviceStartPlan({ serviceName = SERVICE_NAME } = {}) {
  return { command: 'sc.exe', args: ['start', serviceName], windowsHide: true };
}

function assertPipeName(pipeName) {
  // Named pipes only. Accepting an arbitrary path here would let a caller
  // point the RPC client at a filesystem socket or device namespace.
  if (typeof pipeName !== 'string' || !/^\\\\\.\\pipe\\[^\\/]+$/.test(pipeName)) {
    throw new Error('Cowork service pipe name is invalid.');
  }
}

function isWindowsAppsPath(file) {
  return /(^|[\\/])windowsapps([\\/]|$)/i.test(String(file));
}

async function hashFileSha256(file) {
  const hash = createHash('sha256');
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (!bytesRead) break;
      position += bytesRead;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

// The installed service only accepts clients inside the signed Claude AppX
// package, and intentionally so. A development clone must never try to borrow
// that identity: it drives its own locally built service, pinned by hash.
async function verifyServiceIdentity({
  executablePath,
  expectedSha256,
  platform = process.platform,
  realpath = fsp.realpath,
  stat = fsp.stat,
  hashFile = hashFileSha256,
} = {}) {
  if (platform !== 'win32') throw new Error('Cowork Windows service identity is only defined on Windows.');
  if (typeof executablePath !== 'string' || !path.win32.isAbsolute(executablePath)) {
    throw new Error('Cowork service executable path must be absolute.');
  }
  if (typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedSha256)) {
    throw new Error('Cowork service executable hash pin is required.');
  }
  const requested = path.win32.resolve(executablePath);
  if (isWindowsAppsPath(requested)) {
    throw new Error('Refusing to drive the installed Claude service from an untrusted clone.');
  }
  const resolved = await realpath(requested);
  if (resolved.toLowerCase() !== requested.toLowerCase()) {
    throw new Error('Cowork service executable must not be a link.');
  }
  const info = await stat(resolved);
  if (!info.isFile() || info.size <= 0) throw new Error('Cowork service executable is not a file.');
  const sha256 = await hashFile(resolved);
  if (sha256.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error('Cowork service executable does not match the pinned hash.');
  }
  return { executablePath: resolved, sha256, bytes: info.size };
}

function serviceIdentityFromEnv(env = process.env) {
  const executablePath = env[SERVICE_PATH_ENV];
  const expectedSha256 = env[SERVICE_HASH_ENV];
  if (!executablePath || !expectedSha256) {
    throw new Error(`Cowork Windows service is not configured (${SERVICE_PATH_ENV}, ${SERVICE_HASH_ENV}).`);
  }
  return { executablePath, expectedSha256 };
}

function connectCoworkPipe({ pipeName = PIPE_NAME, connect = net.createConnection, timeoutMs = 30000 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.reject(new Error('Cowork VM service connect timeout must be positive.'));
  return new Promise((resolve, reject) => {
    let socket;
    try { assertPipeName(pipeName); socket = connect(pipeName); }
    catch (error) { reject(error); return; }
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) { socket.destroy?.(); reject(error); }
    };
    const timer = setTimeout(() => finish(new Error('Cowork VM service pipe connect timed out.')), timeoutMs);
    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(new CoworkRpcClient(socket, { timeoutMs }));
    });
    socket.once('error', error => finish(error));
  });
}

// Transport-neutral contract for cowork-svc.exe. The connector stays
// injectable for fixtures; production connections require a pinned identity.
class CoworkWindowsService extends EventEmitter {
  constructor({ connect = connectCoworkPipe, platform = process.platform, verifyIdentity = verifyServiceIdentity, requireIdentity = false } = {}) {
    super();
    this.connect = connect;
    this.platform = platform;
    this.verifyIdentity = verifyIdentity;
    this.requireIdentity = requireIdentity;
    this.client = null;
    this.identity = null;
    this.closed = false;
  }
  async open(options = {}) {
    if (this.platform !== 'win32') throw new Error('Windows Cowork service is unavailable on this platform.');
    if (typeof this.connect !== 'function') throw new Error('Cowork Windows service connector is not configured.');
    if (this.requireIdentity) {
      if (!options.identity) throw new Error('Cowork Windows service identity is required.');
      this.identity = await this.verifyIdentity(options.identity);
    }
    const { identity: _identity, ...connectOptions } = options;
    this.client = await this.connect(connectOptions);
    if (!this.client || typeof this.client.request !== 'function') throw new Error('Cowork Windows service returned an invalid client.');
    this.closed = false;
    this.client.on?.('event', event => this.emit('event', event));
    this.client.on?.('close', error => {
      if (this.closed) return;
      this.emit('disconnect', error);
    });
    return this;
  }
  request(method, params = {}) {
    if (this.closed || !this.client) return Promise.reject(new Error('Cowork Windows service is not open.'));
    return this.client.request(method, params);
  }
  async close() {
    this.closed = true;
    await this.client?.close?.();
    this.client = null;
  }
}

module.exports = {
  PIPE_NAME,
  SERVICE_NAME,
  SERVICE_EXECUTABLE,
  SERVICE_PATH_ENV,
  SERVICE_HASH_ENV,
  serviceStartPlan,
  assertPipeName,
  isWindowsAppsPath,
  hashFileSha256,
  verifyServiceIdentity,
  serviceIdentityFromEnv,
  connectCoworkPipe,
  CoworkWindowsService,
};
