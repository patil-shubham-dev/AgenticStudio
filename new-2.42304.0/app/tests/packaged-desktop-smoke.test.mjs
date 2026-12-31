// Packaged Windows desktop smoke harness: CLI parsing, PE/asar validation,
// preflight failure modes, isolated smoke launch with fake processes, log
// redaction and cleanup.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  NATIVE_RELATIVE_PATH,
  buildChecks,
  formatReport,
  inspectPe,
  inspectPeFile,
  locatePackagedApp,
  main,
  parseAsarHeader,
  parseCliArgs,
  preflightPackagedApp,
  readAsarFromFile,
  readSourceExpectations,
  redactLogText,
  runPackagedSmoke,
  usage,
} from '../scripts/packaged-desktop-smoke.mjs';

function fakePe(machine = 0x8664) {
  const buffer = Buffer.alloc(0x200);
  buffer.writeUInt16LE(0x5a4d, 0);
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.writeUInt32LE(0x00004550, 0x80);
  buffer.writeUInt16LE(machine, 0x80 + 4);
  buffer.writeUInt16LE(0, 0x80 + 20);
  buffer.writeUInt16LE(0xf0, 0x80 + 20);
  buffer.writeUInt16LE(0x20b, 0x80 + 24);
  return buffer;
}

// Builds a minimal but spec-shaped asar archive readable by parseAsarHeader/readAsarFromFile.
function buildAsar(files) {
  const header = { files: {} };
  const bodies = [];
  let offset = 0;
  for (const [relative, data] of Object.entries(files)) {
    const parts = relative.split('/');
    let node = header;
    for (const part of parts.slice(0, -1)) {
      node.files[part] ??= { files: {} };
      node = node.files[part];
    }
    node.files[parts.at(-1)] = { size: data.length, offset };
    bodies.push(data);
    offset += data.length;
  }
  let json = JSON.stringify(header);
  while (Buffer.byteLength(json) % 4 !== 0) json += ' ';
  const jsonBuffer = Buffer.from(json);
  const headerPickleSize = 8 + jsonBuffer.length;
  const out = Buffer.alloc(8 + headerPickleSize + offset);
  out.writeUInt32LE(4, 0);
  out.writeUInt32LE(headerPickleSize, 4);
  out.writeUInt32LE(jsonBuffer.length + 4, 8);
  out.writeUInt32LE(jsonBuffer.length, 12);
  jsonBuffer.copy(out, 16);
  let cursor = 8 + headerPickleSize;
  for (const body of bodies) { body.copy(out, cursor); cursor += body.length; }
  return out;
}

function makeFixtureApp({ appRoot, version = readSourceExpectations({ appRoot }).expectedVersion } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-smoke-test-'));
  const appDir = path.join(root, 'Agentic Studio-win32-x64');
  const resources = path.join(appDir, 'resources');
  fs.mkdirSync(path.join(resources, 'app.asar.unpacked', 'native', 'computer-use', 'build', 'win32-x64'), { recursive: true });
  const expectations = readSourceExpectations({ appRoot });
  const exe = path.join(appDir, 'Agentic Studio.exe');
  fs.writeFileSync(exe, fakePe());
  fs.writeFileSync(path.join(appDir, 'version'), expectations.expectedElectronVersion ?? '44.4.3');
  const asar = buildAsar({
    'package.json': Buffer.from(JSON.stringify({ name: 'agentic-studio', version })),
    'electron/main.cjs': Buffer.from('// main'),
    'electron/computer-use/native.cjs': Buffer.from('// native'),
  });
  fs.writeFileSync(path.join(resources, 'app.asar'), asar);
  const native = path.join(resources, 'app.asar.unpacked', NATIVE_RELATIVE_PATH);
  fs.writeFileSync(native, fakePe());
  return { root, appDir, exe, native, expectations };
}

