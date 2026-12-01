// The Chrome bridge's native host against a faithful fake extension: the extension side of the wire contract is a
// Fixture, not a live Chrome session (the official catalog is not extractable from the installed 5.11492 layers).
// Covers hello identity, tools/list, call/result/error/cancel/permission routing, reconnect, pending caps,
// allowed origins, size limits, and log redaction.
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { encode, FrameReader, EXTENSION_ID } = require('../electron/browser/protocol.cjs');
const { ChromeBridgeClient, listSockets } = require('../electron/browser/bridge-client.cjs');
const HOST = fileURLToPath(new URL('../electron/browser/native-host.cjs', import.meta.url));
const ORIGIN = `chrome-extension://${EXTENSION_ID}/`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error('timed out'); await wait(20); }
}

function startHost(dir, { origin = ORIGIN, env = {} } = {}) {
  const host = spawn(process.execPath, [HOST, origin], {
    env: { ...process.env, OPENCLAUDE_ALLOWED_ORIGINS: '', OPENCLAUDE_CHROME_BRIDGE_DIR: dir, ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const toExtension = [];
  const reader = new FrameReader((message) => toExtension.push(message));
  host.stdout.on('data', (chunk) => reader.push(chunk));
  const exited = new Promise((resolve) => host.once('exit', (code) => resolve(code)));
  return { host, toExtension, exited };
}

const hello = (host, version = '0.1.0') => host.stdin.write(encode({ method: 'notification', params: { type: 'hello', extensionId: EXTENSION_ID, version }, tool_use_id: null }));
const answer = (host, toolUseId, params) => host.stdin.write(encode({ method: 'tool_response', params, tool_use_id: toolUseId }));

function tempDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

test('the host serves tools/list, routes permission requests, and survives a client reconnect', async () => {
  const dir = tempDir('ocb-host-');
  const { host, toExtension, exited } = startHost(dir);
  const clients = [];
  try {
    await until(() => listSockets(dir)[0]);
    hello(host);
    const a = await ChromeBridgeClient.connect({ dir });
    clients.push(a);
    await until(async () => (await a.getStatus()).connected);

    // tools/list is forwarded verbatim and the extension's catalog comes back through the bridge client's validator.
    const listed = a.listTools({ timeoutMs: 3000 });
    const listRequest = await until(() => toExtension.find((message) => message.method === 'tools/list'));
    assert.deepEqual(listRequest.params, {});
    answer(host, listRequest.tool_use_id, { result: { tools: [{ name: 'ping', description: 'alive', inputSchema: { type: 'object' } }] } });
    assert.deepEqual((await listed).names, ['ping']);

    // The argv origin wins over a hello field: a compromised page cannot claim another extension's identity.
    hello(host, '9.9.9');
    host.stdin.write(encode({ method: 'notification', params: { type: 'hello', extensionId: 'a'.repeat(32), version: 'spoof' }, tool_use_id: null }));
    const status = await until(async () => { const value = await a.getStatus(); return value.extension?.version === 'spoof' ? value : null; });
    assert.equal(status.extension.extensionId, EXTENSION_ID);
    assert.equal(status.host.origin, ORIGIN);

    // permission_request reaches every app window; each can answer, and the answer goes to the extension.
    const b = await ChromeBridgeClient.connect({ dir });
    clients.push(b);
    const heard = [];
    a.on('permission_request', (params) => heard.push(['a', params]));
    b.on('permission_request', (params) => heard.push(['b', params]));
    host.stdin.write(encode({ method: 'permission_request', params: { type: 'navigate', host: 'a.test', url: 'https://a.test/' }, tool_use_id: 'perm_1' }));
    await until(() => heard.length === 2);
    assert.deepEqual(heard.map(([who]) => who).sort(), ['a', 'b']);
    b.socket.write(encode({ method: 'tool_response', params: { behavior: 'allow' }, tool_use_id: 'perm_1' }));
    await until(() => toExtension.some((message) => message.method === 'tool_response' && message.tool_use_id === 'perm_1'));

    // A call still works after the first app window goes away (the host keeps serving the next one).
    a.close();
    clients.splice(clients.indexOf(a), 1);
    const ping = b.executeTool('ping', {}, { toolUseId: 'toolu_after_reconnect' });
    const forwarded = await until(() => toExtension.find((message) => message.tool_use_id === 'toolu_after_reconnect'));
    assert.equal(forwarded.params.name, 'ping');
    answer(host, 'toolu_after_reconnect', { result: { pong: true } });
    assert.deepEqual(await ping, { pong: true });
  } finally {
    for (const client of clients) client.close();
    if (host.exitCode === null) host.stdin.end();
    await Promise.race([exited, wait(2000)]);
    if (host.exitCode === null) host.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tools/list before the extension says hello is an explicit not_connected error', async () => {
  const dir = tempDir('ocb-nohello-');
  const { host, toExtension, exited } = startHost(dir);
  let client;
  try {
    await until(() => listSockets(dir)[0]);
    client = await ChromeBridgeClient.connect({ dir });
    await assert.rejects(client.listTools({ timeoutMs: 3000 }), (error) => error.code === 'not_connected' && /hasn't introduced itself/.test(error.message));
    assert.deepEqual(toExtension, [], 'nothing is forwarded without a hello');
  } finally {
    client?.close();
    if (host.exitCode === null) host.stdin.end();
    await Promise.race([exited, wait(2000)]);
    if (host.exitCode === null) host.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the host refuses an unconfigured origin and starts for an explicitly configured official origin', async () => {
  const refusedDir = tempDir('ocb-origin-no-');
  const other = `chrome-extension://${'a'.repeat(32)}/`;
  const refused = startHost(refusedDir, { origin: other });
  try {
    assert.equal(await Promise.race([refused.exited, wait(5000).then(() => 'timeout')]), 1);
    assert.match(fs.readFileSync(path.join(refusedDir, 'host.log'), 'utf8'), /refusing origin/);
  } finally {
    if (refused.host.exitCode === null) refused.host.kill();
    fs.rmSync(refusedDir, { recursive: true, force: true });
  }

  const allowedDir = tempDir('ocb-origin-yes-');
  const allowed = startHost(allowedDir, { origin: other, env: { OPENCLAUDE_ALLOWED_ORIGINS: other } });
  let client;
  try {
    await until(() => listSockets(allowedDir)[0]);
    hello(allowed.host);
    client = await ChromeBridgeClient.connect({ dir: allowedDir });
    const status = await until(async () => { const value = await client.getStatus(); return value.connected ? value : null; });
    assert.equal(status.extension.extensionId, 'a'.repeat(32));
    assert.equal(status.host.origin, other);
  } finally {
    client?.close();
    if (allowed.host.exitCode === null) allowed.host.stdin.end();
    await Promise.race([allowed.exited, wait(2000)]);
    if (allowed.host.exitCode === null) allowed.host.kill();
    fs.rmSync(allowedDir, { recursive: true, force: true });
  }
});

test('the pending cap and the 1 MB outbound limit answer with explicit errors', async () => {
  const dir = tempDir('ocb-cap-');
  const { host, toExtension, exited } = startHost(dir, { env: { OPENCLAUDE_CHROME_MAX_PENDING: '1' } });
  const clients = [];
  try {
    await until(() => listSockets(dir)[0]);
    hello(host);
    const a = await ChromeBridgeClient.connect({ dir });
    const b = await ChromeBridgeClient.connect({ dir });
    clients.push(a, b);
    const first = a.executeTool('ping', {}, { toolUseId: 'toolu_cap_1', timeoutMs: 3000 });
    await until(() => toExtension.find((message) => message.tool_use_id === 'toolu_cap_1'));
    await assert.rejects(b.executeTool('ping', {}, { toolUseId: 'toolu_cap_2', timeoutMs: 3000 }), (error) => error.code === 'too_many_pending');
    assert.equal(toExtension.some((message) => message.tool_use_id === 'toolu_cap_2'), false, 'the capped call is not forwarded');
    answer(host, 'toolu_cap_1', { result: { pong: true } });
    assert.deepEqual(await first, { pong: true });

    await assert.rejects(a.executeTool('navigate', { url: `https://a.test/${'x'.repeat(1024 * 1024)}` }, { toolUseId: 'toolu_big', timeoutMs: 5000 }), (error) => error.code === 'too_large');
  } finally {
    for (const client of clients) client.close();
    if (host.exitCode === null) host.stdin.end();
    await Promise.race([exited, wait(2000)]);
    if (host.exitCode === null) host.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('host.log records routing and never params, URLs, page text, or tokens', async () => {
  const dir = tempDir('ocb-log-');
  const { host, exited } = startHost(dir);
  let client;
  try {
    await until(() => listSockets(dir)[0]);
    hello(host);
    client = await ChromeBridgeClient.connect({ dir });
    client.executeTool('navigate', { url: 'https://bank.test/?token=secret-value', text: 'account 1234' }, { toolUseId: 'toolu_log' }).catch(() => {});
    await until(() => fs.existsSync(path.join(dir, 'host.log')) && fs.readFileSync(path.join(dir, 'host.log'), 'utf8').includes('toolu_log'));
    client.socket.write(encode({ method: 'get_status', params: {} })); // no tool_use_id: the host drops the answer
    await until(() => fs.readFileSync(path.join(dir, 'host.log'), 'utf8').includes('dropped an answer without a tool_use_id'));
    const log = fs.readFileSync(path.join(dir, 'host.log'), 'utf8');
    assert.match(log, /electron→host execute_tool navigate \[toolu_log\]/);
    for (const secret of ['bank.test', 'secret-value', 'account', '1234']) assert.equal(log.includes(secret), false, secret);
  } finally {
    client?.close();
    if (host.exitCode === null) host.stdin.end();
    await Promise.race([exited, wait(2000)]);
    if (host.exitCode === null) host.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
