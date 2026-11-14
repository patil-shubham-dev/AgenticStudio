// OpenCode 2.x attach + surface (stage D): the bridge adopting the user's
// running service (Mode A — its registration, its Basic auth, its free-model
// quota), the v2 session listing and busy source, and the app features that
// speak 2.x routes (listing, skills/commands, config merge, MCP, compaction,
// cold interrupt, fork, rewind, refusals). Wire shapes are the measured 2.2.6
// ones (poc/opencode/probe-session-*.mjs, probe-agent-wire.mjs) and the @opencode/protocol contract.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { FLAVORS } from '../packages/opencode-bridge/src/flavor.js'
import { Bridge, LiveThread } from '../packages/opencode-bridge/src/index.js'
import { AgentServer, readServiceRegistration } from '../packages/opencode-bridge/src/server.js'
import { configFromV2, listFromV2, providerListFromV2, statusesFromV2 } from '../packages/opencode-bridge/src/v2.js'

const made = []
const tmp = () => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ocb-attach-v2-'))); made.push(dir); return dir }
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const S = 'ses_v2'
const flush = () => new Promise((resolve) => setImmediate(resolve))

function bridgeFor(routes = [], generation = 'v2') {
  const home = tmp()
  const bridge = new Bridge({ flavor: FLAVORS.opencode, binary: '', stateDir: path.join(home, 'state'), env: { HOME: home, XDG_DATA_HOME: path.join(home, 'data') }, input: new PassThrough(), output: new PassThrough() })
  bridge.server = { apiGeneration: generation, attached: false } // serverGeneration() reads this; a real AgentServer sets it
  const notes = []
  bridge.notify = (method, params) => notes.push({ method, params })
  const calls = []
  bridge.api = async (method, route, options = {}) => {
    calls.push({ method, route, options })
    for (const [pattern, answer] of routes) {
      const [verb, at] = pattern.split(' ')
      if (verb === method && (at === route || (at.endsWith('*') && route.startsWith(at.slice(0, -1))))) return typeof answer === 'function' ? answer(options, route) : answer
    }
    return {}
  }
  bridge.mergedConfig = async () => ({})
  bridge.mcpServers = async () => []
  bridge.loadCompaction = async () => {}
  bridge.primaryAgent = async () => 'build'
  bridge.refreshMcpNames = async () => {}
  bridge.userRules = async () => []
  bridge.maybePendingReload = () => {}
  bridge.catalog.cached = { entries: [] }
  bridge.catalog.load = async () => bridge.catalog.cached
  return { bridge, notes, calls, home }
}

/** A live thread registered for the bridge's v2 dispatch, with the turn path's writes stubbed away. */
const threadFor = (bridge) => {
  const thread = new LiveThread(bridge, { info: { id: S, directory: 'C:/w', time: { created: 1 }, title: 'Chat' } })
  bridge.threads.set(S, thread)
  thread.applyParams = async () => {}
  thread.applyRules = async () => {}
  thread.model = 'p/m'
  return thread
}

