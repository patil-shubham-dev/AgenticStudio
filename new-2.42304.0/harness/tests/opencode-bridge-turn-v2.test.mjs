// OpenCode 2.x turn + stream path (stage C): the v2.js mapper's shapes against
// the measured 2.2.6 wire (poc/opencode/poc-results.json) and the official
// @opencode/client types, the bridge's per-session dispatch isolation, and the
// LiveThread turn flow on 2.x routes — POST bodies without ?directory, the
// per-turn model/agent sync, the prompt POST's user item resolving the turn,
// and completion / free-tier 429 / interrupt through the mapped events.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PassThrough } from 'node:stream'
import { FLAVORS } from '../packages/opencode-bridge/src/flavor.js'
import { tokenBreakdown, errorInfoOf } from '../packages/opencode-bridge/src/projection.js'
import { Bridge, LiveThread } from '../packages/opencode-bridge/src/index.js'
import { V2Stream, errorToV1, formatWaitMs, httpRateLimit, messagesFromV2, rulesToV2, sessionFromV2, unwrap } from '../packages/opencode-bridge/src/v2.js'

const made = []
const tmp = () => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ocb-turn-v2-'))); made.push(dir); return dir }
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const S = 'ses_v2'
const flush = () => new Promise((resolve) => setImmediate(resolve))

// The measured free-tier 429 (poc-results.json streaming.error): the turn's step
// failed with it and execution.failed closed the turn — no retry.scheduled event.
const FREE_LIMIT = {
  type: 'provider.free-limit',
  message: 'Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.',
  status: 429,
  response: { body: '{"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached."}}' },
}

function bridgeFor(routes = [], generation = 'v2') {
  const home = tmp()
  const bridge = new Bridge({ flavor: FLAVORS.opencode, binary: '', stateDir: path.join(home, 'state'), env: { HOME: home, XDG_DATA_HOME: path.join(home, 'data') }, input: new PassThrough(), output: new PassThrough() })
  bridge.serviceRegistration = () => null // stage D attach-first: a test bridge must never adopt the user's real service
  bridge.server = { apiGeneration: generation } // serverGeneration() reads this; a real AgentServer.probe sets it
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

// ------------------------------------------------------------------ shapes

test('unwrap opens the 2.x {location, data} envelope and passes bare bodies through', () => {
  assert.deepEqual(unwrap({ location: { directory: 'C:/w' }, data: { id: S } }), { id: S })
  assert.deepEqual(unwrap({ id: S }), { id: S })
  assert.equal(unwrap('bare'), 'bare')
  assert.deepEqual(unwrap(null), null)
})

// 61560000 ms = exactly 17 h 06 min — the wait the PoC's 429 reported (~17 h).
const WAIT_MS = 61560000

test('formatWaitMs says the free-tier wait in words', () => {
  assert.equal(formatWaitMs(WAIT_MS), '17 h 06 min')
  assert.equal(formatWaitMs(300000), '5 min')
  assert.equal(formatWaitMs(40000), '40 s')
})

test('errorToV1: the measured free-limit 429 becomes the {name, data} shape errorInfoOf reads', () => {
  assert.deepEqual(errorToV1(FREE_LIMIT), { name: 'provider.free-limit', data: { message: FREE_LIMIT.message, statusCode: 429 } })
  // errorInfoOf classifies it as the app's rate limit — a state, never a verdict on the model.
  assert.equal(errorInfoOf(errorToV1(FREE_LIMIT)).codexErrorInfo, 'rateLimitExceeded')
  // Some errors carry the wait: it lands in the message, said as a rate limit that renews.
  assert.match(errorToV1({ ...FREE_LIMIT, retryAfterMs: WAIT_MS }).data.message, /rate limit renews in 17 h 06 min/)
  assert.equal(errorToV1(null), null)
  assert.equal(errorToV1({}).data.message, 'The turn failed.')
})

test('httpRateLimit: a 429 on the turn\'s own POST says the wait; any other failure stays untouched', () => {
  const error = new Error('Free usage limit reached.')
  error.status = 429
  error.body = { data: { retryAfterMs: WAIT_MS } }
  const limited = httpRateLimit(error)
  assert.equal(limited.codexErrorInfo, 'rateLimitExceeded')
  assert.match(limited.message, /rate limit renews in 17 h 06 min/)
  assert.deepEqual(httpRateLimit({ status: 429, message: 'slow down' }), { message: 'slow down', codexErrorInfo: 'rateLimitExceeded' })
  assert.equal(httpRateLimit(new Error('nope')), null)
})

test('rulesToV2: deny becomes ask (the free tier refuses deny rules), allow and ask pass, junk is skipped', () => {
  assert.deepEqual(rulesToV2([
    { permission: 'bash', pattern: 'npm test*', action: 'deny' },
    { permission: 'edit', pattern: 'C:/w/**', action: 'allow' },
    { permission: 'external_directory', pattern: 'C:/etc/*', action: 'ask' },
    { permission: 'todowrite', action: 'allow' },
    null,
    { permission: '' },
  ]), [
    { action: 'bash', resource: 'npm test*', effect: 'ask' },
    { action: 'edit', resource: 'C:/w/**', effect: 'allow' },
    { action: 'external_directory', resource: 'C:/etc/*', effect: 'ask' },
    { action: 'todowrite', resource: '*', effect: 'allow' },
  ])
})

test('sessionFromV2: the session names its folder itself; the caller\'s cwd is only the fallback', () => {
  assert.equal(sessionFromV2({ location: { directory: 'C:/real' }, directory: 'C:/flat', id: S }, 'C:/caller').directory, 'C:/real')
  assert.equal(sessionFromV2({ directory: 'C:/flat', id: S }, 'C:/caller').directory, 'C:/flat')
  assert.equal(sessionFromV2({ id: S }, 'C:/caller').directory, 'C:/caller')
  assert.deepEqual(sessionFromV2({ id: S }), { id: S }, 'no directory anywhere: none is invented')
  assert.equal(sessionFromV2({ location: { directory: 'C:/real' } }), null, 'no id, no session')
})

// ------------------------------------------------------------------ the flat listing

test('messagesFromV2: the flat 2.x listing becomes the {info, parts} entries the projector loads', () => {
  const rows = [
    { id: 'msg_u1', time: { created: 1000 }, type: 'user', text: 'hello', files: [{ url: 'data:image/png;base64,xx', mime: 'image/png', filename: 'shot.png' }] },
    // Record types the 1.x view has no place for are dropped.
    { id: 'msg_sw', time: { created: 1100 }, type: 'agent-switched', agent: 'build' },
    { id: 'msg_idle', time: { created: 1150 }, type: 'idle', outcome: 'succeeded' },
    { id: 'msg_a1', time: { created: 2000, completed: 2500 }, type: 'assistant', agent: 'build', model: { providerID: 'p', id: 'm' },
      tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } }, finish: 'stop',
      content: [
        { type: 'reasoning', text: 'thinking' },
        { type: 'text', text: 'the answer' },
        { type: 'tool', id: 'call_1', name: 'read', state: { status: 'completed', input: { filePath: 'a.txt' }, content: [{ type: 'text', text: 'file text' }] } },
      ] },
    // A step that failed: its own assistant message, still under the turn's user message.
    { id: 'msg_a2', time: { created: 3000 }, type: 'assistant', agent: 'build', error: FREE_LIMIT,
      content: [{ type: 'tool', id: 'call_2', name: 'bash', state: { status: 'error', input: { command: 'x' }, error: { type: 'ToolError', message: 'boom' } } }] },
  ]
  const [user, assistant, failed] = messagesFromV2(rows, S)
  assert.deepEqual(messagesFromV2({ data: rows }, S).map((entry) => entry.info.id), ['msg_u1', 'msg_a1', 'msg_a2'])
  assert.deepEqual(user.parts.map((part) => part.type), ['text', 'file'])
  assert.equal(user.parts[0].id, 'msg_u1:text:0')
  assert.equal(user.parts[0].text, 'hello')
  assert.equal(user.parts[1].filename, 'shot.png')
  assert.equal(assistant.info.parentID, 'msg_u1', 'the turn\'s user message is reconstructed')
  assert.equal(assistant.info.modelID, 'm')
  assert.deepEqual(assistant.info.tokens, { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } })
  assert.equal(assistant.info.finish, 'stop')
  assert.equal('agentID' in assistant.info, false, 'a 2.x agent name must never read as a MiMo slice agent')
  assert.deepEqual(assistant.parts.map((part) => part.id), ['msg_a1:reasoning:0', 'msg_a1:text:0', 'msg_a1:tool:call_1'])
  assert.deepEqual(assistant.parts[2].state, { status: 'completed', input: { filePath: 'a.txt' }, output: 'file text' })
  assert.deepEqual(failed.info.error, errorToV1(FREE_LIMIT))
  assert.equal(failed.info.parentID, 'msg_u1')
  assert.deepEqual(failed.parts[0].state, { status: 'error', input: { command: 'x' }, error: { name: 'ToolError', data: { message: 'boom' } } })
})

