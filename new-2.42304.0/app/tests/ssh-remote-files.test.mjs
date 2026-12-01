import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { quotePosix, validateRemotePath, createSshOptions, SshRemoteFilesystem } = require('../electron/ssh-remote-files.cjs');
const { Server } = require('ssh2');

test('remote paths stay inside an approved absolute POSIX root', () => {
  assert.equal(validateRemotePath('/workspace/a.txt', { root: '/workspace' }), '/workspace/a.txt');
  assert.equal(validateRemotePath('/workspace/./nested/../a.txt', { root: '/workspace' }), '/workspace/a.txt');
  assert.throws(() => validateRemotePath('/workspace/../../etc/passwd', { root: '/workspace' }), /escapes/);
  assert.throws(() => validateRemotePath('C:\\temp\\x', { root: '/workspace' }), /absolute POSIX/);
  assert.equal(quotePosix("/workspace/O'Reilly"), "'/workspace/O'\\''Reilly'");
});

test('SSH options require strict host-key handling and bounded limits', () => {
  const options = createSshOptions({ host: 'example.test', root: '/srv/project', knownHostsFile: 'C:\\Users\\test\\known_hosts' });
  assert.equal(options.strictHostKeyChecking, 'yes');
  assert.throws(() => createSshOptions({ host: 'example.test', strictHostKeyChecking: 'no' }), /known-hosts/);
  assert.throws(() => createSshOptions({ host: 'example.test', maxBytes: 0 }), /size limit/);
});

function fakeRun({ command, input }) {
  if (command.startsWith('find ')) return Promise.resolve({ code: 0, stdout: Buffer.from('/srv/project/a.txt\n/srv/project/sub\n'), stderr: Buffer.alloc(0) });
  if (command.includes('cat --')) return Promise.resolve({ code: 0, stdout: Buffer.from('hello'), stderr: Buffer.alloc(0) });
  if (command.startsWith('umask ')) { fakeRun.lastInput = input; return Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }); }
  return Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
}

test('remote filesystem uses bounded commands and explicit writes', async () => {
  const fs = new SshRemoteFilesystem({ host: 'example.test', root: '/srv/project', knownHostsFile: 'C:\\known_hosts', resolveExecutable: () => 'ssh', run: fakeRun, platform: 'linux' });
  assert.equal(await fs.readFile('/srv/project/a.txt'), 'hello');
  assert.deepEqual(await fs.list(), ['/srv/project/a.txt', '/srv/project/sub']);
  await assert.rejects(() => fs.writeFile('/srv/project/a.txt', 'x'), /explicit allowOverwrite/);
  await fs.writeFile('/srv/project/a.txt', 'new', { allowOverwrite: true });
  assert.equal(fakeRun.lastInput.toString(), 'new');
  await assert.rejects(() => fs.readFile('/etc/passwd'), /escapes/);
});

test('remote filesystem refuses oversized reads and unsafe roots before SSH', async () => {
  let called = false;
  const fs = new SshRemoteFilesystem({ host: 'example.test', root: '/srv/project', knownHostsFile: 'C:\\known_hosts', resolveExecutable: () => 'ssh', run: async () => { called = true; return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; }, platform: 'linux' });
  await assert.rejects(() => fs.readFile('/srv/project/a', { maxBytes: 99 * 1024 * 1024 }), /read limit/);
  await assert.rejects(() => fs.list('/srv/../etc'), /escapes/);
  assert.equal(called, false);
});

test('real OpenSSH client completes bounded operations against an ephemeral SSH server', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaude-ssh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hostKey = path.join(dir, 'host_key'), clientKey = path.join(dir, 'client_key');
  execFileSync('ssh-keygen.exe', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey], { windowsHide: true });
  execFileSync('ssh-keygen.exe', ['-q', '-t', 'ed25519', '-N', '', '-f', clientKey], { windowsHide: true });
  const publicHost = fs.readFileSync(`${hostKey}.pub`, 'utf8').trim().split(/\s+/);
  const knownHosts = path.join(dir, 'known_hosts');
  fs.writeFileSync(knownHosts, `127.0.0.1 ${publicHost[0]} ${publicHost[1]}\n`, { mode: 0o600 });
  let written = null;
  const server = new Server({ hostKeys: [fs.readFileSync(hostKey)] }, client => {
    client.on('authentication', context => context.accept());
    client.on('error', error => { server.lastClientError = error; });
    client.on('ready', () => client.on('session', accept => {
      const session = accept();
      session.on('exec', (acceptExec, _rejectExec, info) => {
        const channel = acceptExec();
        channel.on('error', error => { server.lastChannelError = error; });
        const chunks = [];
        channel.on('data', chunk => chunks.push(chunk));
        channel.on('end', () => {
          const command = info.command || '';
          if (command.startsWith('find ')) channel.write('/srv/project/a.txt\n/srv/project/sub\n');
          else if (command.includes('cat --')) channel.write(written ?? 'hello');
          else if (command.startsWith('umask ')) written = Buffer.concat(chunks).toString('utf8');
          channel.exit(0); channel.end();
        });
      });
    }));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => server.close());
  const port = server.address().port;
  // The adapter deliberately uses the OpenSSH client, not ssh2, for this check.
  const remote = new SshRemoteFilesystem({
    host: '127.0.0.1', port, user: 'test', identityFile: clientKey, knownHostsFile: knownHosts,
    root: '/srv/project', platform: 'win32', resolveExecutable: () => 'C:\\Windows\\System32\\OpenSSH\\ssh.exe',
  });
  assert.deepEqual(await remote.list(), ['/srv/project/a.txt', '/srv/project/sub']);
  assert.equal(await remote.readFile('/srv/project/a.txt'), 'hello');
  await remote.writeFile('/srv/project/a.txt', 'updated', { allowOverwrite: true });
  assert.equal(written, 'updated');
});
