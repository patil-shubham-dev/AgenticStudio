// Live OpenCode end-to-end: the installed binary, a private server on loopback, its real
// model catalog, and (opt-in) one plain text turn. The private server gets its own HOME and
// XDG folders, so reading the catalog never touches the user's OpenCode profile, running
// service, sessions, or credentials. Skipped when OpenCode is not installed.
//
//   npm test -- tests/opencode-live-e2e.test.mjs
//   OPENCODE_LIVE_PROMPT=1 npm test -- tests/opencode-live-e2e.test.mjs   # also sends one turn
//
// OPENCODE_BIN points at a specific opencode executable when it is not on PATH.
// OPENCODE_LIVE_MODEL pins the prompt to one model id (for example opencode/big-pickle) instead
// of trying the free-tier catalog in order.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { FLAVORS } from '../packages/opencode-bridge/src/flavor.js'
import { Bridge } from '../packages/opencode-bridge/src/index.js'
import { splitModel } from '../packages/opencode-bridge/src/models.js'

const VERSION_TIMEOUT = 20000
const SERVER_TIMEOUT = 120000
const TURN_TIMEOUT = 120000

function binaryCandidates() {
  const names = process.platform === 'win32' ? ['opencode.exe'] : ['opencode']
  const out = []
  if (process.env.OPENCODE_BIN) out.push(process.env.OPENCODE_BIN)
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean))
    for (const name of names) out.push(path.join(dir, name))
  if (process.platform === 'win32') {
    // npm's global install of @opencode/cli ships a native opencode.exe; its opencode shim
    // is an extension-less POSIX script, so the package binary is the one to run directly.
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    out.push(path.join(appData, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'))
    out.push(path.join(appData, 'npm', 'opencode.exe'))
  }
  return [...new Set(out)]
}

/** The first candidate that answers `--version`, or null. Never prints a candidate's stderr. */
export function findOpencode() {
  for (const binary of binaryCandidates()) {
    try {
      if (!fs.existsSync(binary) || fs.statSync(binary).isDirectory()) continue
      const version = execFileSync(binary, ['--version'], {
        timeout: VERSION_TIMEOUT, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (version) return { binary, version }
    } catch {}
  }
  return null
}

/** A private HOME: OpenCode's server, config overlay, sessions and auth all land here. */
function isolatedEnv(home) {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    CODE_DESKTOP_CHAT_MODE: 'plain',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    NO_COLOR: '1',
  }
  // The user's own config and keys must not be read by this test.
  for (const key of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_AUTH_CONTENT',
    'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY',
    'XAI_API_KEY', 'DEEPSEEK_API_KEY'])
    delete env[key]
  return env
}

function privateBridge(binary, home) {
  const bridge = new Bridge({
    flavor: FLAVORS.opencode,
    binary,
    stateDir: path.join(home, 'state'),
    env: isolatedEnv(home),
    input: new PassThrough(),
    output: new PassThrough(),
  })
  // Attach-first would adopt the user's running service; this test starts its own.
  bridge.serviceRegistration = () => null
  return bridge
}

function workspace() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-live-')))
  fs.mkdirSync(path.join(home, 'workspace'), { recursive: true })
  return home
}