// ------------------------------------------------------------------ the stream vocabulary

test('the measured 429 turn sequence maps exactly: no retry.scheduled, the failure ends the turn', () => {
  const v2 = new V2Stream()
  const first = v2.events('session.inbox.enqueued', { sessionID: S, inboxID: 'msg_u1', item: { type: 'user', payload: { text: 'PONG' }, delivery: 'steer' } })
  assert.deepEqual(first.map((event) => event.type), ['message.updated', 'message.part.updated'])
  assert.deepEqual({ ...first[0].properties.info, time: null }, { id: 'msg_u1', sessionID: S, role: 'user', time: null })
  assert.equal(first[1].properties.part.text, 'PONG')
  assert.deepEqual(v2.events('session.execution.started', { sessionID: S }), [])
  assert.equal(v2.live(S), true)
  const step = v2.events('session.step.started', { sessionID: S, assistantMessageID: 'msg_a1', started: 2000, model: { providerID: 'p', id: 'm' } })
  assert.deepEqual({ ...step[0].properties.info, time: null },
    { id: 'msg_a1', sessionID: S, role: 'assistant', parentID: 'msg_u1', modelID: 'm', providerID: 'p', time: null })
  // The measured sequence has step.failed on the wire and NO retry.scheduled: the 1.x view has no row for it.
  assert.deepEqual(v2.events('session.step.failed', { sessionID: S, assistantMessageID: 'msg_a1', error: FREE_LIMIT }), [])
  const end = v2.events('session.execution.failed', { sessionID: S, error: FREE_LIMIT })
  assert.deepEqual(end.map((event) => event.type), ['session.error', 'session.idle'])
  assert.deepEqual(end[0].properties.error, errorToV1(FREE_LIMIT))
  assert.equal(v2.live(S), false, 'the failed execution is off the live set')
})

