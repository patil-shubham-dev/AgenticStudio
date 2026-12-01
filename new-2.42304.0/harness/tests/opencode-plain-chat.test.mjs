// Plain chat: an explicit mode for OpenCode (CODE_DESKTOP_CHAT_MODE=plain). No app-tools MCP
// server, no tool definitions on the generated agent, no approval cards or questions, and
// model-list classification that tells free, key-required and unavailable models apart.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { FLAVORS } from '../packages/opencode-bridge/src/flavor.js'
import { Bridge, LiveThread, capabilitiesFor } from '../packages/opencode-bridge/src/index.js'
import { PLAIN_AGENT, plainAgentConfig } from '../packages/opencode-bridge/src/config.js'
import { ModelCatalog } from '../packages/opencode-bridge/src/models.js'

const made = []
const tmp = () => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ocb-plain-'))); made.push(dir); return dir }
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const appToolsEnv = {
  CODE_DESKTOP_AGENT_TOOLS_SERVER: JSON.stringify({ name: 'code_desktop', command: 'node', args: ['server.mjs'] }),
  CODE_DESKTOP_AGENT_TOOLS_SOCKET: 'pipe',
  CODE_DESKTOP_AGENT_TOOLS_TOKEN: 'secret',
}

function bridgeWith(env) {
  const home = tmp()
  const bridge = new Bridge({
    flavor: FLAVORS.opencode, binary: '', stateDir: path.join(home, 'state'),
    env: { HOME: home, XDG_DATA_HOME: path.join(home, 'data'), ...env },
    input: new PassThrough(), output: new PassThrough(),
  })
  bridge.serviceRegistration = () => null
  return { bridge, home }
}

test('the bridge advertises plain chat and an explicit model refresh', () => {
  const capabilities = capabilitiesFor(FLAVORS.opencode)
  assert.equal(capabilities.plainChat, true)
  assert.equal(capabilities.modelRefresh, true)
  assert.equal(capabilities.deferAppTools, true, 'tools mode still has the deferred app tools')
})

test('plain chat never registers the app tools server, even when the app offers its socket', () => {
  const plain = bridgeWith({ ...appToolsEnv, CODE_DESKTOP_CHAT_MODE: 'plain' }).bridge
  assert.equal(plain.plainChat, true)
  assert.equal(plain.appTools, null)
  const overlay = plain.config.overlay()
  assert.equal(overlay.mcp, undefined, 'the code_desktop MCP server is absent from the config layer')
  assert.deepEqual(overlay.agent, plainAgentConfig(), 'the generated agent denies every tool at config level')
  assert.equal(overlay.default_agent, PLAIN_AGENT)
  assert.deepEqual(overlay.agent[PLAIN_AGENT].permission, { '*': 'deny' })
  assert.deepEqual(overlay.agent[PLAIN_AGENT].tools, { '*': false })
})

test('tools mode keeps the app tools server and its connector entry', () => {
  const tools = bridgeWith({ ...appToolsEnv, CODE_DESKTOP_CHAT_MODE: 'tools' }).bridge
  assert.equal(tools.plainChat, false)
  assert.equal(tools.appTools?.name, 'code_desktop')
  const overlay = tools.config.overlay()
  assert.equal(overlay.mcp?.code_desktop?.type, 'local')
  assert.equal(overlay.default_agent, undefined)
  assert.equal(overlay.agent, undefined)
})

