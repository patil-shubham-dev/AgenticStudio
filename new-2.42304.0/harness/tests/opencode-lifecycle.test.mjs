// The bounded lifecycle of a plain-chat turn: a prompt that fails before it
// becomes a turn says what happened and one next action (unauthorized, rate
// limit, provider error, unreachable, timeout, server exit), an abort does not
// start a stale turn, and the next prompt after either path works on a clean
// state. Plus the catalog's tolerance for a malformed provider row.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { FLAVORS } from '../packages/opencode-bridge/src/flavor.js'
import { Bridge, LiveThread, promptFailure } from '../packages/opencode-bridge/src/index.js'
import { ModelCatalog } from '../packages/opencode-bridge/src/models.js'
import { RpcError } from '../packages/opencode-bridge/src/transport.js'

const made = []
const tmp = () => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ocb-life-'))); made.push(dir); return dir }
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const S = 'ses_v1'
const flush = () => new Promise((resolve) => setImmediate(resolve))
const waitFor = async (check, label = 'condition') => {
  for (let i = 0; i < 200; i++) { if (check()) return; await new Promise((resolve) => setTimeout(resolve, 5)) }
  throw new Error(`Timed out waiting for ${label}`)
}

function bridgeFor(generation = 'v1') {
  const home = tmp()
  const bridge = new Bridge({ flavor: FLAVORS.opencode, binary: '', stateDir: path.join(home, 'state'), env: { HOME: home, XDG_DATA_HOME: path.join(home, 'data') }, input: new PassThrough(), output: new PassThrough() })
  bridge.serviceRegistration = () => null
  bridge.server = { apiGeneration: generation }
  const notes = []
  bridge.notify = (method, params) => notes.push({ method, params })
  const calls = []
  const routes = []
  bridge.api = async (method, route, options = {}) => {
    calls.push({ method, route, options })
    for (const [pattern, answer] of routes) {
      const [verb, at] = pattern.split(' ')
      if (verb === method && at === route) return typeof answer === 'function' ? answer(options, route) : answer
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
  return { bridge, notes, calls, routes }
}

const threadFor = (bridge) => {
  const thread = new LiveThread(bridge, { info: { id: S, directory: 'C:/w', time: { created: 1 }, title: 'Chat' } })
  bridge.threads.set(S, thread)
  thread.applyParams = async () => {}
  thread.applyRules = async () => {}
  thread.model = 'p/m'
  return thread
}

const userMessage = (id) => ({ type: 'message.updated', properties: { sessionID: S, info: { id, sessionID: S, role: 'user', time: { created: 1000 } } } })

// ------------------------------------------------------------------ mapping

test('promptFailure says what failed and one next action; bridge-raised errors pass through', () => {
  const flavor = FLAVORS.opencode
  const status = (code, message = 'provider said no') => Object.assign(new Error(message), { status: code })

  const unauthorized = promptFailure(flavor, status(401))
  assert.equal(unauthorized.data.codexErrorInfo, 'unauthorized')
  assert.match(unauthorized.message, /sign in or add an API key/i)
  assert.match(unauthorized.message, /Settings › General › Account/)
  assert.equal(promptFailure(flavor, status(403)).data.codexErrorInfo, 'unauthorized')

  const limited = promptFailure(flavor, Object.assign(new Error('Free usage limit reached.'), { status: 429, body: { data: { retryAfterMs: 61560000 } } }))
  assert.equal(limited.data.codexErrorInfo, 'rateLimitExceeded')
  assert.match(limited.message, /rate limit renews in 17 h 06 min/)

  const billing = promptFailure(flavor, status(402, 'Insufficient balance'))
  assert.equal(billing.data.codexErrorInfo, 'usageLimitExceeded')
  assert.equal(billing.data.additionalDetails, 'BILLING')
  assert.match(billing.message, /out of credit/i)

  assert.equal(promptFailure(flavor, status(503, 'The server is overloaded')).data.codexErrorInfo, 'serverOverloaded')
  assert.equal(promptFailure(flavor, status(500)).data.codexErrorInfo, 'internalServerError')
  assert.equal(promptFailure(flavor, status(404, 'Unknown model')).data.codexErrorInfo, 'badRequest')
  assert.match(promptFailure(flavor, status(400)).message, /pick another model/i)

  const unreachable = promptFailure(flavor, new Error('fetch failed'))
  assert.deepEqual(unreachable.data.codexErrorInfo, { httpConnectionFailed: { httpStatusCode: null } })
  assert.match(unreachable.message, /reachable, then try again/i)
  assert.equal(promptFailure(flavor, new Error('odd')).data.codexErrorInfo, 'other')

  // A refusal the bridge raised itself is already actionable; do not add a second hint.
  const rpc = promptFailure(flavor, new RpcError(-32602, 'The message is empty.'))
  assert.equal(rpc.message, 'The message is empty.')
})

// ------------------------------------------------------------------ prompt lifecycle

test('a 401 on the prompt rejects the start with the sign-in action and leaves no stale expectation', async () => {
  const { bridge, calls, routes } = bridgeFor()
  routes.push(['POST /session/ses_v1/prompt_async', () => {
    throw Object.assign(new Error('OpenCode: Unauthorized'), { status: 401 })
  }])
  const thread = threadFor(bridge)
  await assert.rejects(thread.startTurn({ input: [{ type: 'text', text: 'hello' }] }), (error) => {
    assert.equal(error.data?.codexErrorInfo, 'unauthorized')
    assert.match(error.message, /Settings › General › Account/)
    return true
  })
  assert.equal(thread.expect.length, 0)
  assert.equal(thread.startingTurn, false)
  assert.equal(thread.activeTurn, null)

  // The retry is a fresh prompt: the failed expectation is gone, so its user
  // message resolves this start instead of the previous one.
  routes[0] = ['POST /session/ses_v1/prompt_async', {}]
  const pending = thread.startTurn({ input: [{ type: 'text', text: 'again' }] })
  await waitFor(() => calls.filter((call) => call.route.endsWith('/prompt_async')).length === 2, 'the retry prompt')
  bridge.onEvent(userMessage('msg_u2'))
  const { turn } = await pending
  assert.equal(turn.id, 'msg_u2')
})

test('a 1.x 429 on the prompt says the free-tier wait and starts no turn', async () => {
  const { bridge, routes, notes } = bridgeFor()
  routes.push(['POST /session/ses_v1/prompt_async', () => {
    throw Object.assign(new Error('Free usage limit reached.'), { status: 429, body: { data: { retryAfterMs: 61560000 } } })
  }])
  const thread = threadFor(bridge)
  await assert.rejects(thread.startTurn({ input: [{ type: 'text', text: 'hello' }] }), (error) => {
    assert.equal(error.data?.codexErrorInfo, 'rateLimitExceeded')
    assert.match(error.message, /rate limit renews in 17 h 06 min/)
    return true
  })
  assert.equal(notes.filter((note) => note.method === 'turn/started').length, 0)
  assert.equal(thread.activeTurn, null)
})

test('a prompt the server never acknowledges times out with a retry action, then the next prompt works', async () => {
  const { bridge, calls, routes } = bridgeFor()
  bridge.userMessageTimeoutMs = 40
  const thread = threadFor(bridge)
  await assert.rejects(thread.startTurn({ input: [{ type: 'text', text: 'hello' }] }), (error) => {
    assert.match(error.message, /did not accept the message/)
    assert.match(error.message, /reconnect from Settings › Cores/i)
    assert.equal(error.data?.codexErrorInfo, 'other')
    return true
  })
  assert.equal(thread.expect.length, 0)
  assert.equal(thread.startingTurn, false)
  assert.equal(thread.activeTurn, null)

  routes.push(['POST /session/ses_v1/prompt_async', {}])
  const pending = thread.startTurn({ input: [{ type: 'text', text: 'again' }] })
  await waitFor(() => calls.filter((call) => call.route.endsWith('/prompt_async')).length === 2, 'the retry prompt')
  bridge.onEvent(userMessage('msg_u2'))
  assert.equal((await pending).turn.id, 'msg_u2')
})

test('interrupting a prompt still in flight rejects its start instead of announcing a stopped turn', async () => {
  const { bridge, calls } = bridgeFor()
  const thread = threadFor(bridge)
  const pending = thread.startTurn({ input: [{ type: 'text', text: 'hello' }] })
  await waitFor(() => calls.some((call) => call.route.endsWith('/prompt_async')), 'the prompt POST')
  await thread.interrupt()
  // The server creates the user message anyway: it must not revive the aborted start.
  bridge.onEvent(userMessage('msg_u1'))
  await assert.rejects(pending, /Turn interrupted/)
  assert.equal(thread.activeTurn, null)
  assert.ok(calls.some((call) => call.route.endsWith('/abort')), 'the abort route was called')
})

test('after an interrupted turn the next prompt starts a fresh turn', async () => {
  const { bridge, calls, routes } = bridgeFor()
  routes.push(['POST /session/ses_v1/prompt_async', {}])
  const thread = threadFor(bridge)
  const first = thread.startTurn({ input: [{ type: 'text', text: 'one' }] })
  await waitFor(() => calls.some((call) => call.route.endsWith('/prompt_async')), 'the first prompt')
  bridge.onEvent(userMessage('msg_u1'))
  await first
  assert.equal(thread.activeTurn?.id, 'msg_u1')

  await thread.interrupt()
  bridge.onEvent({ type: 'session.idle', properties: { sessionID: S } })
  await flush()
  assert.equal(thread.activeTurn, null)
  assert.equal(thread.busy, false)

  const second = thread.startTurn({ input: [{ type: 'text', text: 'two' }] })
  await waitFor(() => calls.filter((call) => call.route.endsWith('/prompt_async')).length === 2, 'the second prompt')
  bridge.onEvent(userMessage('msg_u2'))
  assert.equal((await second).turn.id, 'msg_u2')
})

test('an unexpected server exit fails an in-flight prompt at once with a restart action', async () => {
  const { bridge, calls } = bridgeFor()
  bridge.api = async (method, route) => {
    calls.push({ method, route })
    if (method === 'POST' && route.endsWith('/prompt_async')) return new Promise(() => {})
    return {}
  }
  const thread = threadFor(bridge)
  const pending = thread.startTurn({ input: [{ type: 'text', text: 'hello' }] })
  await waitFor(() => calls.some((call) => call.route.endsWith('/prompt_async')), 'the prompt POST')
  bridge.serverExited({ code: 1, signal: null })
  await assert.rejects(pending, (error) => {
    assert.match(error.message, /stopped before it accepted the message/)
    assert.match(error.message, /send it again/i)
    return true
  })
  assert.equal(thread.expect.length, 0)
})

test('a malformed provider row is skipped and the usable models beside it still load', async () => {
  const catalog = new ModelCatalog(async () => ({ providers: [null, { id: '' }, { id: 'p', models: { m: { id: 'm', name: 'M' } } }] }))
  const loaded = await catalog.load()
  assert.deepEqual(loaded.entries.map((entry) => entry.id), ['p/m'])

  const junk = new ModelCatalog(async () => 'not a catalog')
  assert.deepEqual((await junk.load()).entries, [])

  // A transient malformed answer is not cached as the catalog: invalidate and reload recovers.
  let answer = 'not a catalog'
  const flaky = new ModelCatalog(async () => (answer === 'not a catalog' ? answer : { providers: [{ id: 'p', models: { m: { id: 'm' } } }] }))
  assert.deepEqual((await flaky.load()).entries, [])
  answer = 'ok'
  flaky.invalidate()
  assert.deepEqual((await flaky.load()).entries.map((entry) => entry.id), ['p/m'])
})
