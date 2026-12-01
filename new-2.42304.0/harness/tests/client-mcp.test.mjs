// client-mcp.js: the attached-service relay adds the app's per-session argument to tool calls (the per-session
// plugin is not loaded on an attached service) and forwards everything else untouched.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ClientMcpHost } from '../packages/opencode-bridge/src/client-mcp.js'
import { SESSION_ARG } from '../packages/opencode-bridge/src/app-tools.js'

const hostWith = (sessionFor) => {
  const host = new ClientMcpHost({
    url: 'http://127.0.0.1:1', username: 'opencode', password: 'pw', name: 'code_desktop',
    directory: '/w', server: { command: 'node', args: [] }, env: {}, sessionFor,
  })
  const sent = []
  host.child = { stdin: { write: (line) => sent.push(JSON.parse(line)) }, kill() {} }
  return { host, sent }
}

test('a tools/call gains the running root session; other messages pass through untouched', () => {
  const { host, sent } = hostWith(() => 'ses_root')
  host.fromService(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'navigate', arguments: { url: 'https://example.com' } } }))
  assert.deepEqual(sent[0].params.arguments, { url: 'https://example.com', [SESSION_ARG]: 'ses_root' })
  host.fromService(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } }))
  assert.equal(sent[1].method, 'initialize')
  assert.equal(sent[1].params[SESSION_ARG], undefined)
})

test('with no running turn the call is forwarded without a session argument', () => {
  const { host, sent } = hostWith(() => null)
  host.fromService(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'screenshot', arguments: {} } }))
  assert.deepEqual(sent[0].params.arguments, {})
})

test('a tools/call with no arguments object still gains the session argument', () => {
  const { host, sent } = hostWith(() => 'ses_root')
  host.fromService(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'preview_list' } }))
  assert.deepEqual(sent[0].params.arguments, { [SESSION_ARG]: 'ses_root' })
})

test('the socket URL scopes the connection to the folder and authenticates by userinfo', () => {
  const host = new ClientMcpHost({
    url: 'http://127.0.0.1:1', username: 'opencode', password: 'p w', name: 'code_desktop',
    directory: 'C:\\w', server: { command: 'node' }, env: {}, sessionFor: () => null,
  })
  const url = new URL(host.socketUrl())
  assert.equal(url.protocol, 'ws:')
  assert.equal(url.username, 'opencode')
  assert.equal(url.password, 'p%20w')
  assert.equal(url.searchParams.get('name'), 'code_desktop')
  // The server scopes a client MCP connection by this key; `directory` alone leaves it at the service's cwd.
  assert.equal(url.searchParams.get('location[directory]'), 'C:\\w')
})

test('with no app server a request gets an error reply instead of hanging', () => {
  const host = new ClientMcpHost({
    url: 'http://127.0.0.1:1', username: 'opencode', password: 'pw', name: 'code_desktop',
    directory: '/w', server: { command: 'node' }, env: {}, sessionFor: () => 'ses_root',
  })
  const sent = []
  host.ws = { send: (line) => sent.push(JSON.parse(line)) }
  host.fromService(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'navigate', arguments: {} } }))
  assert.equal(sent[0].id, 7)
  assert.match(sent[0].error.message, /tool server is not running/)
})

test('retry() respawns a dead app server before reconnecting', () => {
  const host = new ClientMcpHost({
    url: 'http://127.0.0.1:1', username: 'opencode', password: 'pw', name: 'code_desktop',
    directory: '/w', server: { command: 'node' }, env: {}, sessionFor: () => null,
  })
  let spawned = 0, connected = 0
  host.spawn = () => { spawned++ }
  host.connect = () => { connected++ }
  host.child = null
  host.retry()
  assert.equal(spawned, 1)
  assert.equal(connected, 1)
})

test('reconnect() drops the socket and schedules one retry', () => {
  const host = new ClientMcpHost({
    url: 'http://127.0.0.1:1', username: 'opencode', password: 'pw', name: 'code_desktop',
    directory: '/w', server: { command: 'node' }, env: {}, sessionFor: () => null,
  })
  let closed = false
  host.ws = { close: () => { closed = true } }
  host.reconnect()
  assert.ok(closed)
  assert.equal(host.ws, null)
  assert.ok(host.timer)
  host.stop()
  assert.equal(host.timer, null)
})

test('an app server that exits triggers the reconnect path', { timeout: 5000 }, async () => {
  const host = new ClientMcpHost({
    url: 'http://127.0.0.1:1', username: 'opencode', password: 'pw', name: 'code_desktop',
    directory: '/w', server: { command: process.execPath, args: ['-e', 'process.exit(0)'] }, env: {}, sessionFor: () => null,
  })
  const reconnected = new Promise((resolve) => { host.reconnect = resolve })
  host.spawn()
  await reconnected
  assert.equal(host.child, null)
})

test('stop() closes the socket and the app server and prevents reconnect', () => {
  const { host } = hostWith(() => null)
  let closed = false, killed = false
  host.ws = { close: () => { closed = true } }
  host.child = { kill: () => { killed = true }, stdin: { write() {} } }
  host.stop()
  assert.ok(closed && killed)
  assert.equal(host.ws, null)
  assert.equal(host.child, null)
})
