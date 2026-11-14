// OpenCode 2.x model discovery: providersFromV2 reshapes the measured 2.2.6
// /api/model wire shape (poc/opencode/probe-v2-catalog.json,
// probe-v2-models.json) into the 1.x /config/providers shape ModelCatalog
// already reads, and Bridge.fetchProviders picks the routes by the server's
// detected generation. Nothing about providers or models is hardcoded: the
// tests' wire payloads are the measured ones, with a second provider thrown in
// to prove the grouping is built from the entries, not assumed.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { FLAVORS } from '../packages/opencode-bridge/src/flavor.js'
import { ModelCatalog, providersFromV2, variantOf } from '../packages/opencode-bridge/src/models.js'
import { Bridge } from '../packages/opencode-bridge/src/index.js'

const made = []
const tmp = () => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ocb-models-v2-'))); made.push(dir); return dir }
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const makeBridge = () => {
  const home = tmp()
  const bridge = new Bridge({ flavor: FLAVORS.opencode, binary: '', stateDir: path.join(home, 'state'), env: { HOME: home, XDG_DATA_HOME: path.join(home, 'data') }, input: new PassThrough(), output: new PassThrough() })
  bridge.serviceRegistration = () => null // stage D attach-first: a test bridge must never adopt the user's real service
  return { bridge, home }
}

// The measured 2.2.6 wire entries (settings/headers present on the wire are
// account-adjacent and must not survive the reshape; gemini-4-hydrogen is the
// server's default per /api/model/default).
const wireModels = {
  location: { directory: 'C:/Users/SHUBHAM' },
  data: [
    {
      id: 'gemini-4-hydrogen', modelID: 'gemini-4-hydrogen', providerID: 'opencode', type: 'chat', family: 'gemini',
      name: 'Gemini 4 Hydrogen', status: 'active', package: 'x', settings: { baseURL: 'https://example.invalid' },
      headers: { 'x-opencode-org-id': 'org_account' },
      capabilities: { tools: true, input: ['text', 'image', 'video', 'audio', 'pdf'], output: ['text'], temperature: true },
      variants: [{ id: 'low', settings: { thinkingConfig: {} } }, { id: 'medium', settings: {} }, { id: 'high', settings: {} }, { id: 'xhigh', settings: {} }],
      time: { released: 1 },
      cost: { input: null, output: null },
      limit: { context: 1048576, output: 65536, input: null },
    },
    {
      id: 'iceman-free', modelID: 'iceman-free', providerID: 'opencode', type: 'chat',
      name: 'Iceman Free', status: 'active',
      capabilities: { tools: true, input: ['text'], output: ['text'], temperature: true },
      variants: [],
      cost: { input: null, output: null },
      limit: { context: 262144, output: 131072, input: null },
    },
    {
      id: 'claude-x', modelID: 'claude-x', providerID: 'anthropic', name: 'Claude X', status: 'active',
      capabilities: { input: ['text', 'image', 'pdf'] },
      variants: [{ id: 'high', settings: {} }],
      cost: { input: 3, output: 15 },
      limit: { context: 200000, output: 64000, input: null },
    },
    'noise',
  ],
}
const wireDefault = { location: { directory: 'C:/Users/SHUBHAM' }, data: { id: 'gemini-4-hydrogen', modelID: 'gemini-4-hydrogen', providerID: 'opencode' } }
const wireProviders = { location: { directory: 'C:/Users/SHUBHAM' }, data: [{ id: 'opencode', name: 'Personal / OpenCode', integrationID: 'opencode', activation: 'enabled' }, { id: 'anthropic', name: 'Anthropic' }] }

test('providersFromV2 reshapes the measured 2.x wire into the 1.x providers shape', () => {
  const shaped = providersFromV2(wireModels, { default: wireDefault, providerNames: wireProviders })
  assert.deepEqual(shaped.providers.map((provider) => provider.id), ['opencode', 'anthropic'], 'providers are grouped from the entries, in first-seen order')
  assert.equal(shaped.providers[0].name, 'Personal / OpenCode', 'display names come from /api/provider when it answers')
  assert.equal(shaped.providers[1].name, 'Anthropic')
  const hydrogen = shaped.providers[0].models['gemini-4-hydrogen']
  assert.deepEqual(hydrogen.variants, { low: { thinkingConfig: {} }, medium: {}, high: {}, xhigh: {} }, 'the [{id, settings}] wire variants become the 1.x {id: settings} map')
  assert.deepEqual(hydrogen.capabilities.input, { text: true, image: true, video: true, audio: true, pdf: true }, 'the input kinds array becomes the 1.x {kind: true} map')
  assert.deepEqual(hydrogen.limit, { context: 1048576, output: 65536, input: null })
  assert.deepEqual(hydrogen.cost, { input: null, output: null })
  assert.equal(hydrogen.status, 'active')
  assert.ok(!('headers' in hydrogen) && !('settings' in hydrogen), 'account-adjacent wire fields are never carried over')
  assert.deepEqual(shaped.default, { opencode: 'gemini-4-hydrogen' })
})