/** A loopback http server; resolves after `hits` has collected every request path. */
const listen = async (handler) => {
  const hits = []
  const server = http.createServer((req, res) => { hits.push(req.url); handler(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, hits, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) }
}

const readBody = (req) => new Promise((resolve) => { let data = ''; req.on('data', (chunk) => { data += chunk }); req.on('end', () => resolve(data) ) })

// ------------------------------------------------------------------ the running service's registration

test('readServiceRegistration finds the running service, state before config, and defaults the username', () => {
  const home = tmp()
  const state = path.join(home, '.local', 'state', 'opencode')
  fs.mkdirSync(state, { recursive: true })
  fs.writeFileSync(path.join(state, 'service.json'), JSON.stringify({ url: 'http://127.0.0.1:28894', password: 'pw-state' }))
  const found = readServiceRegistration(FLAVORS.opencode, home)
  assert.deepEqual({ url: found.url, username: found.username, password: found.password }, { url: 'http://127.0.0.1:28894', username: 'opencode', password: 'pw-state' })
  // A registration that names its own username keeps it (the Basic username must match the service's).
  fs.writeFileSync(path.join(state, 'service.json'), JSON.stringify({ url: 'http://127.0.0.1:1', username: 'service', password: 'pw' }))
  assert.equal(readServiceRegistration(FLAVORS.opencode, home).username, 'service')
  // An incomplete registration (no password) is not one.
  fs.writeFileSync(path.join(state, 'service.json'), JSON.stringify({ url: 'http://127.0.0.1:1' }))
  assert.equal(readServiceRegistration(FLAVORS.opencode, home), null)
  // ~/.config/opencode/service.json is the fallback when state has none.
  fs.rmSync(path.join(home, '.local'), { recursive: true, force: true })
  const config = path.join(home, '.config', 'opencode')
  fs.mkdirSync(config, { recursive: true })
  fs.writeFileSync(path.join(config, 'service.json'), JSON.stringify({ url: 'http://127.0.0.1:2', password: 'pw-config' }))
  assert.equal(readServiceRegistration(FLAVORS.opencode, home).password, 'pw-config')
  // No registration, or a flavor that never attaches (mimo): nothing to adopt.
  assert.equal(readServiceRegistration(FLAVORS.opencode, tmp()), null)
  assert.equal(readServiceRegistration(FLAVORS.mimo, home), null)
})

// ------------------------------------------------------------------ AgentServer.attach

test('attach adopts the running service: its url, its auth, its generation — and ready() never spawns', async () => {
  let authorization = null
  const { server, hits, url, close } = await listen((req, res) => {
    authorization = req.headers.authorization
    if (req.url === '/api/info') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ version: '2.2.6', pid: 18272 }))
    } else { res.writeHead(404); res.end() }
  })
  try {
    const agent = new AgentServer({ flavor: FLAVORS.opencode, binary: '' })
    await agent.attach({ url, username: 'opencode', password: 'pw-service' })
    assert.equal(agent.attached, true)
    assert.equal(agent.apiGeneration, 'v2')
    assert.equal(agent.version, '2.2.6')
    assert.equal(authorization, 'Basic ' + Buffer.from('opencode:pw-service').toString('base64'), 'the service\'s own credentials')
    // ready() answers at once: nothing is spawned, nothing restarts, the user's process is never touched.
    assert.equal(await agent.ready(), agent)
    assert.equal(agent.child, null)
    await agent.stop()
    assert.equal(agent.attached, true, 'stop() marks the bridge down but never kills an attached service')
    assert.ok(hits.every((hit) => hit === '/api/info'), 'only the health probe was asked')
  } finally { await close() }
})

test('a failed attach restores the server\'s own state so the spawn fallback starts clean', async () => {
  const agent = new AgentServer({ flavor: FLAVORS.opencode, binary: '' })
  const ownUsername = agent.username
  const ownPassword = agent.password
  await assert.rejects(agent.attach({ url: 'http://127.0.0.1:9', password: 'pw' }), /did not answer/)
  assert.equal(agent.attached, false)
  assert.equal(agent.url, null)
  assert.equal(agent.username, ownUsername)
  assert.equal(agent.password, ownPassword)
  await assert.rejects(agent.attach({ url: 'http://127.0.0.1:9' }), /no password/, 'a registration without a password is refused')
})

// ------------------------------------------------------------------ ensureServer: attach first, spawn as fallback

test('ensureServer attaches to the running service and subscribes its events', async () => {
  const { server, url, close } = await listen((req, res) => {
    if (req.url === '/api/info') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ version: '2.2.6' }))
    } else { res.writeHead(404); res.end() } // the event loop retries until the test stops it
  })
  const { bridge } = bridgeFor()
  bridge.server = null // ensureServer must build the real AgentServer; the stub above only answers serverGeneration()
  bridge.serviceRegistration = () => ({ url, username: 'opencode', password: 'pw-service' })
  try {
    await bridge.ensureServer()
    assert.equal(bridge.server.attached, true)
    assert.equal(bridge.server.url, url)
    assert.equal(bridge.serverGeneration(), 'v2')
    assert.equal(typeof bridge.stopEvents, 'function', 'the attached service\'s events are subscribed')
  } finally {
    bridge.stopEvents?.()
    await bridge.server?.stop?.()
    await close()
  }
})

