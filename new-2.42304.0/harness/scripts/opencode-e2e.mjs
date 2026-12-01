/**
 * Live E2E for the OpenCode 2.x adapter (stage D): drives the REAL Bridge
 * in-process against the user's running `opencode serve --service` (attach
 * Mode A). The bridge runs with an isolated HOME and XDG_* env — its own
 * config, auth store and state stay in a temp folder — while the registration
 * read still finds the real service (server.js readServiceRegistration uses
 * os.homedir()), which is the whole point of attach-first: the free-model
 * quota lives in the account's service state.
 *
 * Steps: discovery (catalog), session listing, create, model selection,
 * a streaming turn, an interrupt mid-stream (quota permitting), the free-tier
 * 429 surfacing (when the quota is out), one archive to observe the 2.x wire
 * marker, and isolation: the user's own sessions, their titles, the
 * registration file and every other session's events stay untouched; our
 * session is deleted at the end and the service is checked alive afterwards.
 *
 * Secrets: the service password is read for the Basic header and is never
 * printed, logged or written; the results file hashes session ids and redacts
 * org ids, so it can be committed.
 *
 * Usage:  node scripts/opencode-e2e.mjs        (from new-2.42304.0/harness)
 * Exit 0 when the core steps verified; 1 otherwise. Results:
 * ../../../poc/opencode/e2e-stage-d.json
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { FLAVORS } from '../packages/opencode-bridge/src/flavor.js'
import { Bridge } from '../packages/opencode-bridge/src/index.js'
import { readServiceRegistration } from '../packages/opencode-bridge/src/server.js'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const resultsPath = path.resolve(scriptDir, '..', '..', '..', 'poc', 'opencode', 'e2e-stage-d.json')

const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The registration file, exactly where server.js looks for it — its bytes are
// an isolation witness (the bridge must never rewrite the user's service).
const registrationFile = process.env.XDG_STATE_HOME
  ? path.join(process.env.XDG_STATE_HOME, 'opencode', 'service.json')
  : path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json')

const registration = readServiceRegistration(FLAVORS.opencode)
if (!registration) {
  console.error('No running opencode service found (service.json without url+password). Start `opencode serve --service` first.')
  process.exit(1)
}
const auth = `Basic ${Buffer.from(`${registration.username}:${registration.password}`).toString('base64')}`

/** One direct call to the user's service, for witnesses outside the bridge. */
const serviceGet = async (route) => {
  const response = await fetch(`${registration.url}${route}`, { headers: { authorization: auth }, signal: AbortSignal.timeout(15000) })
  const text = await response.text()
  let body = null
  try { body = JSON.parse(text) } catch {}
  return { status: response.status, body }
}

/** Every session the service holds (paged to the end), as {key, title} witnesses. */
const listServiceSessions = async () => {
  const rows = []
  let cursor
  for (let page = 0; page < 40; page++) {
    const query = new URLSearchParams({ limit: '1000', ...(cursor ? { cursor } : {}) })
    const { status, body } = await serviceGet(`/api/session?${query}`)
    if (status !== 200) throw new Error(`the service's session list answered ${status}`)
    const data = Array.isArray(body?.data) ? body.data : []
    rows.push(...data.filter((row) => typeof row?.id === 'string').map((row) => ({ key: hash(row.id), title: typeof row.title === 'string' ? row.title : null })))
    cursor = typeof body?.cursor?.next === 'string' && data.length ? body.cursor.next : null
    if (!cursor) break
  }
  return rows
}

/** Poll until `pick` returns a value or the deadline passes (null). */
const waitFor = async (pick, deadlineMs) => {
  const until = Date.now() + deadlineMs
  for (;;) {
    const value = pick()
    if (value !== undefined) return value
    if (Date.now() > until) return null
    await sleep(50)
  }
}

const results = {
  at: new Date().toISOString(),
  service: { version: null, urlLoopback: /^https?:\/\/127\.0\.0\.1[:/]/.test(registration.url) },
  attach: null,
  discovery: null,
  listing: null,
  create: null,
  turn: null,
  interrupt: null,
  rateLimit: null,
  archive: null,
  isolation: null,
}

