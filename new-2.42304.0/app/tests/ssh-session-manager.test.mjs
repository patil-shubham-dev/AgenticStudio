import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SshSessionManager, readState, resolveSshExecutable, validateSshHost } = require('../electron/ssh-session-manager.cjs');

test('SSH manager persists non-secret mode and per-session outcome', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openclaude-ssh-'));
  const manager = new SshSessionManager({ dataDir: dir, platform: 'win32' });
  assert.equal(manager.configure('ssh_engine'), 'ssh_engine');
  manager.record('s1', 'dev.example', 'not_found');
  const state = readState(dir);
  assert.equal(state.mode, 'ssh_engine');
  assert.deepEqual(state.sessions.s1, { host: 'dev.example', status: 'not_found', updatedAt: state.sessions.s1.updatedAt });
});

test('SSH manager fails closed for disabled and Windows-blocked modes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openclaude-ssh-'));
  const manager = new SshSessionManager({ dataDir: dir, platform: 'win32', ssh: { blockWindows: true } });
  const disabled = await manager.start({ sessionId: 'off', host: 'host' });
  assert.equal(disabled.status, 'not_started');
  manager.configure('ssh_engine');
  const blocked = await manager.start({ sessionId: 'blocked', host: 'host' });
  assert.equal(blocked.status, 'blocked_by_windows');
});

test('SSH executable resolution never stores credentials', () => {
  const value = resolveSshExecutable({ platform: 'win32', env: { OPENCLAUDE_SSH_PATH: 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' } });
  assert.equal(value, 'C:\\Windows\\System32\\OpenSSH\\ssh.exe');
});

test('SSH manager starts and stops the helper lifecycle only in ssh_engine mode', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openclaude-ssh-'));
  const calls = [], manager = new SshSessionManager({ dataDir: dir, platform: 'win32', spawnProcess: (file, args) => {
    const child = { file, args, kill: () => calls.push(['kill', file]) }; calls.push(['spawn', file, args]); return child;
  } });
  manager.configure('ssh_engine');
  const result = manager.startHelpers({ sessionId: 's1', root: 'C:\\helpers', socket: '\\\\.\\pipe\\ssh-s1', commandFile: 'C:\\helpers\\ssh.cmd', kinds: ['proxy', 'askpass'] });
  assert.deepEqual(result.helpers, ['proxy', 'askpass']);
  assert.equal(manager.stopHelpers('s1'), true);
  assert.equal(calls.filter(([kind]) => kind === 'spawn').length, 2);
  assert.equal(calls.filter(([kind]) => kind === 'kill').length, 2);
});

test('SSH manager streams command I/O, reports cancellation, and persists no secrets', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openclaude-ssh-'));
  const manager = new SshSessionManager({ dataDir: dir, platform: 'win32', ssh: {
    executable: { command: process.execPath, args: ['-e', 'process.stdin.on("data",d=>{process.stdout.write("out:"+d);process.stderr.write("err:"+d)});setInterval(()=>{},1000)'] },
    env: { ...process.env, SSH_TEST_SECRET: 'hunter2' },
    exists: () => true,
  } });
  manager.configure('ssh_engine');
  const cleanup = () => manager.stop('s1');
  t.after(cleanup);
  let stdout = '', stderr = '', resolveOutput;
  const output = new Promise(resolve => { resolveOutput = resolve; });
  const check = () => { if (stdout.includes('out:hello') && stderr.includes('err:hello')) resolveOutput(); };
  const result = await manager.start({
    sessionId: 's1', host: 'fixture-host',
    onStdout: chunk => { stdout += chunk; check(); },
    onStderr: chunk => { stderr += chunk; check(); },
  });
  assert.equal(result.ok, true);
  manager.send('s1', 'hello');
  await Promise.race([output, new Promise((_, reject) => setTimeout(() => reject(new Error('SSH output did not arrive.')), 10_000))]);
  assert.match(stdout, /out:hello/);
  assert.match(stderr, /err:hello/);
  const cancelled = await manager.cancel('s1');
  assert.equal(cancelled.cancelled, true);
  assert.equal(manager.children.has('s1'), false);
  assert.equal(JSON.stringify(readState(dir)).includes('hunter2'), false);
});

test('SSH manager reports explicit Windows dependency and host errors', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openclaude-ssh-'));
  const manager = new SshSessionManager({ dataDir: dir, platform: 'win32', ssh: { env: {}, exists: () => false } });
  manager.configure('ssh_engine');
  const missing = await manager.start({ sessionId: 'missing', host: 'host' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /OpenSSH client is not installed/);
  assert.equal(readState(dir).sessions.missing.status, 'not_started');
  const invalid = await manager.start({ sessionId: 'invalid', host: '-oProxyCommand=evil' });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /host is invalid/);
  assert.equal(validateSshHost('user@[2001:db8::1]'), true);
  assert.equal(validateSshHost('host name'), false);
});