test('a failed attach falls back to the private spawn (and its not-installed error when there is no binary)', async () => {
  const { bridge } = bridgeFor()
  bridge.server = null
  bridge.serviceRegistration = () => ({ url: 'http://127.0.0.1:9', username: 'opencode', password: 'pw' })
  await assert.rejects(bridge.ensureServer(), (error) => {
    assert.match(error.message, /is not installed/)
    assert.equal(bridge.server, null, 'the dropped attach left no half-attached server')
    return true
  })
  // No registration at all: the spawn path is taken directly.
  const { bridge: bare } = bridgeFor()
  bare.server = null
  bare.serviceRegistration = () => null
  await assert.rejects(bare.ensureServer(), /is not installed/)
})

// ------------------------------------------------------------------ the v2 session listing

test('sessionPage on 2.x reads GET /api/session and maps the rows to the 1.x info the threads live on', async () => {
  const { bridge, calls } = bridgeFor([
    ['GET /api/session', (options) => ({
      data: [
        { id: S, location: { directory: 'C:/w' }, time: { created: 1, updated: 2 }, title: 'Chat' },
        { id: 'ses_child', parentID: S, location: { directory: 'C:/w' }, time: { created: 3, updated: 4 }, title: 'sub' },
      ],
      cursor: { previous: 'p1', next: null },
    })],
  ])
  const page = await bridge.sessionPage({ roots: true, cursor: 'cur1' })
  const call = calls.at(-1)
  assert.equal(`${call.method} ${call.route}`, 'GET /api/session')
  assert.deepEqual(call.options.query, { limit: 1000, parentID: 'null', cursor: 'cur1' }, 'roots filter as parentID=null, the cursor passed through')
  assert.deepEqual(page.sessions.map((row) => [row.id, row.directory, row.parentID]), [[S, 'C:/w', undefined], ['ses_child', 'C:/w', S]], 'the location\'s directory is resolved')
  assert.equal(page.next, null, 'cursor.next null is the end')
})

test('sessionPage on 2.x walks the opaque cursor until it stops', async () => {
  const rows = (from, to) => Array.from({ length: to - from }, (_, index) => ({ id: `ses_${from + index}`, location: { directory: 'C:/w' }, time: { created: from + index, updated: from + index }, title: `t${from + index}` }))
  const { bridge } = bridgeFor([
    ['GET /api/session', (options) => options.query?.cursor === 'c2'
      ? { data: rows(3, 5), cursor: { next: null } }
      : { data: rows(0, 3), cursor: { next: 'c2' } }],
  ])
  const sessions = await bridge.listSessions({ roots: true })
  assert.deepEqual(sessions.map((row) => row.id), ['ses_0', 'ses_1', 'ses_2', 'ses_3', 'ses_4'])
})

// ------------------------------------------------------------------ the v2 busy source on reload

test('reload on 2.x reads busy from /api/session/active, falling back to the live executions', async () => {
  const userRow = { id: 'msg_u1', time: { created: 1000 }, type: 'user', text: 'hello' }
  const { bridge } = bridgeFor([
    ['GET /api/session/ses_v2', { data: { id: S, location: { directory: 'C:/w' }, time: { created: 1, updated: 2 }, title: 'Chat' } }],
    ['GET /api/session/ses_v2/message', () => ({ data: [userRow], cursor: {} })],
    ['GET /api/session/active', () => ({ data: { [S]: { type: 'turn' } } })],
  ])
  const thread = threadFor(bridge)
  await thread.reload()
  assert.equal(thread.busy, true, 'the server\'s own active set says busy even though this process saw nothing')
  // The route no longer lists it and nothing was seen live: idle.
  bridge.api = async (method, route) => (route === '/api/session/active' ? { data: {} } : route === '/api/session/ses_v2/message' ? { data: [userRow], cursor: {} } : { data: { id: S, location: { directory: 'C:/w' }, time: { created: 1, updated: 2 }, title: 'Chat' } })
  await thread.reload()
  assert.equal(thread.busy, false)
  // The route fails (older service, whatever): the executions seen live still answer.
  bridge.api = async (method, route) => {
    if (route === '/api/session/active') throw new Error('no route')
    if (route === '/api/session/ses_v2/message') return { data: [userRow], cursor: {} }
    return { data: { id: S, location: { directory: 'C:/w' }, time: { created: 1, updated: 2 }, title: 'Chat' } }
  }
  bridge.v2.executing.add(S)
  await thread.reload()
  assert.equal(thread.busy, true)
  bridge.v2.executing.delete(S)
})