test('plain chat refuses every permission ask without opening a card, whatever the session mode', async () => {
  const { bridge } = bridgeWith({ CODE_DESKTOP_CHAT_MODE: 'plain' })
  const thread = new LiveThread(bridge, { info: { id: 'ses_plain', directory: 'C:/w', time: { created: 1 }, title: 'Chat' } })
  thread.applyParams = async () => {}
  thread.applyRules = async () => {}
  const replies = []
  bridge.permissionReply = async (...args) => { replies.push(args) }
  let cards = 0
  thread.clientRequest = async () => { cards += 1; return { decision: 'accept' } }
  await thread.onPermission({ id: 'per_1', sessionID: 'ses_plain', permission: 'bash', patterns: ['rm -rf /'], tool: { callID: 'call_1' } })
  assert.equal(cards, 0, 'no approval card is ever sent to the app')
  assert.deepEqual(replies.at(-1).slice(1, 3), ['per_1', 'reject'])
  assert.match(replies.at(-1)[3], /Plain chat has no tools/)
  assert.deepEqual(thread.rules(), [{ permission: '*', pattern: '*', action: 'deny' }])
})

test('plain chat answers a question as unattended instead of waiting for a person', async () => {
  const { bridge } = bridgeWith({ CODE_DESKTOP_CHAT_MODE: 'plain' })
  const thread = new LiveThread(bridge, { info: { id: 'ses_plain', directory: 'C:/w', time: { created: 1 }, title: 'Chat' } })
  thread.applyParams = async () => {}
  thread.applyRules = async () => {}
  bridge.threads.set('ses_plain', thread)
  const posts = []
  bridge.api = async (method, route, options) => { posts.push({ method, route, body: options?.body }); return {} }
  let cards = 0
  thread.clientRequest = async () => { cards += 1; return null }
  await thread.onQuestion({ id: 'que_1', sessionID: 'ses_plain', questions: [{ header: 'Which?', question: 'Which one?' }] })
  assert.equal(cards, 0)
  assert.equal(posts.length, 1)
  assert.match(posts[0].route, /\/question\/que_1\/reply$/)
  assert.match(posts[0].body.answers[0][0], /No one can answer/)
})

test('model list says what each provider needs: configured, free, an API key, or an ended free tier', async () => {
  const providers = {
    providers: [
      { id: 'configured', models: { m: { id: 'm', name: 'Configured' } } },
      { id: 'freetier', models: { f: { id: 'f', name: 'Free' } } },
      { id: 'missing', models: { k: { id: 'k', name: 'Needs key' } } },
      { id: 'ended', models: { e: { id: 'e', name: 'Ended' } } },
    ],
    default: {},
  }
  const ranks = { configured: 0, freetier: 1, missing: 2, ended: 3 }
  const catalog = new ModelCatalog(async () => providers, { rank: (provider) => ranks[provider.id] })
  const models = await catalog.codexModels()
  const byId = Object.fromEntries(models.map((model) => [model.id, model]))
  assert.equal(byId['configured/m'].credential, 'configured')
  assert.equal(byId['configured/m'].badge, undefined)
  assert.equal(byId['freetier/f'].credential, 'free')
  assert.match(byId['freetier/f'].credentialHint, /no API key/)
  assert.equal(byId['missing/k'].credential, 'requiresKey')
  assert.deepEqual(byId['missing/k'].badge, { message: 'API key needed', variant: 'warning' })
  assert.match(byId['missing/k'].credentialHint, /Settings › Account/)
  assert.equal(byId['ended/e'].credential, 'unavailable')
  assert.deepEqual(byId['ended/e'].badge, { message: 'Unavailable', variant: 'warning' })
})

test('codeDesktop/models/refresh drops the catalog cache and answers the fresh list', async () => {
  const { bridge } = bridgeWith({ CODE_DESKTOP_CHAT_MODE: 'plain' })
  let invalidated = 0
  bridge.catalog.invalidate = () => { invalidated += 1 }
  bridge.mergedConfig = async () => ({ model: 'p/m' })
  bridge.compactionOf = () => null
  bridge.catalog.codexModels = async () => [{ id: 'p/m', displayName: 'M' }]
  const result = await bridge.handle('codeDesktop/models/refresh', {})
  assert.equal(invalidated, 1)
  assert.deepEqual(result, { data: [{ id: 'p/m', displayName: 'M' }], nextCursor: null })
})
