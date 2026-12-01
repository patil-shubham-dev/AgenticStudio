import { EventEmitter } from 'node:events';
import {
  connectCoworkPipe,
  PIPE_NAME,
  serviceIdentityFromEnv,
  verifyServiceIdentity,
} from './windows-service.cjs';

function statusValue(event) {
  return event?.status ?? event?.value ?? null;
}

function processEvent(event) {
  const id = typeof event?.id === 'string' || typeof event?.id === 'number' ? String(event.id) : null;
  return id;
}

// Adapter for the service RPC observed in Claude 5.11492. The service
// connection is injectable for fixtures, but a real connection requires a
// locally built service executable pinned by hash: the installed signed
// service rejects untrusted clients by design and must not be borrowed.
export async function connectWindowsCoworkVm({
  connect,
  identity,
  verifyIdentity = verifyServiceIdentity,
  pipeName = PIPE_NAME,
  timeoutMs = 30_000,
  userDataName = process.env.USERNAME || 'openclaude',
  userDataRoot = process.env.LOCALAPPDATA ? 'local' : 'roaming',
  onStatus = () => {},
} = {}) {
  let rpc;
  if (typeof connect === 'function') {
    rpc = await connect({ pipeName, timeoutMs });
  } else {
    const pinned = identity ?? serviceIdentityFromEnv();
    await verifyIdentity(pinned);
    rpc = await connectCoworkPipe({ pipeName, timeoutMs });
  }
  if (!rpc || typeof rpc.request !== 'function') throw new Error('Cowork Windows service returned an invalid client.');

  const events = new EventEmitter();
  let statusListener = onStatus;
  let configured = null;
  let subscribed = null;
  let closed = false;

  const emitEvent = event => {
    if (event === null || typeof event !== 'object') return;
    switch (event.type) {
      case 'stdout':
      case 'stderr': {
        const id = processEvent(event);
        if (id !== null) events.emit(event.type, { id, data: String(event.data ?? event.text ?? '') });
        break;
      }
      case 'exit': {
        const id = processEvent(event);
        if (id !== null) events.emit('exit', {
          id,
          exitCode: event.exitCode ?? event.code ?? null,
          signal: event.signal ?? null,
          oomKillCount: event.oomKillCount,
          peakBytes: event.peakBytes,
        });
        break;
      }
      case 'error': {
        const id = processEvent(event);
        if (id !== null) events.emit('error', { id, message: String(event.message ?? event.error ?? 'Cowork guest error.') });
        break;
      }
      case 'networkStatus':
      case 'apiReachability':
      case 'startupStep':
        statusListener({ kind: event.type === 'networkStatus' ? 'network' : event.type === 'apiReachability' ? 'reachability' : 'startup', value: event.type === 'startupStep' ? event : statusValue(event) });
        break;
      case 'guestConnectionChanged':
        events.emit('guestConnectionChanged', event.connected ?? event.value === true);
        break;
      case 'vmStopped':
        events.emit('vmStopped');
        break;
      default:
        events.emit('serviceEvent', event);
        break;
    }
  };
  rpc.on?.('event', emitEvent);
  rpc.on?.('close', error => {
    if (closed) return;
    closed = true;
    events.emit('disconnect', error);
  });

  const ensureSubscribed = async () => {
    if (closed) throw new Error('Cowork Windows service is closed.');
    if (!subscribed) {
      subscribed = (async () => {
        if (!configured) {
          configured = rpc.request('configure', { userDataName, userDataRoot }).catch(error => { configured = null; throw error; });
        }
        await configured;
        await rpc.request('subscribeEvents', { userDataName, userDataRoot });
      })().catch(error => { subscribed = null; throw error; });
    }
    return subscribed;
  };

  const vm = {
    configure: async (params = {}) => {
      configured = rpc.request('configure', { userDataName, userDataRoot, ...params }).catch(error => { configured = null; throw error; });
      await configured;
    },
    startVM: async (bundlePath, memoryGB, cpuCount, apiProbeURL, guestProxy, ipv6) => {
      await ensureSubscribed();
      return rpc.request('startVM', {
        bundlePath, memoryGB, cpuCount,
        ...(apiProbeURL ? { apiProbeURL } : {}),
        ...(guestProxy ? { guestProxy } : {}),
        ...(ipv6 ? { ipv6 } : {}),
      });
    },
    stopVM: force => rpc.request('stopVM', force === true ? { force: true } : {}),
    isRunning: async () => (await rpc.request('isRunning'))?.running === true,
    isGuestConnected: async () => (await rpc.request('isGuestConnected'))?.connected === true,
    spawn: async (id, name, command, args, cwd, env, additionalMounts, isResume, allowedDomains, oneShot, mountSkeletonHome, oauthToken) => {
      await ensureSubscribed();
      const result = await rpc.request('spawn', {
        id, name, command, args, isResume,
        ...(cwd ? { cwd } : {}),
        ...(env ? { env } : {}),
        ...(additionalMounts ? { additionalMounts } : {}),
        ...(allowedDomains ? { allowedDomains } : {}),
        ...(oneShot ? { oneShot } : {}),
        ...(mountSkeletonHome ? { mountSkeletonHome } : {}),
        ...(oauthToken ? { oauthToken } : {}),
      });
      return { failedMounts: result?.failedMounts || [] };
    },
    kill: (id, signal) => rpc.request('kill', { id, signal }),
    writeStdin: (id, data) => rpc.request('writeStdin', { id, data }),
    installSdk: (sdkSubpath, version) => rpc.request('installSdk', { sdkSubpath, version }),
    isProcessRunning: async id => (await rpc.request('isProcessRunning', { id }))?.running === true,
    sendGuestResponse: (id, response) => rpc.request('sendGuestResponse', { id, response }),
    addApprovedOauthToken: token => rpc.request('addApprovedOauthToken', { token }),
    setEventCallbacks: async (stdout, stderr, exit, error, network, reachability, startup) => {
      events.on('stdout', event => stdout(event.id, event.data));
      events.on('stderr', event => stderr(event.id, event.data));
      events.on('exit', event => exit(event.id, event.exitCode, event.signal, event.oomKillCount, event.peakBytes));
      events.on('error', event => error(event.id, event.message));
      statusListener = value => {
        if (value.kind === 'network') network(value.value);
        else if (value.kind === 'reachability') reachability(value.value);
        else if (value.kind === 'startup') startup(value.value);
      };
      await ensureSubscribed();
    },
  };

  return {
    vm,
    events,
    rpc,
    close: async () => {
      closed = true;
      rpc.close?.();
    },
  };
}
