// AgentServer generation detection + 2.x event normalization, against fake
// OpenCode servers on loopback. Shapes are the measured 2.2.6 ones
// (poc/opencode/probe-v2-catalog.json): /api/info answers JSON while
// /global/health serves an HTML shell with HTTP 200, so only a JSON probe can
// tell generations apart. 1.x: /api/info does not answer with JSON.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

const serverModule = new URL('../packages/opencode-bridge/src/server.js', import.meta.url).href

/** A loopback http server; resolves after `hits` has collected every request path. */
const listen = async (handler) => {
  const hits = []
  const server = http.createServer((req, res) => { hits.push(req.url); handler(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, hits, url: `http://127.0.0.1:${server.address().port}` }
}

const makeAgent = async () => {
  const { AgentServer } = await import(serverModule)
  return new AgentServer({ flavor: { id: 'x', name: 'X', envPrefix: 'X' }, binary: 'x' })
}

test('an OpenCode 2.x server is identified by its JSON /api/info despite the HTML /global/health', async () => {
  const { server, hits, url } = await listen((req, res) => {
    if (req.url === '/api/info') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ version: '2.2.6', pid: 4242 }))
    } else {
      // 2.2.6 serves an HTML shell with HTTP 200 on the legacy routes.
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<!doctype html><html><body>shell</body></html>')
    }
  })
  try {
    const agent = await makeAgent()
    const probe = await agent.probe(url)
    assert.deepEqual(probe, { api: 'v2', version: '2.2.6' })
    assert.deepEqual(hits, ['/api/info'], 'the JSON hit decides; no legacy probe follows')
  } finally { server.close() }
})

test('the health probe carries the basic-auth header like every server request', async () => {
  let authorization = null
  const { server, url } = await listen((req, res) => {
    authorization = req.headers.authorization
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ version: '2.2.6' }))
  })
  try {
    const agent = await makeAgent()
    await agent.probe(url)
    assert.ok(typeof authorization === 'string' && authorization.startsWith('Basic '), 'probe authenticates')
  } finally { server.close() }
})

test('an OpenCode private server authenticates as the fixed `opencode` user', async () => {
  // Measured on 2.2.6: OPENCODE_SERVER_PASSWORD turns basic auth on, but the username is not
  // configurable (no OPENCODE_SERVER_USERNAME in the binary) and any other name gets 401.
  // The old `code-desktop` name made the health probe retry until its 60 s deadline.
  const { FLAVORS } = await import(new URL('../packages/opencode-bridge/src/flavor.js', import.meta.url).href)
  const { AgentServer } = await import(serverModule)
  const agent = new AgentServer({ flavor: FLAVORS.opencode, binary: 'opencode' })
  assert.equal(agent.username, 'opencode')
  let authorization = null
  const { server, url } = await listen((req, res) => {
    authorization = req.headers.authorization
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ version: '2.2.6' }))
  })
  try {
    await agent.probe(url)
    assert.equal(authorization, 'Basic ' + Buffer.from(`opencode:${agent.password}`).toString('base64'))
  } finally { server.close() }
})

test('an OpenCode 1.x server answers /global/health with JSON and is generation v1', async () => {
  const { server, url } = await listen((req, res) => {
    if (req.url === '/api/info') {
      res.writeHead(404, { 'content-type': 'text/html' })
      res.end('<!doctype html><html><body>not found</body></html>')
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ version: '0.6.9' }))
    }
  })
  try {
    const agent = await makeAgent()
    const probe = await agent.probe(url)
    assert.deepEqual(probe, { api: 'v1', version: '0.6.9' })
  } finally { server.close() }
})

test('a 1.x health body without a version still identifies the generation', async () => {
  const { server, url } = await listen((req, res) => {
    if (req.url === '/api/info') { res.writeHead(404); res.end('nope') }
    else { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}') }
  })
  try {
    const agent = await makeAgent()
    assert.deepEqual(await agent.probe(url), { api: 'v1', version: null })
  } finally { server.close() }
})

test('a server with nothing but HTML answers no generation: the start keeps polling instead of misreading it', async () => {
  // The old rule started on any 200 — on 2.2.6 that "passed" on the HTML shell and
  // silently broke version detection and every route afterwards. A JSON probe is
  // now required, so an unidentified server keeps polling until the deadline.
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<!doctype html><html><body>shell</body></html>')
  })
  try {
    const agent = await makeAgent()
    assert.equal(await agent.probe(url), null)
    assert.equal(agent.apiGeneration, null)
  } finally { server.close() }
})

test('a not-yet-up server probes to null (connection refused), like a slow start', async () => {
  const agent = await makeAgent()
  // Nothing listens on a port taken from the OS here (closed right after), so the
  // fetch fails and the probe reports "not identified" rather than throwing.
  const { server, url } = await listen(() => {})
  const port = Number(new URL(url).port)
  server.close()
  assert.equal(await agent.probe(`http://127.0.0.1:${port}`), null)
})

test('normalizeEvent projects 2.x wire events onto the bridge {type, properties} contract', async () => {
  const { normalizeEvent } = await import(serverModule)
  const wire = {
    id: 'evt_1',
    created: 1794552828942,
    type: 'session.text.delta',
    location: { directory: 'C:/proj' },
    data: { sessionID: 'ses_x', assistantMessageID: 'msg_1', ordinal: 0, delta: 'OK' },
  }
  const normalized = normalizeEvent(wire)
  assert.equal(normalized.type, 'session.text.delta')
  assert.equal(normalized.directory, 'C:/proj')
  assert.deepEqual(normalized.payload, { type: 'session.text.delta', properties: wire.data })
})

test('normalizeEvent keeps 1.x events untouched and tolerates data-less 2.x events', async () => {
  const { normalizeEvent } = await import(serverModule)
  const v1 = { type: 'message.part.delta', properties: { messageID: 'm', partID: 'p', field: 'text', delta: 'a' } }
  assert.equal(normalizeEvent(v1), v1, 'the v1 event passes through as-is')
  const dataless = normalizeEvent({ type: 'server.heartbeat', created: 1 })
  assert.deepEqual(dataless.payload, { type: 'server.heartbeat', properties: {} })
  assert.equal(normalizeEvent(null), null)
  assert.equal(normalizeEvent('noise'), 'noise')
})