test('parseCliArgs handles help, json, app, releases, timeout and errors', () => {
  const defaults = parseCliArgs([], { cwd: 'C:/work', env: {} });
  assert.equal(defaults.preflight, false);
  assert.equal(defaults.timeoutMs, 45000);
  assert.equal(defaults.errors.length, 0);

  const parsed = parseCliArgs(['--preflight', '--json', '--app', 'build/app', '--timeout=5000'], { cwd: 'C:/work', env: {} });
  assert.equal(parsed.preflight, true);
  assert.equal(parsed.json, true);
  assert.equal(parsed.appPath, path.resolve('C:/work', 'build/app'));
  assert.equal(parsed.timeoutMs, 5000);

  const dry = parseCliArgs(['--dry-run'], { cwd: 'C:/work', env: {} });
  assert.equal(dry.preflight, true);

  const badTimeout = parseCliArgs(['--timeout=10'], { cwd: 'C:/work', env: {} });
  assert.ok(badTimeout.errors.some((error) => error.includes('--timeout')));
  const unknown = parseCliArgs(['--wat'], { cwd: 'C:/work', env: {} });
  assert.ok(unknown.errors.some((error) => error.includes('Unknown argument')));
  const fromEnv = parseCliArgs([], { cwd: 'C:/work', env: { AGENTIC_STUDIO_RELEASES_DIR: 'custom-releases' } });
  assert.equal(fromEnv.releasesDir, path.resolve('C:/work', 'custom-releases'));
  assert.match(usage(), /--preflight/);
});

test('PE inspection identifies x64 PE32+ and rejects invalid files', () => {
  const good = inspectPe(fakePe());
  assert.equal(good.ok, true);
  assert.equal(good.machineName, 'x64');
  assert.equal(good.optionalMagicName, 'PE32+');
  assert.equal(good.is64Bit, true);
  assert.equal(inspectPe(Buffer.from('not a pe file at all, definitely not')).ok, false);
  assert.equal(inspectPe(Buffer.alloc(4)).error, 'file_too_small_for_pe');
  const arm = inspectPe(fakePe(0xaa64));
  assert.equal(arm.machineName, 'arm64');
  assert.equal(inspectPeFile('definitely-missing-file.exe').error, 'file_missing');
});

test('asar parsing validates header and required entries', () => {
  const asar = buildAsar({
    'package.json': Buffer.from(JSON.stringify({ version: '0.2.187' })),
    'electron/main.cjs': Buffer.from('// main'),
  });
  const header = parseAsarHeader(asar);
  assert.equal(header.ok, true);
  assert.equal(header.header.files['package.json'].size > 0, true);
});