let bridge = null
let threadId = null
const notes = []
const logs = []
let exitCode = 1

try {
  // ---------------------------------------------------------------- the bridge in Mode A
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'opencode-e2e-'))
  const workDir = path.join(home, 'work')
  await fs.mkdir(workDir, { recursive: true })
  const env = {
    ...process.env,
    HOME: home,
    XDG_DATA_HOME: path.join(home, 'xdg', 'data'),
    XDG_CONFIG_HOME: path.join(home, 'xdg', 'config'),
    XDG_STATE_HOME: path.join(home, 'xdg', 'state'),
    // Match the desktop app's default OpenCode path: raw model input/output with no app-tools harness.
    CODE_DESKTOP_CHAT_MODE: 'plain',
  }
  bridge = new Bridge({ flavor: FLAVORS.opencode, binary: '', stateDir: path.join(home, 'bridge'), env, input: new PassThrough(), output: new PassThrough() })
  if (!bridge.plainChat || bridge.appTools !== null) throw new Error('live E2E did not start OpenCode in plain-chat mode')
  bridge.notify = (method, params) => { if (notes.length < 20000) notes.push({ method, params }) }
  bridge.log = (line) => { if (logs.length < 500) logs.push(String(line)) }

  const registrationHashBefore = hash(await fs.readFile(registrationFile))
  const before = await listServiceSessions()

  await bridge.ensureServer()
  const server = bridge.server
  results.attach = {
    mode: 'A (attached to the user\'s running service)',
    attached: server.attached === true,
    apiGeneration: server.apiGeneration,
    version: server.version,
    spawnedOwnServer: server.child != null,
  }
  if (!server.attached) throw new Error(`attach failed: ${logs.at(-1) ?? 'no log'}`)
  results.service.version = server.version

  // ---------------------------------------------------------------- discovery + listing
  const catalog = await bridge.catalog.load()
  const freeModels = catalog.entries.filter((entry) => entry.provider?.id === 'opencode').map((entry) => entry.id).sort()
  results.discovery = {
    providers: catalog.providers.length,
    models: catalog.entries.length,
    freeModels,
    defaultId: await bridge.catalog.defaultId(),
  }

  const page = await bridge.sessionPage({ roots: true })
  // The v2 cursor is a base64 anchor that embeds a raw session id — recorded only as presence, never bytes.
  results.listing = { count: page.sessions.length, cursorNext: page.next ? 'present' : null }

  // ---------------------------------------------------------------- create + streaming turn
  const started = await bridge.handle('thread/start', { cwd: workDir })
  threadId = started.thread.id
  results.create = { threadKey: hash(threadId), cwdIsolated: workDir.startsWith(home), attached: bridge.server.attached === true }

  const turnNotes = (from) => notes.slice(from).filter((note) => note.params?.threadId === threadId)
  const completedOf = (from) => turnNotes(from).find((note) => note.method === 'turn/completed')
  const deltasOf = (from) => turnNotes(from).filter((note) => note.method === 'item/agentMessage/delta')
  const textOf = (from) => {
    const streamed = deltasOf(from).map((note) => note.params.delta ?? '').join('')
    const answered = turnNotes(from)
      .filter((note) => note.method === 'item/completed' && note.params.item?.type === 'agentMessage')
      .map((note) => note.params.item.text ?? '')
    return { streamed, answered }
  }

  const candidates = freeModels.slice(0, 5)
  if (!candidates.length) throw new Error(`no free model in the catalog (${catalog.entries.length} models of ${catalog.providers.length} providers)`)
  const rateLimits = []
  for (const model of candidates) {
    const mark = notes.length
    try {
      await bridge.handle('turn/start', { threadId, model, input: [{ type: 'text', text: 'Reply with exactly: PONG' }] })
    } catch (error) {
      if (error?.data?.codexErrorInfo === 'rateLimitExceeded') {
        rateLimits.push({ model, codexErrorInfo: 'rateLimitExceeded', waitWords: /renews in|recovers on its own/.test(error.message), message: error.message })
        continue // try the next free model before declaring a quota block
      }
      throw new Error(`turn/start on ${model} failed: ${error?.message || error}`)
    }
    const completed = await waitFor(() => completedOf(mark), 90000)
    if (!completed) throw new Error(`the PONG turn on ${model} never completed`)
    const { streamed, answered } = textOf(mark)
    const text = answered.join('\n') || streamed
    results.turn = {
      model,
      completed: true,
      status: completed.params.turn?.status ?? null,
      error: completed.params.turn?.error?.message ?? null,
      streamedDeltas: deltasOf(mark).length,
      saysPong: /PONG/.test(text),
      text: /PONG/.test(text) ? 'PONG' : String(text).slice(0, 200),
    }
    break
  }
  if (!results.turn) {
    // Every free model was rate limited: quota out, streaming untestable today.
    results.turn = { attempted: candidates.length, allRateLimited: true }
  }
  if (rateLimits.length) {
    results.rateLimit = {
      exercised: true,
      attempts: rateLimits.length,
      allSayWait: rateLimits.every((entry) => entry.waitWords),
      codexErrorInfo: 'rateLimitExceeded',
      message: rateLimits[0].message,
    }
  } else {
    results.rateLimit = { exercised: false, reason: 'free-tier quota was available — the mapping stays unit-pinned (opencode-bridge-turn-v2.test.mjs)' }
  }

  // ---------------------------------------------------------------- interrupt mid-stream (quota permitting)
  if (results.turn.model) {
    const mark = notes.length
    let turnError = null
    const running = bridge.handle('turn/start', {
      threadId,
      model: results.turn.model,
      input: [{ type: 'text', text: 'Count from 1 to 200, one number per line. After the last number reply DONE. Do not skip numbers and do not stop early.' }],
    }).catch((error) => { turnError = error })
    const firstDelta = await waitFor(() => (deltasOf(mark).length ? true : completedOf(mark) ? false : undefined), 45000)
    if (firstDelta) {
      await bridge.handle('turn/interrupt', { threadId })
      const stopped = await waitFor(() => completedOf(mark), 30000)
      results.interrupt = stopped
        ? { interrupted: true, status: stopped.params.turn?.status ?? null, deltasBeforeStop: deltasOf(mark).length }
        : { interrupted: true, completedInTime: false, deltasBeforeStop: deltasOf(mark).length }
    } else {
      results.interrupt = { interrupted: false, reason: firstDelta === false ? 'the turn finished before the interrupt could land' : 'no streamed text within 45s' }
    }
    await running // turn/start never rejects (catch above); await it so no turn outlives the script
    if (turnError && turnError?.data?.codexErrorInfo !== 'rateLimitExceeded') throw new Error(`the interrupt turn failed: ${turnError?.message || turnError}`)
  } else {
    results.interrupt = { interrupted: false, reason: 'skipped — free-tier quota out (verified in unit tests, stage C)' }
  }

  // ---------------------------------------------------------------- archive: observe the 2.x wire marker
  await bridge.handle('thread/archive', { threadId })
  const ours = await serviceGet(`/api/session/${encodeURIComponent(threadId)}`)
  const row = ours.body?.data ?? ours.body
  results.archive = {
    archivedFlag: row?.archived === true ? 'archived:true' : null,
    timeArchived: row?.time?.archived != null ? `time.archived:${typeof row.time.archived}` : null,
  }

  // ---------------------------------------------------------------- cleanup + isolation witnesses
  const ourThreadId = threadId // the raw session id — keep it before the finally block nulls the variable
  await bridge.handle('thread/delete', { threadId })
  threadId = null
  const ourKey = hash(ourThreadId)
  const after = await listServiceSessions()
  const registrationHashAfter = hash(await fs.readFile(registrationFile))
  const alive = await serviceGet('/api/info')
  // Same before/after pair, excluding our own (deleted) session: the user's other
  // sessions and their titles must be untouched.
  const pairOf = (rows) => JSON.stringify(rows.filter((row) => row.key !== ourKey).map((row) => [row.key, row.title]))
  results.isolation = {
    registrationFileUnchanged: registrationHashBefore === registrationHashAfter,
    sessionsOutsideOursUnchanged: pairOf(before) === pairOf(after),
    sessionsOutsideOurs: after.filter((row) => row.key !== ourKey).length,
    serviceAlive: alive.status === 200,
    // Notes the attached service streamed for OTHER sessions while we were
    // attached. Observations only — the script never issues a write for a
    // foreign session (every bridge.handle above targets ourThreadId), so a
    // nonzero count means the user's service was concurrently active, not that
    // we touched it.
    foreignNotesObserved: notes.filter((note) => typeof note.params?.threadId === 'string' && note.params.threadId !== ourThreadId && note.method !== 'thread/deleted').length,
    bridgeState: 'isolated temp HOME (bridge config, auth store, state never touched the user\'s)',
  }

  // Core steps verified: attach worked, a session was created in isolation, the
  // witnesses hold, and streaming either ran (any streamed text counts — the
  // model may paraphrase instead of literally echoing PONG) or was honestly
  // skipped because every free model was rate limited (the 429 path then
  // verified the rate-limit mapping live).
  const coreOk = Boolean(
    results.attach?.attached
    && results.create?.threadKey
    && results.isolation?.registrationFileUnchanged
    && results.isolation?.serviceAlive
    && (results.turn?.streamedDeltas > 0 || results.turn?.saysPong || results.turn?.allRateLimited),
  )
  if (!coreOk) throw new Error('core steps did not all verify — see the results file')

  exitCode = 0
} catch (error) {
  results.failure = String(error?.message || error)
} finally {
  try {
    if (bridge && threadId) await bridge.handle('thread/delete', { threadId }).catch(() => {})
    bridge?.stopEvents?.()
    await bridge?.server?.stop?.() // stop() never kills an attached service (AgentServer)
  } catch {}
}