test('text, reasoning and tool events map onto the 1.x part vocabulary with the ids the stored listing synthesizes', () => {
  const v2 = new V2Stream()
  v2.events('session.inbox.enqueued', { sessionID: S, inboxID: 'msg_u1', item: { type: 'user', payload: { text: 'go' } } })
  assert.deepEqual(v2.events('session.text.started', { sessionID: S, assistantMessageID: 'msg_a1', ordinal: 0 }),
    [{ type: 'message.part.updated', properties: { part: { id: 'msg_a1:text:0', messageID: 'msg_a1', sessionID: S, type: 'text', text: '' } } }])
  assert.deepEqual(v2.events('session.text.delta', { sessionID: S, assistantMessageID: 'msg_a1', ordinal: 0, delta: 'hel' }),
    [{ type: 'message.part.delta', properties: { sessionID: S, messageID: 'msg_a1', partID: 'msg_a1:text:0', field: 'text', delta: 'hel' } }])
  assert.deepEqual(v2.events('session.text.ended', { sessionID: S, assistantMessageID: 'msg_a1', ordinal: 0, text: 'hello' }),
    [{ type: 'message.part.updated', properties: { part: { id: 'msg_a1:text:0', messageID: 'msg_a1', sessionID: S, type: 'text', text: 'hello' } } }])
  assert.deepEqual(v2.events('session.reasoning.delta', { sessionID: S, assistantMessageID: 'msg_a1', ordinal: 1, delta: 'hmm' }),
    [{ type: 'message.part.delta', properties: { sessionID: S, messageID: 'msg_a1', partID: 'msg_a1:reasoning:1', field: 'text', delta: 'hmm' } }])
  // Tools: the name arrives with input.started, the whole input with called, the result with success.
  assert.deepEqual(v2.events('session.tool.input.started', { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_1', name: 'read' }),
    [{ type: 'message.part.updated', properties: { part: { id: 'msg_a1:tool:call_1', messageID: 'msg_a1', sessionID: S, type: 'tool', callID: 'call_1', tool: 'read', state: { status: 'pending', input: {} } } } }])
  assert.deepEqual(v2.events('session.tool.called', { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_1', input: { filePath: 'a.txt' } }),
    [{ type: 'message.part.updated', properties: { part: { id: 'msg_a1:tool:call_1', messageID: 'msg_a1', sessionID: S, type: 'tool', callID: 'call_1', tool: 'read', state: { status: 'running', input: { filePath: 'a.txt' } } } } }])
  // An update that says nothing about the input keeps the row's arguments (a progress event carries metadata only).
  const progress = v2.events('session.tool.progress', { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_1', metadata: { lines: 3 } })
  assert.deepEqual(progress[0].properties.part.state, { status: 'running', input: { filePath: 'a.txt' }, metadata: { lines: 3 } })
  const success = v2.events('session.tool.success', { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_1', content: [{ type: 'text', text: 'file text' }] })
  assert.deepEqual(success[0].properties.part.state, { status: 'completed', input: { filePath: 'a.txt' }, output: 'file text' })
  // A failed call keeps its error in the shape errorInfoOf reads.
  const failure = v2.events('session.tool.failed', { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_2', name: 'bash', error: { type: 'ToolError', message: 'boom' }, content: [{ type: 'text', text: 'nope' }] })
  assert.deepEqual(failure[0].properties.part.state, { status: 'error', input: {}, output: 'nope', error: { name: 'ToolError', data: { message: 'boom' } } })
  // The finished call's name is not kept for a later call of the same id.
  assert.equal(v2.events('session.tool.called', { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_1' })[0].properties.part.tool, 'tool')
})

test('step.ended re-emits the assistant message whole, with its tokens', () => {
  const v2 = new V2Stream()
  v2.events('session.inbox.enqueued', { sessionID: S, inboxID: 'msg_u1', item: { type: 'user', payload: { text: 'go' } } })
  v2.events('session.step.started', { sessionID: S, assistantMessageID: 'msg_a1', started: 2000, model: { providerID: 'p', id: 'm' } })
  const [ended] = v2.events('session.step.ended', { sessionID: S, assistantMessageID: 'msg_a1', tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 2, write: 3 } } })
  assert.deepEqual({ ...ended.properties.info, time: null }, {
    id: 'msg_a1', sessionID: S, role: 'assistant', parentID: 'msg_u1', modelID: 'm', providerID: 'p',
    tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 2, write: 3 } }, time: null,
  })
  assert.ok(Number.isFinite(ended.properties.info.time.completed))
})

test('execution ends: succeeded and interrupted go straight to idle; each clears the turn state', () => {
  const v2 = new V2Stream()
  v2.events('session.execution.started', { sessionID: S })
  v2.events('session.step.started', { sessionID: S, assistantMessageID: 'msg_a1' })
  assert.deepEqual(v2.events('session.execution.succeeded', { sessionID: S }), [{ type: 'session.idle', properties: { sessionID: S } }])
  assert.equal(v2.live(S), false)
  v2.events('session.execution.started', { sessionID: S })
  v2.events('session.step.started', { sessionID: S, assistantMessageID: 'msg_a2' })
  assert.deepEqual(v2.events('session.execution.interrupted', { sessionID: S }), [{ type: 'session.idle', properties: { sessionID: S } }])
  assert.equal(v2.live(S), false)
})

test('retry and status events keep the 1.x retry card fed', () => {
  const v2 = new V2Stream()
  assert.deepEqual(v2.events('session.retry.scheduled', { sessionID: S, attempt: 3, at: 123, error: FREE_LIMIT }),
    [{ type: 'session.status', properties: { sessionID: S, status: { type: 'retry', attempt: 3, message: FREE_LIMIT.message, next: 123 } } }])
  assert.deepEqual(v2.events('session.status', { sessionID: S, status: { attempt: 2, message: 'provider busy', next: 456 } }),
    [{ type: 'session.status', properties: { sessionID: S, status: { type: 'retry', attempt: 2, message: 'provider busy', next: 456 } } }])
  assert.deepEqual(v2.events('session.status', { sessionID: S, status: { type: 'busy' } }),
    [{ type: 'session.status', properties: { sessionID: S, status: { type: 'busy' } } }])
  assert.deepEqual(v2.events('session.status', { sessionID: S, status: {} }), [])
})

test('selections are per session: created seeds, model/agent.selected update', () => {
  const v2 = new V2Stream()
  v2.events('session.created', { sessionID: S, model: { providerID: 'p', id: 'm' } })
  assert.deepEqual(v2.selection(S), { model: { providerID: 'p', id: 'm' }, agent: undefined })
  v2.events('session.model.selected', { sessionID: S, model: { providerID: 'p2', id: 'm2', variant: 'x' } })
  v2.events('session.agent.selected', { sessionID: S, agent: 'plan' })
  assert.deepEqual(v2.selection(S), { model: { providerID: 'p2', id: 'm2', variant: 'x' }, agent: 'plan' })
  v2.events('session.created', { sessionID: 'ses_other', model: { providerID: 'p', id: 'm' } })
  assert.deepEqual(v2.selection('ses_other'), { model: { providerID: 'p', id: 'm' }, agent: undefined })
  assert.deepEqual(v2.selection(S), { model: { providerID: 'p2', id: 'm2', variant: 'x' }, agent: 'plan' })
})

test('permission asks keep the 1.x card\'s vocabulary; the reply event routes by requestID', () => {
  const v2 = new V2Stream()
  assert.deepEqual(v2.events('permission.asked', {
    sessionID: S, id: 'per_1', action: 'bash', resources: ['*'], save: ['command:*'], message: 'Run the build?',
    source: { type: 'tool', id: 'call_1', messageID: 'msg_a1' }, metadata: { command: 'npm test' },
  }), [{ type: 'permission.asked', properties: {
    sessionID: S, id: 'per_1', permission: 'bash', patterns: ['*'], metadata: { command: 'npm test' },
    tool: { callID: 'call_1', messageID: 'msg_a1' }, always: ['command:*'], message: 'Run the build?',
  } }])
  assert.deepEqual(v2.events('permission.replied', { sessionID: S, requestID: 'per_1' }),
    [{ type: 'permission.replied', properties: { sessionID: S, requestID: 'per_1' } }])
})

test('an agent form surfaces as a readable line (its reply route is stage D)', () => {
  const v2 = new V2Stream()
  const events = v2.events('form.created', { sessionID: S, form: { id: 'form_1', title: 'Confirm the plan', fields: [
    { key: 'approach', title: 'Approach', required: true }, { key: 'secret', hidden: true }, { key: 'notes' },
  ] } })
  assert.deepEqual(events.map((event) => event.type), ['message.updated', 'message.part.updated'])
  const text = events[1].properties.part.text
  assert.match(text, /Confirm the plan/)
  assert.match(text, /Approach \(required\)/)
  assert.match(text, /- notes/)
  assert.doesNotMatch(text, /secret/)
  assert.match(text, /cannot be answered from this app yet/)
})

test('events without a 1.x row degrade to nothing — never an error', () => {
  const v2 = new V2Stream()
  for (const type of ['session.usage.updated', 'session.instructions.updated', 'session.compaction.started', 'session.updated',
    'session.deleted', 'session.forked', 'mcp.status.changed', 'server.heartbeat', 'something.new']) {
    assert.deepEqual(v2.events(type, { sessionID: S }), [])
  }
  assert.deepEqual(v2.events('session.step.started', {}), [], 'no sessionID, no events')
  assert.deepEqual(v2.events('session.text.delta', { sessionID: S, assistantMessageID: 'm', ordinal: 'x' }), [])
})

// ------------------------------------------------------------------ dispatch

test('the v2 branch dispatches every mapped event to its own session only', () => {
  const { bridge } = bridgeFor()
  const seen = []
  bridge.threads.set('ses_a', { info: { id: 'ses_a', title: 'A' }, onEvent: (type, props) => seen.push(['a', type, props]) })
  bridge.threads.set(S, { info: { id: S, title: 'B' }, onEvent: (type, props) => seen.push(['b', type, props]) })
  bridge.onEvent({ type: 'session.step.started', properties: { sessionID: S, assistantMessageID: 'msg_a1', started: 1 } })
  assert.equal(seen.length, 1)
  assert.equal(seen[0][0], 'b')
  assert.deepEqual({ ...seen[0][2].info, time: null },
    { id: 'msg_a1', sessionID: S, role: 'assistant', parentID: undefined, time: null })
  seen.length = 0
  bridge.onEvent({ type: 'session.text.delta', properties: { sessionID: S, assistantMessageID: 'msg_a1', ordinal: 0, delta: 'x' } })
  assert.deepEqual(seen.map(([who, type]) => [who, type]), [['b', 'message.part.delta']])
  // 2.x's rename replays as the 1.x session.updated the thread acts on.
  seen.length = 0
  bridge.onEvent({ type: 'session.renamed', properties: { sessionID: 'ses_a', title: 'Renamed' } })
  assert.deepEqual(seen, [['a', 'session.updated', { info: { id: 'ses_a', title: 'Renamed' } }]])
  // An ask for a session nobody loaded here loads it.
  let opened = null
  bridge.openAny = async (id) => { opened = id; return null }
  bridge.onEvent({ type: 'permission.asked', properties: { sessionID: 'ses_z', id: 'per_9', action: 'bash' } })
  assert.equal(opened, 'ses_z')
})

test('the per-turn sync POSTs only what changed about the session\'s model and agent', async () => {
  const { bridge, calls } = bridgeFor()
  await bridge.v2SyncSession(S, { model: { providerID: 'p', id: 'm' }, agent: 'build' })
  assert.deepEqual(calls.map((call) => `${call.method} ${call.route}`), ['POST /api/session/ses_v2/model', 'POST /api/session/ses_v2/agent'])
  assert.deepEqual(calls[0].options.body, { model: { providerID: 'p', id: 'm' } })
  assert.deepEqual(calls[1].options.body, { agent: 'build' })
  assert.equal('directory' in calls[0].options, false)
  const after = calls.length
  await bridge.v2SyncSession(S, { model: { providerID: 'p', id: 'm' }, agent: 'build' })
  assert.equal(calls.length, after, 'unchanged: nothing POSTed')
  await bridge.v2SyncSession(S, { model: { providerID: 'p2', id: 'm2', variant: 'x' }, agent: 'build' })
  assert.deepEqual(calls.slice(after).map((call) => call.route), ['/api/session/ses_v2/model'])
  assert.deepEqual(calls.at(-1).options.body, { model: { providerID: 'p2', id: 'm2', variant: 'x' } })
})

// ------------------------------------------------------------------ agent reads

test('agent reads take the generation\'s route and unwrap 2.x\'s {location, data}', async () => {
  const { bridge, calls } = bridgeFor([
    ['GET /api/agent', { location: { directory: 'C:/w' }, data: [
      { name: 'build', permissions: [{ action: 'external_directory', resource: 'C:/etc/*', effect: 'allow' }, { action: 'bash', resource: '*', effect: 'allow' }] },
      { name: 'plan', permission: [{ permission: 'external_directory', pattern: 'C:/data/*', action: 'allow' }] },
    ] }],
  ])
  assert.deepEqual(await bridge.agents('C:/w'), [
    { name: 'build', permissions: [{ action: 'external_directory', resource: 'C:/etc/*', effect: 'allow' }, { action: 'bash', resource: '*', effect: 'allow' }] },
    { name: 'plan', permission: [{ permission: 'external_directory', pattern: 'C:/data/*', action: 'allow' }] },
  ])
  assert.deepEqual((await bridge.agentList('C:/w')).map((agent) => agent.name), ['build', 'plan'])
  const listed = calls.length
  await bridge.agentList('C:/w')
  assert.equal(calls.length, listed, 'the agent list is cached for a minute')
  // 2.x {action, resource, effect} → the 1.x ruleset allowedExternalDirs reads (absolute dirs only:
  // a POSIX host does not read C:/ as absolute, so the expectation follows the platform).
  assert.deepEqual(await bridge.agentDirs('C:/w', 'build'), path.isAbsolute('C:/etc') ? ['C:/etc'] : [])
  assert.deepEqual(await bridge.agentDirs('C:/w', 'plan'), path.isAbsolute('C:/data') ? ['C:/data'] : [])

  const v1 = bridgeFor([['GET /agent', [{ name: 'build', permission: [{ permission: 'external_directory', pattern: 'C:/data/*', action: 'allow' }] }]]], 'v1')
  const answer = await v1.bridge.agents('C:/w')
  assert.deepEqual(answer, [{ name: 'build', permission: [{ permission: 'external_directory', pattern: 'C:/data/*', action: 'allow' }] }])
  assert.equal(v1.calls[0].options.directory, 'C:/w', 'the 1.x read scopes by directory')
  assert.deepEqual(await v1.bridge.agentDirs('C:/w', 'build'), path.isAbsolute('C:/data') ? ['C:/data'] : [])
})

// ------------------------------------------------------------------ the turn flow

test('a 2.x turn: the POST answers the user item, the stream completes the turn, tokens land', async () => {
  const { bridge, notes, calls } = bridgeFor([
    ['POST /api/session/ses_v2/prompt', () => ({ data: { id: 'msg_u1', sessionID: S, time: { created: 1000 }, type: 'user', payload: { text: 'hello' }, delivery: 'steer' } })],
  ])
  const thread = threadFor(bridge)
  const { turn } = await thread.startTurn({ input: [{ type: 'text', text: 'hello', text_elements: [] }] })
  await flush()
  assert.equal(turn.id, 'msg_u1')
  // The per-turn sync: the model, then the agent — no ?directory, no variant (the catalog has none).
  assert.deepEqual(calls.map((call) => `${call.method} ${call.route}`), [
    'POST /api/session/ses_v2/model', 'POST /api/session/ses_v2/agent', 'POST /api/session/ses_v2/prompt',
  ])
  assert.deepEqual(calls[0].options.body, { model: { providerID: 'p', id: 'm' } })
  assert.deepEqual(calls[1].options.body, { agent: 'build' })
  assert.deepEqual(calls[2].options.body, { text: 'hello' })
  assert.equal('directory' in calls[2].options, false)
  assert.ok(notes.some((note) => note.method === 'turn/started' && note.params.turn.id === 'msg_u1'))
  assert.ok(notes.some((note) => note.method === 'item/completed' && note.params.item.type === 'userMessage'))
  // The SSE copy of the same message is a no-op: the echo re-emits the same info (the mapper
  // keeps the created time first seen) and onMessage's known check skips the turn machinery.
  bridge.onEvent({ type: 'session.inbox.enqueued', properties: { sessionID: S, inboxID: 'msg_u1', item: { type: 'user', payload: { text: 'hello' }, delivery: 'steer' } } })
  assert.equal(notes.filter((note) => note.method === 'turn/started').length, 1)

  bridge.onEvent({ type: 'session.execution.started', properties: { sessionID: S } })
  bridge.onEvent({ type: 'session.step.started', properties: { sessionID: S, assistantMessageID: 'msg_a1', started: 2000, model: { providerID: 'p', id: 'm' } } })
  bridge.onEvent({ type: 'session.text.started', properties: { sessionID: S, assistantMessageID: 'msg_a1', ordinal: 0 } })
  bridge.onEvent({ type: 'session.text.delta', properties: { sessionID: S, assistantMessageID: 'msg_a1', ordinal: 0, delta: 'hel' } })
  bridge.onEvent({ type: 'session.text.ended', properties: { sessionID: S, assistantMessageID: 'msg_a1', ordinal: 0, text: 'hello' } })
  bridge.onEvent({ type: 'session.tool.input.started', properties: { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_1', name: 'read' } })
  bridge.onEvent({ type: 'session.tool.called', properties: { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_1', input: { filePath: 'a.txt' } } })
  bridge.onEvent({ type: 'session.tool.success', properties: { sessionID: S, assistantMessageID: 'msg_a1', id: 'call_1', content: [{ type: 'text', text: 'file text' }] } })
  bridge.onEvent({ type: 'session.step.ended', properties: { sessionID: S, assistantMessageID: 'msg_a1', tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 2, write: 3 } } } })
  bridge.onEvent({ type: 'session.execution.succeeded', properties: { sessionID: S } })
  await flush()

  const completed = notes.filter((note) => note.method === 'turn/completed').at(-1)
  assert.equal(completed.params.turn.status, 'completed')
  assert.equal(completed.params.turn.error, null)
  const usage = notes.filter((note) => note.method === 'thread/tokenUsage/updated').at(-1)
  assert.equal(usage.params.turnId, 'msg_u1')
  assert.equal(usage.params.tokenUsage.total.totalTokens, tokenBreakdown({ input: 10, output: 5, reasoning: 0, cache: { read: 2, write: 3 } }).totalTokens)
  const [stored] = thread.turns()
  assert.equal(stored.id, 'msg_u1')
  assert.deepEqual(stored.items.map((item) => item.type), ['userMessage', 'agentMessage', 'commandExecution'])
  assert.equal(stored.items[1].id, 'msg_a1:text:0')
  assert.equal(stored.items[1].text, 'hello')
  assert.equal(stored.items[2].id, 'msg_a1:tool:call_1')
  assert.equal(stored.items[2].status, 'completed')
  assert.equal(stored.items[2].aggregatedOutput, 'file text')
})

test('a steer on 2.x joins the running turn over the same prompt route', async () => {
  let n = 0
  const { bridge, notes } = bridgeFor([
    ['POST /api/session/ses_v2/prompt', () => { n += 1; return { data: { id: `msg_u${n}`, sessionID: S, time: { created: 1000 + n }, type: 'user', payload: { text: n === 1 ? 'hello' : 'more' }, delivery: 'steer' } } }],
  ])
  const thread = threadFor(bridge)
  await thread.startTurn({ input: [{ type: 'text', text: 'hello' }] })
  await flush()
  const steered = await thread.steer({ input: [{ type: 'text', text: 'more' }], clientUserMessageId: 'cid_1' })
  await flush()
  assert.equal(steered.turnId, 'msg_u1')
  const items = notes.filter((note) => note.method === 'item/completed' && note.params.item.type === 'userMessage')
  assert.equal(items.at(-1).params.turnId, 'msg_u1', 'the steer lands in the running turn')
  assert.equal(items.at(-1).params.item.clientId, 'cid_1')
  assert.equal(thread.turns().at(-1).items.filter((item) => item.type === 'userMessage').length, 2, 'the steered message shows under the same turn')
})

test('a free-tier 429 on the turn\'s own POST rejects the start with the wait, and starts no turn', async () => {
  const { bridge, notes } = bridgeFor()
  bridge.api = async (method, route, options = {}) => {
    if (method === 'POST' && route === '/api/session/ses_v2/prompt') {
      const error = new Error('Free usage limit reached.')
      error.status = 429
      error.body = { data: { retryAfterMs: WAIT_MS } }
      throw error
    }
    return {}
  }
  const thread = threadFor(bridge)
  await assert.rejects(thread.startTurn({ input: [{ type: 'text', text: 'hello' }] }), (error) => {
    assert.match(error.message, /rate limit renews in 17 h 06 min/)
    assert.equal(error.data?.codexErrorInfo, 'rateLimitExceeded')
    return true
  })
  assert.equal(thread.activeTurn, null)
  assert.equal(notes.filter((note) => note.method === 'turn/started').length, 0)
})

test('the measured mid-turn 429 fails the turn as the app\'s rate limit', async () => {
  const { bridge, notes } = bridgeFor([
    ['POST /api/session/ses_v2/prompt', () => ({ data: { id: 'msg_u1', sessionID: S, time: { created: 1000 }, type: 'user', payload: { text: 'hello' }, delivery: 'steer' } })],
  ])
  const thread = threadFor(bridge)
  await thread.startTurn({ input: [{ type: 'text', text: 'hello' }] })
  await flush()
  // The measured sequence: step.started → step.failed → execution.failed (no retry.scheduled on the wire).
  bridge.onEvent({ type: 'session.execution.started', properties: { sessionID: S } })
  bridge.onEvent({ type: 'session.step.started', properties: { sessionID: S, assistantMessageID: 'msg_a1', started: 2000 } })
  bridge.onEvent({ type: 'session.step.failed', properties: { sessionID: S, assistantMessageID: 'msg_a1', error: FREE_LIMIT } })
  bridge.onEvent({ type: 'session.execution.failed', properties: { sessionID: S, error: FREE_LIMIT } })
  await flush()
  assert.ok(notes.some((note) => note.method === 'error' && note.params.error.codexErrorInfo === 'rateLimitExceeded'), 'the error is said once, live')
  const failed = notes.filter((note) => note.method === 'turn/completed').at(-1)
  assert.equal(failed.params.turn.status, 'failed')
  assert.equal(failed.params.turn.error.codexErrorInfo, 'rateLimitExceeded')
  assert.match(failed.params.turn.error.message, /Free usage limit reached/)
  assert.equal(thread.busy, false)
  assert.equal(thread.activeTurn, null)
})

test('interrupt on 2.x POSTs the session\'s interrupt route, scoped by the session id alone', async () => {
  const { bridge, calls } = bridgeFor()
  const thread = threadFor(bridge)
  await thread.interrupt()
  const call = calls.at(-1)
  assert.equal(`${call.method} ${call.route}`, 'POST /api/session/ses_v2/interrupt')
  assert.equal('directory' in call.options, false)
})

test('reload on 2.x walks the paged listing and reads busy from the live executions', async () => {
  const userRow = { id: 'msg_u1', time: { created: 1000 }, type: 'user', text: 'hello' }
  const assistantRow = { id: 'msg_a1', time: { created: 2000, completed: 2500 }, type: 'assistant', agent: 'build', model: { providerID: 'p', id: 'm' }, finish: 'stop',
    content: [{ type: 'text', text: 'the answer' }] }
  const { bridge, calls } = bridgeFor([
    ['GET /api/session/ses_v2', { data: { id: S, location: { directory: 'C:/w' }, time: { created: 1, updated: 2 }, title: 'Chat' } }],
    ['GET /api/session/ses_v2/message', (options) => {
      // The measured 2.2.6 behavior: a cursor carries the first page's order, and sending both is a 400.
      if (options.query?.cursor && options.query?.order) throw Object.assign(new Error('Cursor cannot be combined with order'), { status: 400, body: { _tag: 'InvalidCursorError' } })
      return options.query?.cursor ? { data: [assistantRow], cursor: {} } : { data: [userRow], cursor: { next: 'cur2' } }
    }],
  ])
  const thread = threadFor(bridge)
  await thread.reload()
  const listing = calls.filter((call) => call.route.endsWith('/message'))
  assert.deepEqual(listing.map((call) => call.options.query), [{ order: 'asc' }, { cursor: 'cur2' }], 'later pages send only their cursor')
  assert.equal(thread.info.title, 'Chat')
  assert.equal(thread.cwd, 'C:/w', 'the session\'s own directory won')
  const [stored] = thread.turns()
  assert.equal(stored.id, 'msg_u1')
  assert.deepEqual(stored.items.map((item) => item.type), ['userMessage', 'agentMessage'])
  assert.equal(stored.status, 'completed')

  // A bridge that (re)started mid-turn reads busy from the executions it saw live.
  bridge.v2.executing.add(S)
  await thread.reload()
  assert.equal(thread.busy, true)
  assert.equal(thread.status().type, 'active')
  // With no execution seen live (the limitation): the thread does not stay busy — and the
  // completed history it reloaded reads as the completed turn it is.
  bridge.v2.executing.delete(S)
  await thread.reload()
  assert.equal(thread.busy, false)
  assert.equal(thread.activeTurn, null)
  assert.equal(thread.status().type, 'idle')
  assert.equal(thread.turns().at(-1).status, 'completed')
})

test('createThread on 2.x POSTs /api/session and takes the session\'s own directory and model', async () => {
  const folder = tmp()
  const { bridge, calls } = bridgeFor([
    ['POST /api/session', () => ({ data: { id: 'ses_new', location: { directory: folder }, time: { created: 1, updated: 1 }, title: '', model: { providerID: 'p', id: 'm' } } })],
  ])
  const thread = await bridge.createThread({ cwd: folder })
  assert.equal(thread.id, 'ses_new')
  assert.equal(thread.cwd, folder)
  assert.equal(thread.model, 'p/m', 'the created session\'s model seeds the thread')
  const created = calls.find((call) => call.route === '/api/session')
  assert.equal(created.method, 'POST')
  assert.equal('directory' in created.options, false)
  assert.deepEqual(created.options.body, { location: { directory: folder } }, 'the selected folder is sent the 2.x way')
})

test('createThread refuses a missing or relative workspace instead of using the home folder', async () => {
  const { bridge, calls } = bridgeFor([])
  await assert.rejects(bridge.createThread({}), /cwd is required/)
  await assert.rejects(bridge.createThread({ cwd: 'relative/dir' }), /cwd must be absolute/)
  assert.equal(calls.filter((call) => call.route === '/api/session').length, 0, 'nothing reached the server')
})

test('createThread refuses a workspace that is gone or is not a folder, with the path the user chose', async () => {
  const { bridge, calls } = bridgeFor([])
  const missing = path.join(tmp(), 'gone')
  await assert.rejects(bridge.createThread({ cwd: missing }), (error) => error.message.includes(missing) && /unavailable/.test(error.message))
  const file = path.join(tmp(), 'file.txt')
  fs.writeFileSync(file, 'x')
  await assert.rejects(bridge.createThread({ cwd: file }), /is not a directory/)
  // A folder that exists is accepted and reported as its real path (symlinks resolved).
  const folder = tmp()
  assert.equal(await bridge.normalizeCwd(folder), fs.realpathSync(folder))
  assert.equal(calls.filter((call) => call.route === '/api/session').length, 0, 'nothing reached the server')
})

test('a session with no stored folder is refused rather than widened to the home folder', () => {
  const { bridge } = bridgeFor([])
  assert.throws(() => new LiveThread(bridge, { info: { id: 'ses_nocwd' } }), /has no workspace folder/)
  // A session the bridge knows (its folder recorded when it was created) still opens.
  const stored = path.join(bridge.homeDir(), 'w')
  bridge.store.update('ses_stored', { cwd: stored })
  assert.equal(new LiveThread(bridge, { info: { id: 'ses_stored' } }).cwd, stored)
})

test('2.x commands POST {name, text, files?}; prompts carry attachments as v2 files; web images are refused before anything is sent', async () => {
  let commands = 0
  const { bridge, calls } = bridgeFor([
    ['POST /api/session/ses_v2/command', () => { commands += 1; return { data: { id: `msg_c${commands}`, sessionID: S, time: { created: 1000 }, type: 'user', payload: { text: 'now' }, delivery: 'steer' } } }],
    ['POST /api/session/ses_v2/prompt', () => ({ data: { id: 'msg_u2', sessionID: S, time: { created: 2000 }, type: 'user', payload: { text: 'look' }, delivery: 'steer' } })],
  ])
  const thread = threadFor(bridge)
  const { turn } = await thread.startTurn({ input: [{ type: 'text', text: '/init now' }, { type: 'skill', name: 'init', path: 'command:init' }] })
  await flush()
  assert.equal(turn.id, 'msg_c1')
  const command = calls.find((call) => call.route === '/api/session/ses_v2/command')
  assert.deepEqual(command.options.body, { name: 'init', text: 'now' })
  assert.ok(calls.some((call) => call.route === '/api/session/ses_v2/model'), 'the session\'s model/agent were synced first')
  bridge.onEvent({ type: 'session.execution.succeeded', properties: { sessionID: S } })
  await flush()

  // An image (localImage) and a mentioned file reach the prompt as 2.x files: v2 reads them itself.
  const started = await thread.startTurn({ input: [
    { type: 'text', text: 'look' },
    { type: 'localImage', path: 'C:/w/shot.png' },
    { type: 'mention', name: 'notes.txt', path: 'C:/w/notes.txt' },
  ] })
  await flush()
  assert.equal(started.turn.id, 'msg_u2')
  const prompt = calls.filter((call) => call.route === '/api/session/ses_v2/prompt').at(-1)
  // The URI is a real file: URL (pathToFileURL), not 'file://' + the path: on Windows the old form was
  // 'file://C:%5C...', which the server refuses as an invalid attachment URI.
  assert.deepEqual(prompt.options.body, { text: 'look', files: [
    { uri: pathToFileURL('C:/w/shot.png').href, name: 'shot.png' },
    { uri: pathToFileURL('C:/w/notes.txt').href, name: 'notes.txt' },
  ] })
  bridge.onEvent({ type: 'session.execution.succeeded', properties: { sessionID: S } })
  await flush()

  // A command carries the same files.
  const commanded = await thread.startTurn({ input: [
    { type: 'text', text: '/init again' },
    { type: 'skill', name: 'init', path: 'command:init' },
    { type: 'localImage', path: 'C:/w/shot2.png' },
  ] })
  await flush()
  assert.equal(commanded.turn.id, 'msg_c2')
  const second = calls.filter((call) => call.route === '/api/session/ses_v2/command').at(-1)
  assert.deepEqual(second.options.body, { name: 'init', text: 'again', files: [{ uri: pathToFileURL('C:/w/shot2.png').href, name: 'shot2.png' }] })
  bridge.onEvent({ type: 'session.execution.succeeded', properties: { sessionID: S } })
  await flush()

  const sent = calls.length
  // A web image address is not fetched by the bridge: refused before the session sync and the POST.
  await assert.rejects(thread.startTurn({ input: [{ type: 'text', text: 'look' }, { type: 'image', url: 'https://example.com/a.png' }] }),
    (error) => { assert.match(error.message, /files or data: URLs, not web addresses/); return true })
  assert.equal(calls.length, sent, 'the refused turn synced and posted nothing')
  await assert.rejects(thread.startTurn({ input: [{ type: 'text', text: 'go' }], outputSchema: { type: 'object', properties: {} } }),
    (error) => { assert.match(error.message, /Structured output isn't supported/); return true })
  await assert.rejects(thread.review({}), (error) => { assert.match(error.message, /Reviews aren't supported/); return true })
  assert.equal(calls.length, sent, 'the refused turns posted nothing')
})

test('a Windows attachment path becomes file:///C:/… (the URI the 2.x server accepts)', { skip: process.platform !== 'win32' }, async () => {
  const { bridge, calls } = bridgeFor([
    ['POST /api/session/ses_v2/prompt', () => ({ data: { id: 'msg_w1', sessionID: S, time: { created: 3000 }, type: 'user', payload: { text: 'look' }, delivery: 'steer' } })],
  ])
  const thread = threadFor(bridge)
  await thread.startTurn({ input: [{ type: 'text', text: 'look' }, { type: 'localImage', path: 'C:\\w\\shot.png' }] })
  await flush()
  const prompt = calls.filter((call) => call.route === '/api/session/ses_v2/prompt').at(-1)
  assert.deepEqual(prompt.options.body.files, [{ uri: 'file:///C:/w/shot.png', name: 'shot.png' }])
})
