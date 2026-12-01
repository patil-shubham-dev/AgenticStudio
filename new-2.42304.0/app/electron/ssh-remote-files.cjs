'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { validateSshHost, resolveSshExecutable } = require('./ssh-session-manager.cjs');

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 2000;

function quotePosix(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function validateRemotePath(value, { root = '/' } = {}) {
  if (typeof value !== 'string' || !value || value.includes('\0') || /[\u0001-\u001f\u007f]/.test(value))
    throw new Error('Remote path is invalid.');
  if (!value.startsWith('/') || value.includes('\\')) throw new Error('Remote paths must be absolute POSIX paths.');
  if (typeof root !== 'string' || !root.startsWith('/') || root.includes('\\') || root.includes('\0')) throw new Error('Remote root is invalid.');
  const normalizedRoot = path.posix.normalize(root);
  const normalized = path.posix.normalize(value);
  const boundary = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`;
  if (normalized !== normalizedRoot && !normalized.startsWith(boundary)) throw new Error('Remote path escapes the approved root.');
  return normalized;
}

function createSshOptions({ host, port, user, identityFile, knownHostsFile, strictHostKeyChecking = 'yes', root = '/', maxBytes = DEFAULT_MAX_BYTES, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  if (!validateSshHost(host)) throw new Error('SSH host is invalid.');
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('SSH port is invalid.');
  if (user !== undefined && (typeof user !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(user))) throw new Error('SSH user is invalid.');
  for (const [label, value] of [['identity file', identityFile], ['known-hosts file', knownHostsFile]]) {
    if (value !== undefined && (typeof value !== 'string' || !path.isAbsolute(value))) throw new Error(`SSH ${label} must be an absolute path.`);
  }
  if (!['yes', 'ask', 'no'].includes(strictHostKeyChecking)) throw new Error('SSH host-key policy is invalid.');
  if (strictHostKeyChecking !== 'yes' && !knownHostsFile) throw new Error('A known-hosts file is required for non-default host-key policy.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024) throw new Error('Remote file size limit is invalid.');
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 10000) throw new Error('Remote entry limit is invalid.');
  return { host, port, user, identityFile, knownHostsFile, strictHostKeyChecking, root: validateRemotePath(root), maxBytes, maxEntries };
}

function commandArgs(options, command) {
  const args = ['-o', 'BatchMode=yes', '-o', `StrictHostKeyChecking=${options.strictHostKeyChecking}`];
  if (options.knownHostsFile) args.push('-o', `UserKnownHostsFile=${options.knownHostsFile}`);
  if (options.port !== undefined) args.push('-p', String(options.port));
  if (options.identityFile) args.push('-i', options.identityFile);
  args.push(options.user ? `${options.user}@${options.host}` : options.host, command);
  return args;
}

function defaultRun({ command, args, input, env = process.env, spawnProcess = spawn, executable }) {
  return new Promise((resolve, reject) => {
    const child = spawnProcess(executable, args, { env, stdio: 'pipe', windowsHide: true });
    const stdout = [], stderr = [];
    let bytes = 0, overflow = false;
    child.stdout?.on('data', chunk => {
      bytes += chunk.length;
      if (bytes <= DEFAULT_MAX_BYTES) stdout.push(chunk); else overflow = true;
    });
    child.stderr?.on('data', chunk => stderr.push(chunk));
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), overflow }));
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

class SshRemoteFilesystem {
  constructor(options = {}) {
    this.options = createSshOptions(options);
    this.run = options.run || defaultRun;
    this.spawnProcess = options.spawnProcess || spawn;
    this.resolveExecutable = options.resolveExecutable || resolveSshExecutable;
    this.platform = options.platform || process.platform;
    this.env = options.env || process.env;
  }
  executable() {
    const executable = this.resolveExecutable({ platform: this.platform, env: this.env, exists: fs.existsSync });
    if (!executable) throw new Error('OpenSSH client is unavailable.');
    return typeof executable === 'string' ? executable : executable.command;
  }
  async exec(command, input) {
    const executable = this.executable();
    const result = await this.run({ command, args: commandArgs(this.options, command), input, env: this.env, spawnProcess: this.spawnProcess, executable });
    if (result.overflow) throw new Error('Remote command output exceeded the configured limit.');
    if (result.code !== 0) throw new Error(`Remote SSH operation failed${result.stderr?.length ? `: ${result.stderr.toString('utf8').trim().slice(0, 500)}` : '.'}`);
    return result.stdout;
  }
  async readFile(remotePath, { encoding = 'utf8', maxBytes = this.options.maxBytes } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > this.options.maxBytes) throw new Error('Remote read limit is invalid.');
    const file = validateRemotePath(remotePath, this.options);
    const output = await this.exec(`if [ "$(wc -c < ${quotePosix(file)})" -le ${maxBytes} ]; then cat -- ${quotePosix(file)}; else exit 75; fi`);
    if (output.length > maxBytes) throw new Error('Remote file exceeds the configured limit.');
    return encoding === null ? output : output.toString(encoding);
  }
  async writeFile(remotePath, data, { encoding = 'utf8', allowOverwrite = false } = {}) {
    const file = validateRemotePath(remotePath, this.options);
    const input = Buffer.isBuffer(data) ? data : Buffer.from(String(data), encoding);
    if (input.length > this.options.maxBytes) throw new Error('Remote file exceeds the configured limit.');
    if (allowOverwrite !== true) throw new Error('Remote writes require explicit allowOverwrite confirmation.');
    await this.exec(`umask 077; cat > ${quotePosix(file)}`, input);
    return { path: file, bytes: input.length };
  }
  async list(remotePath = this.options.root, { maxEntries = this.options.maxEntries } = {}) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > this.options.maxEntries) throw new Error('Remote entry limit is invalid.');
    const directory = validateRemotePath(remotePath, this.options);
    const output = await this.exec(`find ${quotePosix(directory)} -mindepth 1 -maxdepth 1 -print`);
    const entries = output.toString('utf8').split(/\r?\n/).filter(Boolean);
    if (entries.length > maxEntries) throw new Error('Remote directory contains too many entries.');
    return entries.map(entry => validateRemotePath(entry, this.options));
  }
}

module.exports = { DEFAULT_MAX_BYTES, DEFAULT_MAX_ENTRIES, quotePosix, validateRemotePath, createSshOptions, SshRemoteFilesystem };