test('preflight passes on a complete fixture build', () => {
  const { root, appDir, exe } = makeFixtureApp();
  try {
    const result = preflightPackagedApp({ appPath: appDir });
    assert.equal(result.status, 'passed', JSON.stringify(result.failures));
    assert.equal(result.passed, true);
    assert.deepEqual(result.failures, []);
    const names = result.checks.map((check) => check.name);
    for (const expected of [
      'app_directory', 'executable_present', 'executable_is_win32_x64_pe', 'app_asar_valid',
      'app_asar_version_matches', 'app_asar_required_entries', 'native_computer_use_present',
      'native_computer_use_is_x64', 'electron_version_matches',
    ]) assert.ok(names.includes(expected), `missing check ${expected}`);
    assert.equal(path.resolve(result.location.executablePath), path.resolve(exe));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preflight fails with native_computer_use_present when native module is misplaced', () => {
  const { root, appDir, native } = makeFixtureApp();
  try {
    // Simulate the pre-fix package-win layout: resources/win32-x64/computer_use.node
    const misplaced = path.join(appDir, 'resources', 'win32-x64', 'computer_use.node');
    fs.mkdirSync(path.dirname(misplaced), { recursive: true });
    fs.renameSync(native, misplaced);
    const result = preflightPackagedApp({ appPath: appDir });
    assert.equal(result.status, 'failed');
    assert.equal(result.reason, 'native_computer_use_present');
    assert.ok(result.checks.find((check) => check.name === 'native_computer_use_present' && check.ok === false));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing build reports not_built with exit 0 only in preflight', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-smoke-empty-'));
  try {
    const result = preflightPackagedApp({ releasesDir: empty });
    assert.equal(result.status, 'not_built');
    assert.equal(result.passed, false);
    let out = '';
    const code = await main(['--preflight', '--json', '--releases', empty], {
      cwd: empty, env: {}, appRoot: process.cwd(),
      stdout: { write: (chunk) => { out += chunk; } }, stderr: { write: () => {} },
    });
    assert.equal(code, 0);
    assert.equal(JSON.parse(out).status, 'not_built');

    const smoke = await runPackagedSmoke({ releasesDir: empty, timeoutMs: 1000, appRoot: process.cwd() });
    assert.equal(smoke.status, 'not_built');
    assert.equal(smoke.passed, false);

    let smokeOut = '';
    const smokeCode = await main(['--json', '--releases', empty], {
      cwd: empty, env: {}, appRoot: process.cwd(),
      stdout: { write: (chunk) => { smokeOut += chunk; } }, stderr: { write: () => {} },
    });
    assert.equal(smokeCode, 1);
    assert.equal(JSON.parse(smokeOut).status, 'not_built');
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('CLI argument errors exit 2 with usage output', async () => {
  let err = '';
  const code = await main(['--unknown'], {
    cwd: process.cwd(), env: {}, appRoot: process.cwd(),
    stdout: { write: () => {} }, stderr: { write: (chunk) => { err += chunk; } },
  });
  assert.equal(code, 2);
  assert.match(err, /Unknown argument/);
  assert.match(err, /Usage:/);
  let helpOut = '';
  const helpCode = await main(['--help'], {
    cwd: process.cwd(), env: {}, appRoot: process.cwd(),
    stdout: { write: (chunk) => { helpOut += chunk; } }, stderr: { write: () => {} },
  });
  assert.equal(helpCode, 0);
  assert.match(helpOut, /--preflight/);
});

test('redactLogText strips secrets, tokens, URLs and user profiles', () => {
  const raw = [
    'Authorization: Bearer abcdefghijklmnop',
    'api_key=supersecretvalue',
    '{"password":"hunter2"}',
    'https://user:pass@example.com/path?token=abcdef',
    'C:\\Users\\Shubham\\AppData\\Local\\secret.txt',
  ].join('\n');
  const redacted = redactLogText(raw);
  for (const secret of ['abcdefghijklmnop', 'supersecretvalue', 'hunter2', 'user:pass', 'token=abcdef', 'Shubham']) {
    assert.ok(!redacted.includes(secret), `leaked ${secret}`);
  }
  assert.ok(redacted.includes('[REDACTED]'));
  assert.ok(redacted.includes('<USER_PROFILE>'));
  assert.equal(redactLogText('x'.repeat(50), 10).length, 10);
});

test('smoke mode launches the fixture with isolated CODE_DESKTOP_DATA and passes on ready file', async () => {
  const { root, appDir, exe } = makeFixtureApp();
  try {
    let captured = null;
    class FakeChild extends EventEmitter {
      constructor() {
        super();
        this.pid = 4242;
        this.stdout = new PassThrough();
        this.stderr = new PassThrough();
        this.killed = false;
      }
      kill() {
        if (this.killed) return true;
        this.killed = true;
        this.emit('exit', 0, 'SIGTERM');
        return true;
      }
    }
    const spawnImpl = (command, args, options) => {
      const child = new FakeChild();
      captured = { command, args, options, child };
      child.stdout.write('starting packaged app\n');
      child.stderr.write('api_key=shouldnotleak\n');
      const timer = setTimeout(() => {
        if (options.env.AGENTIC_STUDIO_SMOKE_READY_FILE) {
          fs.writeFileSync(options.env.AGENTIC_STUDIO_SMOKE_READY_FILE, JSON.stringify({ ready: true, pid: child.pid }));
        }
      }, 20);
      timer.unref?.();
      return child;
    };
    const report = await runPackagedSmoke({
      appPath: appDir, timeoutMs: 3000, spawnImpl, platform: 'win32',
      probeWindow: async () => ({ ok: false, reason: 'test_probe' }),
      delayImpl: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10))),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CODE_DESKTOP_DATA: 'C:/not-isolated' },
    });
    assert.equal(report.status, 'passed', JSON.stringify(report));
    assert.equal(report.passed, true);
    assert.equal(report.evidence.kind, 'ready_file');
    assert.equal(report.evidence.pid, 4242);
    assert.equal(captured.command, exe);
    assert.deepEqual(captured.args, ['--agentic-studio-smoke']);
    assert.notEqual(captured.options.env.CODE_DESKTOP_DATA, 'C:/not-isolated');
    assert.equal(captured.options.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(captured.options.env.AGENTIC_STUDIO_SMOKE, '1');
    assert.ok(!report.logs.stderrTail.includes('shouldnotleak'));
    assert.ok(report.logs.stderrTail.includes('[REDACTED]'));
    assert.equal(captured.child.killed, true, 'child must be terminated after smoke');
    assert.equal(fs.existsSync(captured.options.env.CODE_DESKTOP_DATA), false, 'isolated profile directory is cleaned');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('smoke mode passes on readiness log marker', async () => {
  const { root, appDir } = makeFixtureApp();
  try {
    class FakeChild extends EventEmitter {
      constructor() {
        super();
        this.pid = 99;
        this.stdout = new PassThrough();
        this.stderr = new PassThrough();
        this.killed = false;
      }
      kill() { this.killed = true; this.emit('exit', 0, 'SIGTERM'); return true; }
    }
    const spawnImpl = () => {
      const child = new FakeChild();
      setTimeout(() => child.stdout.write('booting\nAGENTIC_STUDIO_SMOKE_READY {"ready":true}\n'), 10).unref?.();
      return child;
    };
    const report = await runPackagedSmoke({
      appPath: appDir, timeoutMs: 3000, spawnImpl, platform: 'win32', useReadyFile: false,
      probeWindow: async () => ({ ok: false, reason: 'test_probe' }),
      delayImpl: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10))),
      env: { ...process.env },
    });
    assert.equal(report.status, 'passed', JSON.stringify(report));
    assert.equal(report.evidence.kind, 'log_marker');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('smoke mode fails on readiness timeout and process exit', async () => {
  const { root, appDir } = makeFixtureApp();
  try {
    class StuckChild extends EventEmitter {
      constructor() {
        super();
        this.pid = 7;
        this.stdout = new PassThrough();
        this.stderr = new PassThrough();
      }
      kill() { this.emit('exit', 0, 'SIGTERM'); return true; }
    }
    let clock = 0;
    const timeout = await runPackagedSmoke({
      appPath: appDir, timeoutMs: 100, spawnImpl: () => new StuckChild(), platform: 'win32',
      probeWindow: async () => ({ ok: false, reason: 'test_probe' }),
      delayImpl: async () => { clock += 60; }, now: () => clock,
      env: { ...process.env },
    });
    assert.equal(timeout.status, 'failed');
    assert.equal(timeout.reason, 'ready_timeout');
    assert.ok(timeout.preflight.passed);

    class ExitChild extends EventEmitter {
      constructor() {
        super();
        this.pid = 8;
        this.stdout = new PassThrough();
        this.stderr = new PassThrough();
      }
      kill() { return true; }
    }
    const exited = await runPackagedSmoke({
      appPath: appDir, timeoutMs: 1000, platform: 'win32',
      probeWindow: async () => ({ ok: false, reason: 'test_probe' }),
      spawnImpl: () => {
        const child = new ExitChild();
        setTimeout(() => child.emit('exit', 3, null), 5).unref?.();
        return child;
      },
      delayImpl: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10))),
      env: { ...process.env },
    });
    assert.equal(exited.status, 'failed');
    assert.equal(exited.reason, 'process_exited');
    assert.match(exited.detail, /"code":3/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('formatReport is readable and includes failures', () => {
  const report = {
    mode: 'preflight', status: 'failed', reason: 'native_computer_use_present',
    location: { appDir: 'a', executablePath: 'a/app.exe' },
    checks: [{ name: 'native_computer_use_present', ok: false }, { name: 'app_directory', ok: true }],
  };
  const text = formatReport(report);
  assert.match(text, /FAIL\] native_computer_use_present/);
  assert.match(text, /ok\] app_directory/);
  assert.match(text, /Reason: native_computer_use_present/);
});

test('locatePackagedApp resolves explicit directories and files', () => {
  const { root, appDir, exe } = makeFixtureApp();
  try {
    const byDir = locatePackagedApp({ appPath: appDir });
    assert.equal(byDir.found, true);
    assert.equal(path.resolve(byDir.executablePath), path.resolve(exe));
    const byExe = locatePackagedApp({ appPath: exe });
    assert.equal(byExe.found, true);
    assert.equal(path.resolve(byExe.appDir), path.resolve(appDir));
    const missing = locatePackagedApp({ appPath: path.join(root, 'nope') });
    assert.equal(missing.found, false);
    assert.equal(missing.reason, 'app_path_not_found');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
