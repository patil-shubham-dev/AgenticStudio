// Windows discovery of the user's own OpenCode (core-manager.cjs): npm's extension-less shim for a native bin
// (@opencode/cli ships opencode.exe), the .cmd shim form, a direct opencode.exe on PATH, the official per-user install,
// and a half-removed global package that must not be reported as installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createCoreManager } = require('../electron/core-manager.cjs');
const { coreById } = require('../electron/core-registry.mjs');
const { resolveWindowsCommand, windowsShimTarget } = require('../electron/process-tree.cjs');

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function manager({ data, home, env }) {
  return createCoreManager({ dataDir: () => data, getConfig: () => ({}), save: () => {}, home, env, platform: 'win32', arch: 'x64',
    nodeBinary: () => 'C:\\Program Files\\nodejs\\node.exe', bridgeScript: () => 'C:\\app\\harness\\packages\\opencode-bridge\\bin\\app-server.mjs',
    fetchImpl: () => { throw new Error('no network'); } });
}

async function opencodeRow(root, env) {
  const data = path.join(root, 'data'), home = path.join(root, 'home');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const list = await manager({ data, home, env }).list();
  return list.cores.find((row) => row.id === 'opencode');
}

const write = (file, text = '') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('the OpenCode descriptor names opencode as its program', () => {
  assert.equal(coreById('opencode').agent.binary, 'opencode');
});

test('Windows: npm\'s extension-less opencode shim resolves to @opencode/cli\'s opencode.exe', async () => {
  const root = tmp('oc-npm-sh-');
  try {
    const appData = path.join(root, 'Roaming');
    const shim = path.join(appData, 'npm', 'opencode');
    const exe = path.join(appData, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe');
    // npm's form for a native bin: no .cmd, an sh script that execs the package's .exe.
    write(shim, '#!/bin/sh\nbasedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")\nexec "$basedir/node_modules/@opencode/cli/bin/opencode.exe"   "$@"\n');
    write(exe, 'not a real exe');
    assert.deepEqual(windowsShimTarget(shim), { file: exe, node: false });
    const row = await opencodeRow(root, { APPDATA: appData, PATH: '' });
    assert.equal(row.systemInstall, exe);
    assert.equal(row.path, exe);
    assert.equal(row.installed, true);
    assert.equal(row.source, 'system');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows: a stale npm shim (its target was removed) is not an install, so Settings offers the download', async () => {
  const root = tmp('oc-stale-');
  try {
    const appData = path.join(root, 'Roaming');
    write(path.join(appData, 'npm', 'opencode'), '#!/bin/sh\nexec "$basedir/node_modules/@opencode/cli/bin/opencode.exe" "$@"\n');
    const row = await opencodeRow(root, { APPDATA: appData, PATH: '' });
    assert.equal(row.systemInstall, null);
    assert.equal(row.installed, false);
    assert.equal(row.source, null);
    assert.ok(row.release?.url, 'the download is still available');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows: a .cmd shim runs the Node entry it names (path reported, no cmd.exe in between)', async () => {
  const root = tmp('oc-npm-cmd-');
  try {
    const appData = path.join(root, 'Roaming');
    const shim = path.join(appData, 'npm', 'opencode.cmd');
    const entry = path.join(appData, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.js');
    write(shim, '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.js" %*\r\n');
    write(entry, '');
    const row = await opencodeRow(root, { APPDATA: appData, PATH: '' });
    assert.equal(row.systemInstall, entry);
    assert.equal(row.installed, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows: opencode.exe on PATH and the official ~/.opencode/bin install are both detected', async () => {
  const root = tmp('oc-paths-');
  try {
    const appData = path.join(root, 'no-npm'), bin = path.join(root, 'bin'), home = path.join(root, 'home');
    const onPath = path.join(bin, 'opencode.exe');
    write(onPath, '');
    assert.equal(resolveWindowsCommand('opencode', { env: { PATH: bin, PATHEXT: '.COM;.EXE;.BAT;.CMD' } }), onPath);
    let row = await opencodeRow(root, { APPDATA: appData, PATH: bin });
    assert.equal(row.systemInstall, onPath);

    fs.rmSync(bin, { recursive: true, force: true });
    const official = path.join(home, '.opencode', 'bin', 'opencode.exe');
    write(official, '');
    row = await opencodeRow(root, { APPDATA: appData, PATH: '' });
    assert.equal(row.systemInstall, official);
    assert.equal(row.installed, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows: no OpenCode anywhere is a clean "not installed", never a bogus path', async () => {
  const root = tmp('oc-missing-');
  try {
    const row = await opencodeRow(root, { APPDATA: path.join(root, 'Roaming'), PATH: '' });
    assert.equal(row.systemInstall, null);
    assert.equal(row.path, null);
    assert.equal(row.installed, false);
    assert.equal(row.release?.url?.endsWith('/opencode-windows-x64.zip'), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
