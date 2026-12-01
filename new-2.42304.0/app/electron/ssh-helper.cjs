'use strict';

const path = require('node:path');

const HELPER_NAMES = Object.freeze({ proxy: 'claude-ssh-proxy.exe', broker: 'claude-ssh-broker.exe', askpass: 'claude-ssh-askpass.exe' });

function helperPaths(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('SSH helper root must be absolute.');
  return Object.fromEntries(Object.entries(HELPER_NAMES).map(([key, name]) => [key, path.join(root, name)]));
}

function buildHelperLaunch({ kind, root, sessionId, socket, host, port, commandFile, relayFile, brokerPipe } = {}) {
  const file = helperPaths(root)[kind];
  if (!file || typeof sessionId !== 'string' || !sessionId) throw new Error('SSH helper launch requires a helper kind and session.');
  // The shipped proxy explicitly accepts one command-file argument. Broker and
  // askpass use their relay/broker environment boundaries rather than guessed
  // CLI flags; the private pipe payload is handled by ssh-askpass-protocol.cjs.
  const args = kind === 'proxy' ? [typeof commandFile === 'string' && commandFile ? commandFile : (() => { throw new Error('SSH proxy requires a command file.'); })()] : [];
  const env = {
    ...(relayFile ? { CLAUDE_SSH_ASKPASS_RELAY: relayFile } : {}),
    ...(brokerPipe ? { CLAUDE_SSH_ASKPASS_BROKER: brokerPipe } : {}),
    ...(kind === 'proxy' ? { SSH_ASKPASS_REQUIRE: 'never' } : {}),
  };
  return { file, args, env, windowsHide: true };
}

module.exports = { HELPER_NAMES, helperPaths, buildHelperLaunch };
