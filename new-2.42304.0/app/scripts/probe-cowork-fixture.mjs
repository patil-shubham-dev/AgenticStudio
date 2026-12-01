import { spawn } from 'node:child_process';
import path from 'node:path';
import { connectCoworkPipe } from '../electron/cowork-runtime/windows-service.cjs';
import { connectWindowsCoworkVm } from '../electron/cowork-runtime/windows-vm.mjs';

// Read-only parity probe: starts the local protocol fixture (never the installed
// Claude service) and drives the observed configure -> subscribe -> startVM ->
// installSdk -> spawn -> stdin -> kill -> stopVM lifecycle. The fixture only
// echoes stdin; no host command is executed and no credential is used.
const pipeName = `\\\\.\\pipe\\openclaude-cowork-probe-${process.pid}-${Date.now()}`;
const fixture = spawn(process.execPath, [path.join(import.meta.dirname, 'cowork-fixture-service.cjs'), '--pipe', pipeName], {
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});

const firstLine = new Promise((resolve, reject) => {
  let buffer = '';
  const timer = setTimeout(() => reject(new Error('Cowork fixture did not announce its pipe.')), 10_000);
  fixture.stdout.setEncoding('utf8');
  fixture.stdout.on('data', chunk => {
    buffer += chunk;
    const index = buffer.indexOf('\n');
    if (index < 0) return;
    clearTimeout(timer);
    try { resolve(JSON.parse(buffer.slice(0, index))); }
    catch (error) { reject(error); }
  });
  fixture.once('exit', code => reject(new Error(`Cowork fixture exited early (${code}).`)));
});
fixture.stderr.setEncoding('utf8');
fixture.stderr.on('data', chunk => process.stderr.write(chunk));

let runtime;
try {
  const announcement = await firstLine;
  if (announcement.address !== pipeName) throw new Error('Cowork fixture announced an unexpected pipe.');
  runtime = await connectWindowsCoworkVm({
    connect: options => connectCoworkPipe({ ...options, pipeName }),
    userDataName: 'parity-probe',
    userDataRoot: 'local',
  });
  const stdout = [], exits = [], statuses = [];
  await runtime.vm.setEventCallbacks(
    (id, data) => stdout.push([id, data]),
    () => {},
    (id, code, signal) => exits.push([id, code, signal]),
    () => {},
    value => statuses.push(['network', value]),
    value => statuses.push(['reachability', value]),
    value => statuses.push(['startup', value?.step ?? value]),
  );
  await runtime.vm.startVM('C:\\openclaude\\fixture.vhdx', 4, 2);
  await runtime.vm.installSdk('sdk/1.2.3', '1.2.3');
  await runtime.vm.spawn('probe-process', 'echo', 'echo', ['hello'], '/work', {}, {}, false, ['example.com'], false, true);
  await runtime.vm.writeStdin('probe-process', 'fixture-stdin\n');
  const running = await runtime.vm.isProcessRunning('probe-process');
  await runtime.vm.kill('probe-process', 'SIGTERM');
  const stoppedAfterKill = await runtime.vm.isProcessRunning('probe-process');
  await runtime.vm.stopVM(true);
  const guestConnected = await runtime.vm.isGuestConnected();
  console.log(JSON.stringify({
    probe: { guestConnected, running, stoppedAfterKill, stdout, exits, statuses, fixturePid: announcement.pid },
  }));
} finally {
  await runtime?.close().catch(() => {});
  fixture.kill();
}