test('providersFromV2 tolerates the shapes around the wire: bare arrays, string variants, missing fields, junk entries', () => {
  const shaped = providersFromV2([
    'noise',
    { providerID: 'p3' },
    { modelID: 'm1', providerID: 'p1', name: 'M One' },
    { id: 'm2', providerID: 'p2', variants: ['low', 'high'], name: 'M Two' },
  ])
  assert.deepEqual(shaped.providers.map((provider) => [provider.id, Object.keys(provider.models)]), [
    ['p1', ['m1']],
    ['p2', ['m2']],
  ], 'entries without a model id are dropped, the rest survive without limit/cost/capabilities')
  assert.deepEqual(shaped.providers[1].models.m2.variants, { low: {}, high: {} }, 'string variants (the flattened table view) work too')
  const bare = providersFromV2([{ modelID: 'm', providerID: 'p' }], { default: { providerID: 'p', modelID: 'm' } })
  assert.deepEqual(bare.providers.map((provider) => provider.id), ['p'], 'a bare array (no {location, data} envelope) works')
  assert.deepEqual(bare.default, { p: 'm' }, 'a default given bare (no envelope) works')
  assert.deepEqual(providersFromV2(null), { providers: [], default: {} })
  assert.deepEqual(providersFromV2({ data: [] }, { default: null }), { providers: [], default: {} }, 'an empty list degrades to an empty catalog, not an error')
})

test('the reshaped 2.x catalog feeds the unchanged ModelCatalog: the renderer contract out of dynamic 2.x data', async () => {
  const catalog = new ModelCatalog(async () => providersFromV2(wireModels, { default: wireDefault, providerNames: wireProviders }))
  const models = await catalog.codexModels()
  const hydrogen = models.find((model) => model.id === 'opencode/gemini-4-hydrogen')
  assert.ok(hydrogen, 'the wire id is <providerID>/<modelID>')
  assert.equal(hydrogen.displayName, 'Gemini 4 Hydrogen')
  assert.equal(hydrogen.description, 'Personal / OpenCode')
  assert.deepEqual(hydrogen.supportedReasoningEfforts.map((effort) => effort.reasoningEffort), ['default', 'low', 'medium', 'high', 'xhigh'])
  assert.equal(hydrogen.defaultReasoningEffort, 'default')
  assert.deepEqual(hydrogen.inputModalities, ['text', 'image', 'pdf'], 'the 1.x contract carries text/image/pdf only')
  assert.equal(hydrogen.contextWindow, 1048576)
  assert.equal(hydrogen.isDefault, true, '/api/model/default marks the default')
  const iceman = models.find((model) => model.id === 'opencode/iceman-free')
  assert.deepEqual(iceman.supportedReasoningEfforts, [])
  assert.equal(iceman.defaultReasoningEffort, null)
  assert.deepEqual(iceman.inputModalities, ['text'])
  assert.equal(iceman.isDefault, false)
  assert.equal(await catalog.defaultId(), 'opencode/gemini-4-hydrogen')
  assert.equal(variantOf('xhigh', await catalog.entry('opencode/gemini-4-hydrogen')), 'xhigh')
  assert.equal(variantOf('max', await catalog.entry('opencode/gemini-4-hydrogen')), undefined)
})

test('Bridge.fetchProviders picks the catalog routes by the server\'s detected generation', async () => {
  const { bridge, home } = makeBridge()
  const routes = []
  const options = []
  bridge.ensureServer = async () => ({ apiGeneration: 'v2' })
  bridge.api = async (method, route, opts) => {
    routes.push(`${method} ${route}`)
    options.push(opts)
    return route === '/api/model' ? wireModels : route === '/api/model/default' ? wireDefault : wireProviders
  }
  const shaped = await bridge.fetchProviders()
  assert.deepEqual(routes, ['GET /api/model', 'GET /api/model/default', 'GET /api/provider'], '2.x asks the model list, its default and the provider names — never /config/providers')
  assert.deepEqual(options, [undefined, undefined, undefined], '2.x carries no directory scoping')
  assert.deepEqual(shaped.default, { opencode: 'gemini-4-hydrogen' })
  // And the whole catalog through the real constructor wiring: the renderer contract
  // out of the stubbed 2.x server, with the flavor's rank context applied.
  const models = await bridge.catalog.codexModels()
  const hydrogen = models.find((model) => model.id === 'opencode/gemini-4-hydrogen')
  assert.ok(hydrogen)
  assert.equal(hydrogen.section, 'main')
  assert.equal(hydrogen.description, 'Personal / OpenCode')

  routes.length = 0
  options.length = 0
  bridge.ensureServer = async () => ({ apiGeneration: null })
  bridge.api = async (method, route, opts) => { routes.push(`${method} ${route}`); options.push(opts); return { providers: [] } }
  await bridge.fetchProviders()
  assert.deepEqual(routes, ['GET /config/providers'], 'an unidentified generation keeps the 1.x route (safe by default)')
  assert.deepEqual(options, [{ directory: home }], '1.x keeps its directory scoping')
})

test('a missing /api/model/default or /api/provider degrades: the catalog still loads, the default falls back by rank', async () => {
  const { bridge } = makeBridge()
  bridge.ensureServer = async () => ({ apiGeneration: 'v2' })
  bridge.api = async (method, route) => {
    if (route === '/api/model') return wireModels
    throw new Error('no such route')
  }
  const shaped = await bridge.fetchProviders()
  assert.deepEqual(shaped.providers.map((provider) => provider.id), ['opencode', 'anthropic'])
  assert.deepEqual(shaped.default, {})
  assert.equal(shaped.providers[0].name, undefined, 'provider names fall back to the id')
  const catalog = new ModelCatalog(async () => shaped)
  const models = await catalog.codexModels()
  assert.equal(models.length, 3)
  // The pre-existing rank semantics decide: a provider the catalog says needs no key
  // (credentialOf's 'none' verdict → rank 0) outranks the flavor's free tier (rank 1)
  // when no default endpoint answered.
  assert.equal(await catalog.defaultId(), 'anthropic/claude-x')
})