// ------------------------------------------------------------------ cold interrupt, compaction

test('turn/interrupt on 2.x stops a thread nobody loaded through the session\'s interrupt route', async () => {
  const { bridge, calls } = bridgeFor()
  await bridge.handle('turn/interrupt', { threadId: S })
  const call = calls.at(-1)
  assert.equal(`${call.method} ${call.route}`, 'POST /api/session/ses_v2/interrupt')
  assert.equal('directory' in call.options, false)
  assert.equal(call.options.body, undefined, 'the interrupt carries no payload')
})

test('thread/compact/start on 2.x posts the session\'s compact route — no model named, no directory', async () => {
  const { bridge, calls } = bridgeFor()
  const thread = threadFor(bridge)
  await bridge.handle('thread/compact/start', { threadId: S })
  const call = calls.find((entry) => entry.route.endsWith('/compact'))
  assert.equal(`${call.method} ${call.route}`, 'POST /api/session/ses_v2/compact')
  assert.equal(call.options.body, undefined)
  assert.ok(thread.expect.some((entry) => entry.kind === 'compaction'), 'the turn expectation is armed as before')
  // Even without a model on the thread, 2.x compacts (the server picks).
  thread.model = null
  await bridge.handle('thread/compact/start', { threadId: S })
  assert.equal(calls.filter((entry) => entry.route.endsWith('/compact')).length, 2)
})

// ------------------------------------------------------------------ skills, commands, config, MCP

test('skills/list on 2.x fetches the global /api/skill + /api/command once and maps the rows', async () => {
  // Windows separators: skillEntry scopes a skill by its location against cwd + path.sep.
  const workDir = 'C:\\w'
  const otherDir = 'C:\\other'
  const skillPath = path.join(workDir, '.opencode', 'skills', 'review-pr')
  const { bridge, calls } = bridgeFor([
    ['GET /api/skill', { data: [
      { id: 'sk1', name: 'review-pr', description: 'Review a pull request', path: skillPath },
      { id: 'sk2', name: 'build', description: 'The built-in build skill', path: 'builtin:build' },
    ] }],
    ['GET /api/command', { data: [{ name: 'init', description: 'Initialize the project' }] }],
  ])
  bridge.hiddenSkill = () => false
  const answer = await bridge.skillsList({ cwds: [workDir, otherDir] })
  assert.equal(calls.filter((call) => call.route === '/api/skill').length, 1, 'skills are global on 2.x: one fetch')
  assert.equal(calls.filter((call) => call.route === '/api/command').length, 1)
  assert.equal(calls.filter((call) => call.route === '/skill' || call.route === '/command').length, 0, 'no 1.x route is asked')
  const [project, other] = answer.data
  const review = project.skills.find((row) => row.name === 'review-pr')
  assert.deepEqual({ scope: review.scope, path: review.path, enabled: review.enabled }, { scope: 'repo', path: skillPath, enabled: true })
  assert.equal(project.skills.find((row) => row.name === 'build').scope, 'system', 'a builtin: path reads as the system\'s')
  const init = project.skills.find((row) => row.name === 'init')
  assert.equal(init.userInvocable, true)
  assert.deepEqual({ scope: init.scope, kind: init.codeDesktop.kind }, { scope: 'system', kind: 'builtin' }, 'the agent\'s own command, no template behind it')
  assert.equal(other.skills.find((row) => row.name === 'review-pr').scope, 'user', 'outside the skill\'s folder it is the user\'s')
})

