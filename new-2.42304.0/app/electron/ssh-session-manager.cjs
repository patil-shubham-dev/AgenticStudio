'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { buildHelperLaunch } = require('./ssh-helper.cjs');

const MODES = new Set(['third_party_build', 'ssh_off', 'ssh_engine', 'local_sessions_off']);
const OUTCOMES = new Set(['created', 'not_found', 'unsafe_place', 'not_started', 'blocked_by_windows', 'blocked_by_macos', 'cancelled', 'failed']);
const HOST_PATTERN = /^[A-Za-z0-9%._:@\-[\]]{1,255}$/;

function normalizeMode(value) {
  return MODES.has(value) ? value : 'ssh_off';
}

function validateSshHost(host) {
  return typeof host === 'string' && HOST_PATTERN.test(host);
}

function stateFile(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir) throw new TypeError('SSH data directory is required.');
  return path.join(dataDir, 'ssh-remote-server-state.json');
}

function safeState(state) {
  return {
    version: 1,
    mode: normalizeMode(state?.mode),
    hosts: Array.isArray(state?.hosts) ? state.hosts.filter(host => typeof host === 'string' && host.length <= 255).slice(0, 100) : [],
    sessions: state?.sessions && typeof state.sessions === 'object' ? Object.fromEntries(Object.entries(state.sessions).filter(([key, value]) => typeof key === 'string' && value && typeof value === 'object').map(([key, value]) => [key, {
      host: typeof value.host === 'string' ? value.host : '',
      status: OUTCOMES.has(value.status) ? value.status : 'not_started',
      updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
    }])) : {},
  };
}

function readState(dataDir) {
  try { return safeState(JSON.parse(fs.readFileSync(stateFile(dataDir), 'utf8'))); }
  catch { return safeState({}); }
}