async function waitFor(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const missing = (t) => t.skip(
  'OpenCode is not installed: put opencode on PATH, install it in Settings › Cores, or set OPENCODE_BIN. '
  + 'The live check needs the real binary and is skipped, not failed, when it is absent.',
)

test('a live OpenCode connects privately on loopback and returns its model catalog', { timeout: SERVER_TIMEOUT + 60000 }, async (t) => {
  const found = findOpencode()
  if (!found) return missing(t)
  const home = workspace()
  const bridge = privateBridge(found.binary, home)
  t.after(async () => {
    await bridge.shutdown().catch(() => {})
    fs.rmSync(home, { recursive: true, force: true })
  })

  const initialized = await bridge.handle('initialize', { clientInfo: { name: 'opencode-live-e2e' } })
  assert.equal(initialized.capabilities.plainChat, true, 'OpenCode advertises plain chat')

  const server = bridge.server
  assert.ok(server?.url, 'the private OpenCode server reported its URL')
  const url = new URL(server.url)
  assert.ok(['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname), `the server listens on loopback (got ${url.hostname})`)

  // Plain mode never registers OpenClaude Desktop's own tools server.
  assert.equal(bridge.appTools, null)
  assert.ok(path.resolve(bridge.config.configPath).startsWith(`${path.resolve(home)}${path.sep}`),
    'the config overlay lives in the test HOME, not the user profile')
  assert.ok(!fs.readFileSync(bridge.config.configPath, 'utf8').includes('CODE_DESKTOP_APP_TOOLS'),
    'the plain-chat config has no app-tools server')

  const models = await bridge.handle('model/list', {})
  assert.ok(Array.isArray(models.data) && models.data.length > 0, 'the live catalog returned at least one model')
  for (const entry of models.data) {
    assert.ok(splitModel(entry.id), `a model id is provider/model (got ${entry.id})`)
    assert.ok(['configured', 'free', 'requiresKey', 'unavailable'].includes(entry.credential), `credential state for ${entry.id}`)
    assert.ok(entry.displayName, `display name for ${entry.id}`)
  }
  t.diagnostic(`OpenCode ${found.version} at ${found.binary}: ${models.data.length} models from ${server.apiGeneration}; `
    + `${models.data.filter((entry) => entry.credential === 'free').length} free-tier, `
    + `${models.data.filter((entry) => entry.credential === 'configured').length} configured`)
})

test('a live OpenCode plain turn streams visible text and completes', {
  timeout: SERVER_TIMEOUT + TURN_TIMEOUT + 60000,
  skip: process.env.OPENCODE_LIVE_PROMPT === '1' ? false : 'set OPENCODE_LIVE_PROMPT=1 to spend one real prompt',
}, async (t) => {
  const found = findOpencode()
  if (!found) return missing(t)
  const home = workspace()
  const bridge = privateBridge(found.binary, home)
  t.after(async () => {
    await bridge.shutdown().catch(() => {})
    fs.rmSync(home, { recursive: true, force: true })
  })

  await bridge.handle('initialize', { clientInfo: { name: 'opencode-live-e2e' } })
  const models = await bridge.handle('model/list', {})
  // Never send an anonymous turn to a provider that needs a key; free (or an explicitly
  // configured account) is the only thing this test may spend. The free catalog changes
  // without a client release (models get deprecated), so one model failing is not a bridge
  // failure: try up to a few in order and require one real completed turn with visible text.
  const pinned = String(process.env.OPENCODE_LIVE_MODEL ?? '').trim()
  const candidates = pinned
    ? models.data.filter((model) => model.id === pinned)
    : [...models.data.filter((model) => model.credential === 'free'),
       ...models.data.filter((model) => model.credential === 'configured')]
  if (!candidates.length) {
    return t.skip(pinned
      ? `the live catalog does not list OPENCODE_LIVE_MODEL=${pinned}`
      : 'the live catalog has no free or configured model to prompt')
  }

  const attempts = []
  let success = null
  for (const entry of candidates.slice(0, 4)) {
    const events = []
    bridge.notify = (method, params) => events.push({ method, params })
    let completed
    try {
      const { thread } = await bridge.handle('thread/start', { cwd: path.join(home, 'workspace'), model: entry.id })
      await bridge.handle('turn/start', {
        threadId: thread.id,
        model: entry.id,
        input: [{ type: 'text', text: 'Reply with exactly the single word: pong' }],
      })
      completed = await waitFor(
        () => events.find((event) => event.method === 'turn/completed' && event.params.threadId === thread.id),
        TURN_TIMEOUT, 'turn/completed',
      )
      // Visible text arrives as agentMessage deltas; reasoning (if any) is a separate item.
      const deltas = events
        .filter((event) => event.method === 'item/agentMessage/delta' && event.params.threadId === thread.id)
        .map((event) => event.params.delta)
      const messages = events
        .filter((event) => event.method === 'item/completed' && event.params.threadId === thread.id
          && event.params.item?.type === 'agentMessage')
        .map((event) => event.params.item.text)
      const visible = (deltas.length ? deltas.join('') : messages.join('')).trim()
      if (completed.params.turn.status === 'completed' && visible && /pong/i.test(visible)) {
        success = { entry, visible }
        break
      }
      attempts.push(`${entry.id}: ${completed.params.turn.error?.message
        ?? (visible ? `unexpected reply ${JSON.stringify(visible.slice(0, 80))}` : 'completed with no visible text')}`)
    } catch (error) {
      attempts.push(`${entry.id}: ${error.message}`)
    }
  }
  assert.ok(success, `no live free/configured model completed the plain turn:\n${attempts.join('\n')}`)
  t.diagnostic(`live plain turn on ${success.entry.id} (${success.entry.credential}) completed with: ${success.visible.slice(0, 120)}`)
})