test('skills/list on 2.x says so in every folder\'s errors when the fetch fails', async () => {
  const { bridge } = bridgeFor([['GET /api/skill', () => { throw new Error('no route') }], ['GET /api/command', { data: [] }]])
  bridge.hiddenSkill = () => false
  const answer = await bridge.skillsList({ cwds: ['C:/w'] })
  assert.match(answer.data[0].errors[0].message, /no route/)
  assert.deepEqual(answer.data[0].skills, [])
})

test('mergedConfig on 2.x deep-merges the /api/config rows, last file winning', () => {
  const merged = configFromV2([
    { type: 'user', path: 'C:/Users/u/.config/opencode/opencode.json', info: { model: 'p/old', mcp: { servers: { a: { url: 'http://a' } } } } },
    { type: 'project', path: 'C:/w/opencode.json', info: { model: 'p/new', share: 'disabled' } },
  ])
  assert.deepEqual(merged, { model: 'p/new', mcp: { servers: { a: { url: 'http://a' } } }, share: 'disabled' })
  // A bare 1.x object passes through; a wrapped one is unwrapped; junk becomes {}.
  assert.deepEqual(configFromV2({ model: 'p/direct' }), { model: 'p/direct' })
  assert.deepEqual(configFromV2({ data: [{ type: 'user', info: { model: 'p/w' } }] }), { model: 'p/w' })
  assert.deepEqual(configFromV2('html'), {})
})

test('mergedConfig on 2.x reads the service\'s config rows and mcpServers sees them', async () => {
  const { bridge, calls } = bridgeFor([
    // The agent config's own format: mcp keyed by server name (the app's mcp.json overlay nests under servers).
    ['GET /api/config', { data: [
      { type: 'user', path: 'C:/Users/u/.config/opencode/opencode.json', info: { mcp: { fromUser: { url: 'http://u' } } } },
      { type: 'project', path: 'C:/w/opencode.json', info: { mcp: { fromUser: { url: 'http://project-overrides' } } } },
    ] }],
  ])
  delete bridge.mergedConfig // the real method, not bridgeFor's {} stub
  delete bridge.mcpServers
  const merged = await bridge.mergedConfig('C:/w')
  assert.equal(merged.mcp.fromUser.url, 'http://project-overrides')
  const servers = await bridge.mcpServers('C:/w')
  assert.deepEqual(servers, [['fromUser', { url: 'http://project-overrides' }]])
  assert.equal(calls.some((call) => call.route === '/config'), false, 'no 1.x config route')
})

test('mcpServerStatus/list on 2.x reads /api/mcp rows beside the merged config', async () => {
  const statuses = statusesFromV2({ data: [
    { name: 'tools', status: 'connected' },
    { name: 'broken', status: 'failed', error: 'refused' },
  ] })
  assert.deepEqual(statuses, { tools: { status: 'connected' }, broken: { status: 'failed', error: 'refused' } })
  // Rows that do not name themselves (shape unmeasured on a service with connectors) map to nothing.
  assert.deepEqual(statusesFromV2({ data: [{ type: 'unknown' }] }), {})
  assert.deepEqual(statusesFromV2('html'), {})

  const { bridge, calls } = bridgeFor([
    ['GET /api/config', { data: [{ type: 'user', info: { mcp: { tools: { url: 'http://t' } } } }] }],
    ['GET /api/mcp', { data: [{ name: 'tools', status: 'connected' }] }],
  ])
  delete bridge.mergedConfig // the real methods, not bridgeFor's stubs
  delete bridge.mcpServers
  bridge.mcpTools.tools = async () => []
  const answer = await bridge.mcpStatusList({ cwd: 'C:/w' })
  assert.deepEqual(answer.data.map((row) => [row.name, row.runtimeStatus]), [['tools', 'connected']])
  assert.equal(calls.some((call) => call.route === '/mcp'), false, 'no 1.x status route')
})

