/**
 * Probe: OpenCode 2.2.6 agent-name wire, measured because the stage-D E2E's
 * first live turn failed with `Agent not found: "Build"` — even though the
 * service's own GET /api/agent advertises `Build` (capitalized) as the first
 * visible primary agent, and the bridge faithfully echoed that name.
 *
 * Question: which agent string does a 2.x prompt actually accept — the
 * capitalized name from /api/agent, or the lowercase id — and does
 * POST /api/session/:id/agent validate at all?
 *
 * Method: one scratch session created, prompted twice (Build / build), its
 * /api/event stream listened for the execution result, then deleted. Only the
 * scratch session is touched; the text costs at most two tiny model turns.
 * Prints sanitized facts (hashed ids, no titles, no secrets).
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12)

let reg = null
for (const candidate of [path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json'), path.join(os.homedir(), '.config', 'opencode', 'service.json')]) {
  try { reg = JSON.parse(readFileSync(candidate, 'utf8')); break } catch {}
}
if (!reg) { console.log(JSON.stringify({ error: 'no service.json registration found' })); process.exit(0) }
const username = typeof reg.username === 'string' && reg.username ? reg.username : 'opencode'
const auth = 'Basic ' + Buffer.from(`${username}:${reg.password}`).toString('base64')

const call = async (method, route, body, timeoutMs = 15000) => {
  const response = await fetch(`${reg.url}${route}`, {
    method,
    headers: { authorization: auth, 'content-type': 'application/json', accept: 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let parsed = null
  try { parsed = JSON.parse(text) } catch { parsed = text.slice(0, 200) }
  return { status: response.status, body: parsed }
}

/** The scratch session's events, straight off /api/event (the same SSE the bridge reads). */
let sseStatus = null
const foreignTypes = []
const listen = async (sessionID, done) => {
  const response = await fetch(`${reg.url}/api/event`, { headers: { authorization: auth, accept: 'text/event-stream' } })
  sseStatus = response.status
  if (!response.ok || !response.body) return () => {}
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  ;(async () => {
    for (;;) {
      const { value, done: ended } = await reader.read()
      if (ended) break
      buffer += decoder.decode(value, { stream: true })
      let split
      while ((split = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue
          try {
            const event = JSON.parse(line.slice(5).replace(/^ /, ''))
            // The 2.x envelope carries the payload as `data` (server.js
            // normalizeEvent builds `properties` from it); the session id may
            // sit at the top, in info, or in a part — same fallbacks the
            // bridge's onEvent uses.
            const properties = event.properties ?? event.data ?? {}
            const sid = properties.sessionID ?? properties.info?.sessionID ?? properties.part?.sessionID ?? properties.info?.id
            if (sid !== sessionID) {
              if (foreignTypes.length < 6 && !foreignTypes.includes(event.type)) foreignTypes.push(event.type)
              continue
            }
            done({ type: event.type, properties })
          } catch {}
        }
      }
    }
  })().catch(() => {})
  return () => reader.cancel().catch(() => {})
}

const results = { at: new Date().toISOString(), version: null, sse: { status: null, foreignTypes }, cases: {} }
let scratch = null
let stopListening = null

try {
  const info = await call('GET', '/api/info')
  results.version = info.body?.version ?? null

  const created = await call('POST', '/api/session', {})
  scratch = created.body?.data?.id ?? created.body?.id ?? null
  if (!scratch) throw new Error(`session create answered ${created.status}: ${JSON.stringify(created.body).slice(0, 200)}`)
  results.scratchKey = hash(scratch)

  stopListening = await listen(scratch, (event) => {
    if (!results.events) results.events = []
    if (results.events.length < 60) {
      results.events.push({
        type: event.type,
        ...(event.properties?.error ? { error: String(event.properties.error?.message ?? event.properties.error?.name ?? event.properties.error).slice(0, 200) } : {}),
      })
    }
  })
  results.sse.status = sseStatus

  const modelSet = await call('POST', `/api/session/${encodeURIComponent(scratch)}/model`, { model: { providerID: 'opencode', id: 'beam-free' } })
  results.modelRoute = { status: modelSet.status, bodyKind: modelSet.body && typeof modelSet.body === 'object' ? Object.keys(modelSet.body).slice(0, 6).join(',') : typeof modelSet.body }

  for (const agent of ['Build', 'build']) {
    const agentSet = await call('POST', `/api/session/${encodeURIComponent(scratch)}/agent`, { agent })
    const prompt = await call('POST', `/api/session/${encodeURIComponent(scratch)}/prompt`, { text: 'Reply with exactly: PONG' }, 30000)
    const promptBodyKind = prompt.body && typeof prompt.body === 'object' ? Object.keys(prompt.body).slice(0, 8).join(',') : typeof prompt.body
    // Give the execution ~50s to land (a tiny turn), then report what the stream said.
    await new Promise((resolve) => setTimeout(resolve, 50000))
    const relevant = (results.events ?? []).filter((event) => /execution|error|idle|status/.test(event.type))
    results.cases[agent] = {
      agentRoute: { status: agentSet.status, bodyKind: agentSet.body && typeof agentSet.body === 'object' ? Object.keys(agentSet.body).slice(0, 6).join(',') : typeof agentSet.body },
      promptRoute: { status: prompt.status, bodyKind: promptBodyKind, ...(prompt.status >= 400 ? { errorText: String(typeof prompt.body === 'string' ? prompt.body : JSON.stringify(prompt.body)).slice(0, 200) } : {}) },
      streamAfterPrompt: relevant.slice(-8),
      completed: relevant.some((event) => /execution\.completed|idle/.test(event.type)),
      sawError: relevant.some((event) => event.error != null),
    }
    results.events = []
  }
} catch (error) {
  results.failure = String(error?.message || error).slice(0, 300)
} finally {
  try { await stopListening?.() } catch {}
  if (scratch) await call('DELETE', `/api/session/${encodeURIComponent(scratch)}`).catch(() => {})
  // Redact defensively before printing: never a password, never a raw id.
  const needle = String(reg.password ?? '')
  const text = JSON.stringify(results, (key, value) => (typeof value === 'string' ? value.split(needle).join('[redacted]').replace(/ses_[A-Za-z0-9]+/g, `ses_[${hash('ses')}]`) : value), 2)
  console.log(text)
}