function writeState(dataDir, state) {
  const file = stateFile(dataDir), dir = path.dirname(file), temp = `${file}.tmp`;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(temp, `${JSON.stringify(safeState(state), null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
  return file;
}

// Returns an absolute executable on Windows or null when OpenSSH is absent.
// Never return `where.exe`: spawning a lookup tool as if it were ssh silently
// turns an SSH session into a PATH query.
function resolveSshExecutable({ platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  const configured = env.OPENCLAUDE_SSH_PATH;
  if (configured) {
    if (!path.isAbsolute(configured)) throw new Error('OPENCLAUDE_SSH_PATH must be absolute.');
    return configured;
  }
  if (platform === 'win32') {
    const candidates = [
      path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe'),
      'C:\\Program Files\\OpenSSH\\ssh.exe',
    ];
    return candidates.find(candidate => exists(candidate)) || null;
  }
  return 'ssh';
}

class SshSessionManager {
  constructor({ dataDir, platform = process.platform, spawnProcess = spawn, ssh = {} } = {}) {
    this.dataDir = dataDir; this.platform = platform; this.spawnProcess = spawnProcess; this.ssh = ssh;
    this.state = readState(dataDir);
    this.children = new Map();
    this.completions = new Map();
    this.helpers = new Map();
  }
  configure(mode) { this.state.mode = normalizeMode(mode); writeState(this.dataDir, this.state); return this.state.mode; }
  snapshot() { return structuredClone(this.state); }
  record(sessionId, host, status) {
    if (!sessionId || typeof sessionId !== 'string' || !OUTCOMES.has(status)) throw new Error('Invalid SSH session state.');
    this.state.sessions[sessionId] = { host: typeof host === 'string' ? host : '', status, updatedAt: Date.now() };
    writeState(this.dataDir, this.state); return this.state.sessions[sessionId];
  }
  fail(sessionId, host, error, status = 'not_started') {
    this.record(sessionId, host, status);
    return { ok: false, status, error };
  }
  async start({ sessionId, host, args = [], cwd, env, onStdout, onStderr } = {}) {
    if (this.state.mode !== 'ssh_engine') { this.record(sessionId, host, 'not_started'); return { ok: false, status: 'not_started' }; }
    if (this.platform === 'win32' && this.ssh.blockWindows) { this.record(sessionId, host, 'blocked_by_windows'); return { ok: false, status: 'blocked_by_windows' }; }
    if (this.platform === 'darwin' && this.ssh.blockMacOS) { this.record(sessionId, host, 'blocked_by_macos'); return { ok: false, status: 'blocked_by_macos' }; }
    if (!validateSshHost(host)) return this.fail(sessionId, host, 'SSH host is invalid.');
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) return this.fail(sessionId, host, 'SSH arguments are invalid.');
    let executable;
    try {
      executable = this.ssh.executable !== undefined ? this.ssh.executable
        : resolveSshExecutable({ platform: this.platform, env: this.ssh.env || process.env, exists: this.ssh.exists });
    } catch (error) { return this.fail(sessionId, host, error.message); }
    if (!executable) {
      const message = this.platform === 'win32'
        ? 'OpenSSH client is not installed; install the Windows OpenSSH Client feature or set OPENCLAUDE_SSH_PATH.'
        : 'OpenSSH client was not found on PATH.';
      return this.fail(sessionId, host, message);
    }
    const command = typeof executable === 'string' ? executable : executable.command;
    if (typeof command !== 'string' || !command) return this.fail(sessionId, host, 'SSH executable is invalid.');
    const exists = this.ssh.exists || fs.existsSync;
    if (path.isAbsolute(command) && !exists(command)) {
      return this.fail(sessionId, host, this.platform === 'win32' ? 'OpenSSH client path does not exist on Windows.' : 'SSH executable path does not exist.');
    }
    const commandArgs = typeof executable === 'string' ? [host, ...args] : [...(executable.args || []), host, ...args];
    let child;
    try {
      child = this.spawnProcess(command, commandArgs, { cwd, env: { ...(this.ssh.env || process.env), ...(env || {}) }, stdio: 'pipe', windowsHide: true });
    } catch (error) { return this.fail(sessionId, host, error.message); }

    let spawnError = null;
    if (typeof child.once === 'function') {
      const started = await new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), 5000);
        child.once('spawn', () => { clearTimeout(timer); resolve(true); });
        child.once('error', error => { spawnError = error; clearTimeout(timer); resolve(false); });
      });
      if (!started) {
        try { child.kill?.(); } catch { /* already dead */ }
        return this.fail(sessionId, host, spawnError?.message || 'SSH process did not start.', 'failed');
      }
    }

    this.children.set(sessionId, child); this.record(sessionId, host, 'created');
    if (typeof onStdout === 'function') child.stdout?.on('data', onStdout);
    if (typeof onStderr === 'function') child.stderr?.on('data', onStderr);
    const done = typeof child.once === 'function' ? new Promise(resolve => child.once('exit', (code, signal) => {
      this.children.delete(sessionId);
      this.completions.delete(sessionId);
      resolve({ code, signal });
    })) : Promise.resolve({ code: null, signal: null });
    this.completions.set(sessionId, done);
    return { ok: true, status: 'created', child, done };
  }
  send(sessionId, data) {
    const child = this.children.get(sessionId);
    if (!child?.stdin?.write) throw new Error('SSH session is not running.');
    if (typeof data !== 'string' && !Buffer.isBuffer(data)) throw new TypeError('SSH input must be a string or buffer.');
    return child.stdin.write(data);
  }
  stop(sessionId) {
    const child = this.children.get(sessionId); if (!child) return false;
    child.kill(); return true;
  }
  // Graceful stop with a forced fallback. Returns the process outcome so the UI
  // can distinguish an acknowledged cancel from a session that never existed.
  cancel(sessionId, { graceMs = 2000 } = {}) {
    const child = this.children.get(sessionId);
    if (!child) return Promise.resolve({ cancelled: false });
    const done = this.completions.get(sessionId) || Promise.resolve({ code: null, signal: null });
    try { child.kill('SIGTERM'); } catch { /* exited between lookup and signal */ }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* exited */ } }, graceMs);
    timer.unref?.();
    return done
      .then(result => ({ cancelled: true, ...result }))
      .finally(() => clearTimeout(timer));
  }
  startHelpers({ sessionId, root, socket, host, port, commandFile, relayFile, brokerPipe, kinds = ['proxy', 'broker', 'askpass'], spawnProcess = this.spawnProcess } = {}) {
    if (this.state.mode !== 'ssh_engine') { this.record(sessionId, host, 'not_started'); return { ok: false, status: 'not_started', helpers: [] }; }
    const launched = [];
    try {
      for (const kind of kinds) {
        const launch = buildHelperLaunch({ kind, root, sessionId, socket, host, port, commandFile, relayFile, brokerPipe });
        const child = spawnProcess(launch.file, launch.args, { stdio: 'ignore', windowsHide: true, env: { ...process.env, ...launch.env } });
        launched.push({ kind, child });
      }
    } catch (error) {
      for (const item of launched) item.child.kill?.();
      this.record(sessionId, host, 'not_started');
      throw error;
    }
    this.helpers.set(sessionId, launched); this.record(sessionId, host, 'created');
    return { ok: true, status: 'created', helpers: launched.map(({ kind }) => kind) };
  }
  stopHelpers(sessionId) {
    const helpers = this.helpers.get(sessionId); if (!helpers) return false;
    for (const { child } of helpers) child.kill?.();
    this.helpers.delete(sessionId); return true;
  }
}

module.exports = { MODES, OUTCOMES, normalizeMode, stateFile, readState, writeState, resolveSshExecutable, validateSshHost, SshSessionManager };