test('mcpReload and connector writes go through the 2.x experimental connect/disconnect routes', async () => {
  const { bridge, calls } = bridgeFor()
  bridge.mcpServers = async () => [['tools', { url: 'http://t' }], ['off', { url: 'http://o', enabled: false }]]
  bridge.reloadConfig = async () => true
  await bridge.mcpReload()
  assert.deepEqual(calls.filter((call) => call.route.startsWith('/api/experimental/mcp/')).map((call) => `${call.method} ${call.route}`), [
    'POST /api/experimental/mcp/tools/disconnect',
    'POST /api/experimental/mcp/tools/connect',
  ], 'only enabled servers are reconnected, by name, once')

  const { bridge: writing, calls: writeCalls } = bridgeFor()
  writing.reloadConfig = async () => true
  await writing.configBatchWrite({ edits: [{ keyPath: 'mcp_servers.tools', value: { command: 'npx', args: ['-y', 'tools'] } }] })
  assert.ok(writeCalls.some((call) => `${call.method} ${call.route}` === 'POST /api/experimental/mcp/tools/connect'), 'a new connector is asked to connect')
  // 2.x has no /mcp upsert route — none was asked.
  assert.equal(writeCalls.some((call) => call.route === '/mcp'), false)

  const { bridge: removal, calls: removalCalls } = bridgeFor()
  removal.reloadConfig = async () => true
  await removal.configBatchWrite({ edits: [{ keyPath: 'mcp_servers.tools', value: null }] })
  assert.ok(removalCalls.some((call) => `${call.method} ${call.route}` === 'POST /api/experimental/mcp/tools/disconnect'))
})

// ------------------------------------------------------------------ fork, rewind, move, share, sign-in

test('thread/fork on 2.x posts {before} and opens the forked session in its own directory', async () => {
  const userRow = { id: 'msg_u1', time: { created: 1000 }, type: 'user', text: 'hello' }
  const assistantRow = { id: 'msg_a1', time: { created: 2000, completed: 2500 }, type: 'assistant', agent: 'build', model: { providerID: 'p', id: 'm' }, finish: 'stop', content: [{ type: 'text', text: 'the answer' }] }
  const againRow = { id: 'msg_u2', time: { created: 3000 }, type: 'user', text: 'and again' }
  const { bridge, calls, notes } = bridgeFor([
    ['GET /api/session/ses_v2', { data: { id: S, location: { directory: 'C:/w' }, time: { created: 1, updated: 2 }, title: 'Chat' } }],
    ['GET /api/session/ses_v2/message', () => ({ data: [userRow, assistantRow, againRow], cursor: {} })],
    ['POST /api/session/ses_v2/fork', () => ({ data: { id: 'ses_fork', location: { directory: 'C:/fork' }, time: { created: 9, updated: 9 }, title: 'Chat (copy)' } })],
    ['GET /api/session/ses_fork', { data: { id: 'ses_fork', location: { directory: 'C:/fork' }, time: { created: 9, updated: 9 }, title: 'Chat (copy)' } }],
    ['GET /api/session/ses_fork/message', () => ({ data: [userRow, assistantRow], cursor: {} })],
  ])
  const response = await bridge.fork({ threadId: S, lastTurnId: 'msg_u1' })
  const forkCall = calls.find((call) => call.route === '/api/session/ses_v2/fork')
  assert.deepEqual(forkCall.options.body, { before: 'msg_u2' }, 'the fork cuts before the next turn\'s first message')
  assert.equal(response.thread.id, 'ses_fork')
  assert.equal(response.thread.cwd, 'C:/fork', 'the forked session\'s own directory won')
  assert.ok(notes.some((note) => note.method === 'thread/started'))
})

