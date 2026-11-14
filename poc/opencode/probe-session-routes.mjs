/**
 * Read-only probe 3: the remaining 2.x routes Stage D adapts, measured on the
 * USER's own running service: /api/skill, /api/command, /api/config,
 * /api/mcp, /api/vcs/status, /api/session/active, one session record
 * (time.busy?), /api/provider. Structural shapes only — no titles, no
 * commands' bodies, no server names beyond counts.
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const reg = JSON.parse(readFileSync(path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json'), 'utf8'))
const auth = 'Basic ' + Buffer.from(`opencode:${reg.password}`).toString('base64')
const get = async (route) => {
  try {
    const response = await fetch(`${reg.url}${route}`, { headers: { authorization: auth, accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
    const text = await response.text()
    let body; try { body = JSON.parse(text) } catch { return { route, status: response.status, html: text.slice(0, 60) } }
    return { route, status: response.status, body }
  } catch (error) { return { route, error: String(error.message).slice(0, 100) } }
}
const shape = (v, depth = 0) => {
  if (Array.isArray(v)) return depth > 2 ? 'array' : v.slice(0, 2).map((x) => shape(x, depth + 1))
  if (v && typeof v === 'object') {
    const out = {}
    // /api/session/active keys are raw session ids — shapes only, never the ids.
    for (const [k, val] of Object.entries(v).slice(0, 12)) out[/^ses_/.test(k) ? 'ses_[redacted]' : k] = depth > 2 ? typeof val : shape(val, depth + 1)
    return out
  }
  return typeof v
}
const unwrap = (r) => (r && typeof r === 'object' && !Array.isArray(r) && 'data' in r && !('id' in r) ? r.data : r)

for (const route of ['/api/skill', '/api/command', '/api/config', '/api/mcp', '/api/vcs/status', '/api/session/active', '/api/project']) {
  const answer = await get(route)
  const data = unwrap(answer.body)
  console.log('==', route, '→', answer.status, answer.html ? 'HTML!' : '')
  console.log(JSON.stringify(shape(data), null, 1).slice(0, 900))
}
// One session record: does the single GET carry time.busy / archived markers? (first row's own id, read-only)
const list = unwrap((await get('/api/session?limit=1')).body)
const first = Array.isArray(list?.data) ? list.data[0] : null
if (first) {
  const one = await get(`/api/session/${encodeURIComponent(first.id)}`)
  const record = unwrap(one.body)
  console.log('== single session record keys:', JSON.stringify(Object.keys(record ?? {}).slice(0, 20)))
  console.log(JSON.stringify({ timeKeys: record?.time ? Object.keys(record.time) : null, busy: record?.time?.busy, archived: record?.archived, parentID: typeof record?.parentID }))
}