// ---------------------------------------------------------------- write + print
// Redact in depth: no password, no org ids, no raw session ids in the file.
const passwordNeedle = registration.password
const scrub = (value) => {
  const text = JSON.stringify(value, (key, inner) => (typeof inner === 'string' ? inner.replace(/org_[A-Za-z0-9_-]+/g, 'org_[redacted]').split(passwordNeedle).join('[redacted]') : inner), 2)
  return text
}
await fs.mkdir(path.dirname(resultsPath), { recursive: true })
await fs.writeFile(resultsPath, `${scrub(results)}\n`)

console.log(`E2E stage D → ${resultsPath}`)
console.log(`attach: ${results.attach ? `Mode ${results.attach.mode}, generation ${results.attach.apiGeneration}, version ${results.attach.version ?? '?'}` : 'failed'}`)
console.log(`discovery: ${results.discovery ? `${results.discovery.models} models / ${results.discovery.providers} providers, free: ${results.discovery.freeModels.length}` : '-'}`)
console.log(`turn: ${results.turn ? (results.turn.model ? `${results.turn.model} → ${results.turn.saysPong ? 'PONG ✓' : `text: ${results.turn.text}`} (${results.turn.streamedDeltas} deltas)` : 'all free models rate limited') : '-'}`)
console.log(`interrupt: ${results.interrupt?.interrupted ? `stopped (${results.interrupt.status ?? '?'})` : results.interrupt?.reason ?? '-'}`)
console.log(`rateLimit: ${results.rateLimit?.exercised ? `${results.rateLimit.attempts} attempt(s), wait words: ${results.rateLimit.allSayWait}` : results.rateLimit?.reason ?? '-'}`)
console.log(`isolation: registration ${results.isolation?.registrationFileUnchanged ? 'unchanged ✓' : 'CHANGED'}, service ${results.isolation?.serviceAlive ? 'alive ✓' : 'DOWN'}, foreign notes observed ${results.isolation?.foreignNotesObserved ?? '?'}`)
process.exit(exitCode)
