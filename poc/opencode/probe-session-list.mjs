/**
 * Read-only probe: the OpenCode 2.x session LISTING route shape, measured on
 * the USER's own running service (registration file → url + password; the
 * password is never printed). Stage D needs the listing route to answer
 * thread/list on 2.x: is it GET /api/session, paged like /message (a cursor
 * beside the rows) or header-cursored like 1.x /experimental/session?
 * Creates nothing, changes nothing.
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const candidates = [
  path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json'),
  path.join(os.homedir(), '.config', 'opencode', 'service.json'),
]
let reg = null, regPath = null
for (const candidate of candidates) {
  try { reg = JSON.parse(readFileSync(candidate, 'utf8')); regPath = candidate; break } catch {}
}
if (!reg) { console.log(JSON.stringify({ error: 'no service.json registration found' })); process.exit(0) }

const username = typeof reg.username === 'string' && reg.username ? reg.username : 'opencode'
const auth = reg.password === undefined ? undefined : 'Basic ' + Buffer.from(`${username}:${reg.password}`).toString('base64')
const get = async (route, timeoutMs = 8000) => {
  try {
    const response = await fetch(`${reg.url}${route}`, { headers: { ...(auth ? { authorization: auth } : {}), accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { body = text.slice(0, 120) }
    return {
      route,
      status: response.status,
      contentType: response.headers.get('content-type'),
      xNextCursor: response.headers.get('x-next-cursor'),
      bodyKind: Array.isArray(body) ? `array[${body.length}]` : body && typeof body === 'object' ? `object{${Object.keys(body).slice(0, 8).join(',')}}` : typeof body,
      sample: sanitize(body),
    }
  } catch (error) {
    return { route, error: error.name === 'TimeoutError' ? 'timeout' : String(error.message).slice(0, 120) }
  }
}

// Only structural facts about OTHER sessions; never their titles or ids.
const sanitize = (body) => {
  const rows = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.items) ? body.items : null
  if (!rows) return typeof body === 'object' && body ? Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'data' && k !== 'items')) : body
  const first = rows[0] ?? null
  return {
    count: rows.length,
    rowKeys: first ? Object.keys(first).slice(0, 14) : null,
    firstRowShape: first ? {
      idKind: typeof first.id,
      titleKind: first.title === undefined ? 'absent' : typeof first.title,
      directoryKind: first.directory === undefined ? 'absent' : typeof first.directory,
      timeKeys: first.time ? Object.keys(first.time) : null,
      parentIDKind: first.parentID === undefined ? 'absent' : typeof first.parentID,
    } : null,
    cursorKind: body && !Array.isArray(body) ? (body.cursor === undefined ? 'absent' : Object.keys(body.cursor ?? {}).join('|') || typeof body.cursor) : null,
  }
}

const info = await get('/api/info')
console.log(`service ${reg.url} (registration: ${path.basename(path.dirname(path.dirname(regPath)))})`)
console.log(JSON.stringify(info, null, 2))
for (const route of [
  '/api/session',
  '/api/session?limit=2',
  '/api/session?limit=2&cursor=x',
  '/api/session?order=desc',
  '/api/session?directory=C%3A%2F',
  '/session',
  '/experimental/session?limit=2',
]) console.log(JSON.stringify(await get(route), null, 2))