test('thread/revert on 2.x deletes history through the v2 message route; restoreFiles is refused', async () => {
  const userRow = { id: 'msg_u1', time: { created: 1000 }, type: 'user', text: 'hello' }
  const assistantRow = { id: 'msg_a1', time: { created: 2000, completed: 2500 }, type: 'assistant', agent: 'build', model: { providerID: 'p', id: 'm' }, finish: 'stop', content: [{ type: 'text', text: 'the answer' }] }
  const routes = [
    ['GET /api/session/ses_v2', { data: { id: S, location: { directory: 'C:/w' }, time: { created: 1, updated: 2 }, title: 'Chat' } }],
    ['GET /api/session/ses_v2/message', () => ({ data: [userRow, assistantRow], cursor: {} })],
  ]
  const { bridge, calls } = bridgeFor(routes)
  // beforeTurnId names the first turn removed (Codex semantics): that turn's user message and its answer.
  const response = await bridge.revert({ threadId: S, beforeTurnId: 'msg_u1' })
  const deletions = calls.filter((call) => call.method === 'DELETE')
  assert.deepEqual(deletions.map((call) => call.route), ['/api/session/ses_v2/message/msg_a1', '/api/session/ses_v2/message/msg_u1'],
    'the turn\'s messages go newest first, scoped by the session id alone')
  assert.equal(response.thread.id, S)

  const { bridge: restoring } = bridgeFor(routes)
  await assert.rejects(restoring.revert({ threadId: S, beforeTurnId: 'msg_u1', codeDesktop: { restoreFiles: true } }),
    (error) => { assert.match(error.message, /Rewind with file restore isn’t available/); return true })
})

test('codeDesktop/thread/move on 2.x posts the bare destination; carrying changes is refused', async () => {
  const fromDir = tmp()
  const toDir = tmp()
  const { bridge, calls } = bridgeFor([
    ['GET /api/vcs/status', { data: [{ path: 'a.txt' }, { path: 'b.txt' }] }],
    ['GET /api/session/ses_v2', () => ({ data: { id: S, location: { directory: fromDir }, time: { created: 1, updated: 2 }, title: 'Chat' } })],
    ['GET /api/session/ses_v2/message', () => ({ data: [], cursor: {} })],
  ])
  bridge.store.update(S, { cwd: fromDir })
  const check = await bridge.moveThread({ threadId: S, check: true })
  assert.deepEqual(check, { changes: 2 }, 'the 2.x vcs route answers the check, rows unwrapped')
  const response = await bridge.moveThread({ threadId: S, cwd: toDir })
  const move = calls.find((call) => call.route === `/api/session/${S}/move`)
  assert.deepEqual(move.options.body, { directory: toDir }, '2.x moves to a bare {directory}')
  assert.equal(bridge.store.get(S).cwd, toDir, 'the store follows the destination')
  assert.equal(response.moved, true)
  await assert.rejects(bridge.moveThread({ threadId: S, cwd: tmp(), moveChanges: true }),
    (error) => { assert.match(error.message, /can’t carry your uncommitted changes/); return true })
})

test('share, side questions and sign-in are refused on 2.x instead of silently doing nothing', async () => {
  const { bridge, calls } = bridgeFor()
  await assert.rejects(bridge.shareThread({ threadId: S }), (error) => { assert.match(error.message, /Sharing isn’t available/); return true })
  await assert.rejects(bridge.sideQuestion({ threadId: S, question: 'why?' }), (error) => { assert.match(error.message, /Side questions aren’t available/); return true })
  await assert.rejects(bridge.loginStart({ type: 'apiKey', apiKey: 'sk-test', codeDesktop: { template: 'custom' } }),
    (error) => { assert.match(error.message, /managed by your running/); return true })
  // The refusals happen before any request: nothing was sent to a route 2.x does not have.
  assert.deepEqual(calls, [])
})

test('account/logout on 2.x refuses a named sign-out instead of a silent no-op', async () => {
  const { bridge, calls } = bridgeFor()
  await assert.rejects(bridge.handle('account/logout', { codeDesktop: { provider: 'custom' } }),
    (error) => { assert.match(error.message, /Sign-out is managed by your running/); return true })
  assert.deepEqual(calls, [])
})

// ------------------------------------------------------------------ the account read

