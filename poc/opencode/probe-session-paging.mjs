/**
 * Read-only probe 2: pagination mechanics of GET /api/session on 2.2.6 —
 * page with the returned cursor.next, verify page 2 differs, find the last
 * page (cursor.next null), and whether roots/archived params are accepted.
 * Prints only opaque cursor sizes and row counts (never titles/ids).
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const reg = JSON.parse(readFileSync(path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json'), 'utf8'))
const auth = 'Basic ' + Buffer.from(`opencode:${reg.password}`).toString('base64')
const get = async (route) => {
  const response = await fetch(`${reg.url}${route}`, { headers: { authorization: auth, accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
  const text = await response.text()
  let body; try { body = JSON.parse(text) } catch { return { route, status: response.status, html: true } }
  return { route, status: response.status, body }
}
const describe = (body) => {
  const rows = Array.isArray(body?.data) ? body.data : []
  return {
    count: rows.length,
    withParent: rows.filter((r) => r.parentID !== undefined).length,
    locations: [...new Set(rows.map((r) => r.location?.directory ?? null))].length,
    cursorNextKind: body?.cursor?.next == null ? 'null' : `${typeof body.cursor.next}:${String(body.cursor.next).length}chars`,
    cursorPreviousKind: body?.cursor?.previous == null ? 'null' : `${typeof body.cursor.previous}:${String(body.cursor.previous).length}chars`,
  }
}
const ids = (body) => (Array.isArray(body?.data) ? body.data.map((r) => r.id) : [])

const one = await get('/api/session?limit=3')
console.log('page1', JSON.stringify(describe(one.body)))
const next = one.body?.cursor?.next
if (typeof next === 'string') {
  const two = await get(`/api/session?limit=3&cursor=${encodeURIComponent(next)}`)
  console.log('page2', JSON.stringify(describe(two.body)))
  const overlap = ids(one.body).filter((id) => ids(two.body).includes(id))
  console.log('page1∩page2 ids:', overlap.length)
  const three = two.body?.cursor?.next != null ? await get(`/api/session?limit=3&cursor=${encodeURIComponent(two.body.cursor.next)}`) : null
  if (three) console.log('page3', JSON.stringify(describe(three.body)))
}
for (const route of ['/api/session?limit=2&roots=true', '/api/session?limit=2&archived=true', '/api/session?limit=2&order=asc']) {
  const answer = await get(route)
  console.log(route.replace(reg.url, ''), answer.html ? 'HTML' : JSON.stringify(describe(answer.body)), answer.status)
}