test('account/read on 2.x answers from /api/provider (Provider.Info rows), not the HTML /provider', async () => {
  const { bridge, calls } = bridgeFor([
    // The measured 2.2.6 wire (poc/opencode/probe-v2-catalog.json): {location, data: [Provider.Info]}.
    ['GET /api/provider', { data: [{ id: 'opencode', name: 'OpenCode', activation: 'enabled', package: 'opencode' }] }],
  ])
  const answer = await bridge.readAccount()
  assert.ok(calls.some((call) => call.route === '/api/provider'))
  assert.equal(calls.some((call) => call.route === '/provider'), false, 'no 1.x route (it serves an HTML shell)')
  assert.equal(answer.opencode.unknown, false, 'the answer parsed — not the unknown fallback')
  assert.deepEqual(answer.opencode.freeTier, { provider: 'opencode', name: 'OpenCode' }, 'the free tier is recognized from the live answer')
  // A connected provider without a credential is a free tier, never an account.
  assert.equal(answer.account, null)
  assert.deepEqual(answer.opencode.providers, [], 'nothing here holds a credential of its own')
  assert.equal(answer.opencode.canSignOut, false, 'nothing the app could sign out of: the service holds the credential')
})

// ------------------------------------------------------------------ the agent the turns run as

test('primaryAgent prompts the executable key: a 2.x row carries the key as id beside a display name', async () => {
  // The measured 2.2.6 wire (poc/opencode/probe-agent-wire.mjs): POST /agent accepts any string, but the
  // execution resolves the id — prompting the display name 'Build' fails with `Agent not found: "Build"`
  // while the id 'build' runs the turn. 1.x rows have only the key, as name.
  const { bridge } = bridgeFor([
    ['GET /api/agent', { location: { directory: 'C:/w' }, data: [
      { id: 'build', name: 'Build', mode: 'primary', hidden: false },
      { id: 'general', name: 'General', mode: 'subagent', hidden: false },
      { id: 'compaction', name: 'Compaction', mode: 'primary', hidden: true },
      { id: 'plan', name: 'Plan', mode: 'primary', hidden: false },
    ] }],
  ])
  delete bridge.primaryAgent // the helper's stub would answer for it — this test is about the real one
  assert.equal(await bridge.primaryAgent('C:/w'), 'build', 'the first visible primary agent, by its id')
  assert.equal(await bridge.primaryAgent('C:/w', 'Build'), 'build', 'the composer\'s display-name choice resolves to the id')
  assert.equal(await bridge.primaryAgent('C:/w', 'build'), 'build')
  assert.equal(await bridge.primaryAgent('C:/w', 'plan'), 'build', 'plan is never the primary, by id as by name')
  // The composer's default marker still lands on the display row the id picked.
  const listed = await bridge.agentsList({ cwd: 'C:/w' })
  assert.deepEqual(listed.agents.map((agent) => [agent.name, agent.default]), [['Build', true], ['General', false], ['Plan', false]])
  // 1.x rows (and any row without an id) keep prompting their name — the only key they carry.
  const v1 = bridgeFor([['GET /agent', [{ name: 'build' }]]], 'v1')
  delete v1.bridge.primaryAgent
  assert.equal(await v1.bridge.primaryAgent('C:/w'), 'build')
})

// ------------------------------------------------------------------ v2.js helpers used above

test('listFromV2 reads the {data} envelope or a bare array and nothing else', () => {
  assert.deepEqual(listFromV2({ data: [1, 2] }), [1, 2])
  assert.deepEqual(listFromV2([1]), [1])
  assert.deepEqual(listFromV2('html'), [])
  assert.deepEqual(listFromV2(null), [])
})

test('providerListFromV2 reshapes Provider.Info rows into the {connected, all} readAccount reads', () => {
  const rows = [{ id: 'opencode', name: 'OpenCode', activation: 'enabled' }, { id: 'noname' }, 'junk']
  const listed = providerListFromV2({ data: rows })
  assert.deepEqual(listed.connected, ['opencode', 'noname'], 'every active provider is buildable, like 1.x connected')
  assert.deepEqual(listed.all.map((row) => [row.id, row.name]), [['opencode', 'OpenCode'], ['noname', 'noname']], 'a row without a name falls back to its id')
  assert.deepEqual(providerListFromV2('html'), { connected: [], all: [] })
})
