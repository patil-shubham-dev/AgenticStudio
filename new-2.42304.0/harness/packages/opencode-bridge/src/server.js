/**
 * One `opencode serve` (or `mimo serve`) per bridge process: a loopback port
 * picked here, HTTP basic auth with a fresh random password, the bridge's
 * generated config folder layered over the user's own config (config.js),
 * and the bridge's shell wrapper as $SHELL (sandbox.js). The HTTP client
 * (request) and the global SSE stream (events) talk to it.
 *
 * The server's API generation is detected at startup: OpenCode 2.x answers
 * `/api/info` with JSON while its `/global/health` serves an HTML shell with
 * HTTP 200 (measured on 2.2.6), so only a JSON probe can tell generations
 * apart. `apiGeneration` picks the event route (/api/event vs /global/event)
 * and, later, the per-generation routes and event vocabulary.
 *
 * A server that exits is restarted on the next request (bounded), and the
 * SSE reader reconnects; `onRestart` lets the bridge resync live threads.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { envName } from './flavor.js'
import { bridgeWatch, killTree, platformSpawn } from './win-process.js'

const HEALTH_TIMEOUT_MS = 60000
const MAX_RESTARTS = 5

const parseJson = (text) => { try { return JSON.parse(text) } catch { return null } }

export class AgentHttpError extends Error {
  constructor(status, message, body) {
    super(message)
    this.status = status
    this.body = body
  }
}

/**
 * Where a running `opencode serve --service` published itself (2.x service
 * mode writes url + Basic password there; measured on 2.2.6): XDG_STATE_HOME
 * (default ~/.local/state) first, then XDG_CONFIG_HOME (default ~/.config).
 * Only the opencode flavor runs a service like this; mimo has none. The
 * password is returned to the caller and must never be logged or committed.
 */
export function readServiceRegistration(flavor, home = os.homedir()) {
  if (flavor?.id !== 'opencode' || !flavor.attachService) return null
  const state = process.env.XDG_STATE_HOME || path.join(home, '.local', 'state')
  const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  for (const file of [path.join(state, flavor.dataDir, 'service.json'), path.join(config, flavor.dataDir, 'service.json')]) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const url = typeof parsed.url === 'string' && /^https?:\/\//i.test(parsed.url) ? parsed.url : null
      const password = typeof parsed.password === 'string' && parsed.password ? parsed.password : null
      if (!url || !password) continue
      return { url, password, username: typeof parsed.username === 'string' && parsed.username ? parsed.username : 'opencode' }
    } catch {}
  }
  return null
}

/** A free loopback TCP port. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

/**
 * The bridge's event contract is the 1.x wire shape: {type, properties} (the
 * 1.x global stream wraps it as {directory, payload}). OpenCode 2.x events
 * are {type, data, location?} — projected onto the same contract so event
 * consumers keep one vocabulary to switch on. 1.x events pass through
 * untouched; a 2.x event without data carries empty properties.
 */
export function normalizeEvent(event) {
  if (!event || typeof event !== 'object' || typeof event.type !== 'string') return event
  if (event.properties !== undefined || event.payload !== undefined) return event
  const directory = typeof event.location?.directory === 'string' ? event.location.directory : undefined
  return { ...event, directory, payload: { type: event.type, properties: event.data && typeof event.data === 'object' ? event.data : {} } }
}

export class AgentServer {
  /**
   * @param {{ flavor: any, binary: string, runner?: string, nodeBinary?: string, env?: Record<string, string>, log?: (line: string) => void, onExit?: (info: object) => void }} options
   */
  constructor({ flavor, binary, runner = '', nodeBinary = process.execPath, env = {}, log = () => {}, onExit = () => {} }) {
    this.flavor = flavor
    this.binary = binary
    this.runner = runner
    this.nodeBinary = nodeBinary
    this.extraEnv = env
    this.log = log
    this.onExit = onExit
    this.username = flavor.serverUsername || 'code-desktop'
    this.password = randomBytes(24).toString('hex')
    this.child = null
    this.url = null
    this.version = null
    this.apiGeneration = null
    this.starting = null
    this.restarts = 0
    this.stopped = false
    this.stderr = []
    // Attach-first: true when this server is the user's own running service
    // (attach()) rather than a child this class spawned. Nothing is ever
    // restarted or killed over it — its death surfaces as request errors.
    this.attached = false
  }

  get auth() {
    return 'Basic ' + Buffer.from(`${this.username}:${this.password}`).toString('base64')
  }

  /** Start once; concurrent callers share the start. */
  start() {
    if (this.stopped) return Promise.reject(new Error(`${this.flavor.name} stopped.`))
    if (this.attached) return Promise.resolve(this)
    if (this.child && this.url) return Promise.resolve(this)
    this.starting ??= this.spawn().finally(() => { this.starting = null })
    return this.starting
  }

  /**
   * Attach-first (stage D): adopt the user's already-running service instead
   * of spawning a private one. Its registration (readServiceRegistration)
   * carries the URL and the Basic password; probing it here identifies the API
   * generation the way a spawn's health check would. State is only kept once
   * the probe answered, so a failed attach leaves a clean server for the
   * spawn fallback. The credentials are never logged.
   * @param {{ url: string, username?: string, password: string }} registration
   */
  async attach(registration) {
    if (this.child) throw new Error(`${this.flavor.name} already runs as this bridge's own server.`)
    if (!registration || typeof registration.url !== 'string' || !/^https?:\/\//i.test(registration.url)) throw new Error('The service registration has no URL.')
    if (typeof registration.password !== 'string' || !registration.password) throw new Error('The service registration has no password.')
    const previous = { username: this.username, password: this.password, url: this.url, version: this.version, apiGeneration: this.apiGeneration }
    this.username = typeof registration.username === 'string' && registration.username ? registration.username : 'opencode'
    this.password = registration.password
    this.url = registration.url.replace(/\/+$/, '')
    try {
      const health = await this.probe(this.url)
      if (!health) throw new Error('The service did not answer its health probe.')
      this.version = health.version
      this.apiGeneration = health.api
      this.attached = true
      this.restarts = 0
      return this
    } catch (error) {
      Object.assign(this, previous)
      throw error
    }
  }

  async spawn() {
    const port = await freePort()
    const env = {
      ...process.env,
      ...this.extraEnv,
      [envName(this.flavor, 'SERVER_PASSWORD')]: this.password,
      // OpenCode 2.x reads <PREFIX>_PASSWORD (no SERVER_ segment); 1.x the flavor's
      // SERVER_PASSWORD. Both set: the generation is only known after the health check.
      [envName(this.flavor, 'PASSWORD')]: this.password,
      [envName(this.flavor, 'SERVER_USERNAME')]: this.username,
      [envName(this.flavor, 'DISABLE_AUTOUPDATE')]: '1',
    }
    const args = ['serve', '--port', String(port), '--hostname', '127.0.0.1']
    const command = this.runner === 'node' ? this.nodeBinary : this.binary
    const argv = this.runner === 'node' ? [this.binary, ...args] : args
    // platformSpawn: Windows resolves an npm .cmd shim (cmd.exe) and opens no console; a node runner that is the app's
    // own Electron runs as Node (ELECTRON_RUN_AS_NODE), and no other agent inherits that variable. HOME is not set on
    // Windows: the user's profile folder (os.homedir) then.
    const launch = platformSpawn(command, argv, { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: env.HOME || os.homedir() || process.cwd() })
    const child = spawn(launch.command, launch.args, launch.options)
    this.child = child
    this.url = null
    const keep = (chunk) => {
      const text = String(chunk)
      this.stderr.push(text)
      if (this.stderr.length > 200) this.stderr.splice(0, this.stderr.length - 200)
      for (const line of text.split('\n')) if (line.trim()) this.log(`[${this.flavor.id}] ${line.trim().slice(0, 500)}`)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    const sentinel = this.watchParent(child)
    const exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => { try { sentinel?.kill('SIGKILL') } catch {} resolve({ code, signal }) })
      // A binary that can't be spawned (missing, not executable) emits 'error' and never 'exit'.
      child.once('error', (error) => { keep(`spawn error: ${error.message}`); if (child.pid === undefined) resolve({ code: error.code ?? -1, signal: null }) })
    })
    exited.then((info) => {
      if (this.child === child) { this.child = null; this.url = null }
      if (!this.stopped) this.onExit(info)
    })
    const url = `http://127.0.0.1:${port}`
    const deadline = Date.now() + HEALTH_TIMEOUT_MS
    let done = false
    exited.then(() => { done = true })
    while (!done && Date.now() < deadline) {
      try {
        const probe = await this.probe(url)
        if (probe) {
          this.apiGeneration = probe.api
          this.version = probe.version
          this.url = url
          this.log(`[${this.flavor.id}] server api ${probe.api}${probe.version ? ` v${probe.version}` : ''} on ${url}`)
          return this
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    if (process.platform === 'win32') killTree(child.pid)
    else try { child.kill('SIGKILL') } catch {}
    throw new Error(`${this.flavor.name} did not start: ${this.stderr.join('').slice(-800) || 'no output'}`)
  }

  /**
   * A tiny `sh` that outlives this process only to stop the server: it blocks reading a pipe from us, and when we die
   * (even by SIGKILL, which runs no exit handler: a workflow runner's 1 s budget) the pipe closes and it sends the
   * server SIGTERM, then SIGKILL. Without it a killed bridge leaves `opencode serve` running for good. Killed with the
   * server when that exits on its own. Windows: the same job by the bridge's Node sentinel (taskkill /T /F).
   */
  watchParent(child, platform = process.platform) {
    if (!child?.pid) return null
    if (platform === 'win32') {
      // Windows: the bridge's Node sentinel (win-process.js parentWatch) ends the server's tree with taskkill once we die
      // (the app's stop is TerminateProcess: no exit handler runs). An object with kill() like the sh one's.
      const watch = this.parentWatch ?? bridgeWatch()
      watch.watch(child.pid)
      return { kill: () => watch.unwatch(child.pid) }
    }
    try {
      const script = 'read _ ; kill -TERM "$1" 2>/dev/null ; sleep 2 ; kill -KILL "$1" 2>/dev/null'
      const sentinel = spawn('/bin/sh', ['-c', script, 'code-desktop-watch', String(child.pid)], { stdio: ['pipe', 'ignore', 'ignore'] })
      sentinel.on('error', () => {})
      sentinel.stdin.on('error', () => {})
      sentinel.unref()
      sentinel.stdin.unref?.()
      return sentinel
    } catch { return null }
  }

  /**
   * One GET's {status, text}, or null while the request itself fails (the
   * server is not up yet): a starting server is polled, not an error.
   */
  async fetchBody(url, timeoutMs = 2000) {
    try {
      const response = await fetch(url, { headers: { authorization: this.auth }, signal: AbortSignal.timeout(timeoutMs) })
      return { status: response.status, text: await response.text() }
    } catch { return null }
  }

  /**
   * Which API generation is listening at `url`, once it is up.
   *
   * OpenCode 2.x answers `/api/info` with JSON (version, pid) while its
   * `/global/health` serves an HTML shell with HTTP 200 (measured on 2.2.6),
   * so a bare ok response cannot tell generations apart — only a JSON probe
   * can. 1.x: /api/info does not answer with JSON and /global/health does;
   * needing JSON there is the assumption the bridge's version detection has
   * always relied on. null: not up yet, or no generation identified.
   */
  async probe(url) {
    const info = await this.fetchBody(`${url}/api/info`)
    if (info?.status === 200) {
      const parsed = parseJson(info.text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { api: 'v2', version: typeof parsed.version === 'string' ? parsed.version : null }
      }
    }
    const health = await this.fetchBody(`${url}/global/health`)
    if (health && health.status >= 200 && health.status < 300) {
      const parsed = parseJson(health.text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { api: 'v1', version: typeof parsed.version === 'string' ? parsed.version : null }
      }
    }
    return null
  }

  /** Ensure a running server, restarting a dead one a bounded number of times. */
  async ready() {
    if (this.child && this.url) return this
    // The user's own service: never restarted or killed from here. When it
    // dies, requests fail with fetch errors and the event loop keeps
    // reconnecting until it is back (or the bridge stops).
    if (this.attached && this.url) return this
    if (this.restarts >= MAX_RESTARTS && !this.starting) throw new Error(`${this.flavor.name} keeps exiting: ${this.stderr.join('').slice(-500)}`)
    // A restart only counts once the server had been detected up (either generation).
    if (!this.starting && this.apiGeneration !== null) this.restarts++
    return this.start()
  }

  /**
   * One JSON request. `directory` scopes it to a project instance (the thread's cwd).
   * @returns {Promise<any>} the parsed body (null for 204); with `withHeaders`, {body, headers}
   */
  async request(method, path, { directory, query, body, signal, timeout = 120000, withHeaders = false } = {}) {
    await this.ready()
    const url = new URL(this.url + path)
    if (directory) url.searchParams.set('directory', directory)
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
    const signals = [AbortSignal.timeout(timeout), signal].filter(Boolean)
    const response = await fetch(url, {
      method,
      headers: { authorization: this.auth, 'content-type': 'application/json', accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
    })
    const text = await response.text()
    let parsed = null
    if (text) { try { parsed = JSON.parse(text) } catch { parsed = text } }
    if (!response.ok) {
      const message = parsed?.data?.message ?? parsed?.message ?? parsed?.error?.message ?? (typeof parsed === 'string' ? parsed : null) ?? `HTTP ${response.status}`
      this.log(`${method} ${path} → ${response.status}: ${typeof text === 'string' ? text.slice(0, 1000) : ''}`)
      throw new AgentHttpError(response.status, `${this.flavor.name}: ${String(message).slice(0, 500)}`, parsed)
    }
    return withHeaders ? { body: parsed, headers: response.headers } : parsed
  }

  /**
   * The global SSE stream: every directory's events. OpenCode 2.x serves the
   * only real event stream at /api/event (1.x: /global/event) — the route is
   * re-read each reconnect, so a restarted server of the other generation is
   * picked up. 2.x wire events are {type, data, location?}; they are
   * normalized onto the bridge's {type, properties} contract below.
   * Reconnects until stop(); `onOpen` runs on each (re)connection.
   */
  events(onEvent, { onOpen = () => {} } = {}) {
    let controller = null
    let closed = false
    const loop = async () => {
      let delay = 200
      while (!closed && !this.stopped) {
        try {
          await this.ready()
          controller = new AbortController()
          const route = this.apiGeneration === 'v2' ? '/api/event' : '/global/event'
          const response = await fetch(`${this.url}${route}`, { headers: { authorization: this.auth, accept: 'text/event-stream' }, signal: controller.signal })
          if (!response.ok || !response.body) throw new Error(`events answered ${response.status}`)
          delay = 200
          onOpen()
          const decoder = new TextDecoder()
          let buffer = ''
          for await (const chunk of response.body) {
            buffer += decoder.decode(chunk, { stream: true })
            let index
            while ((index = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, index)
              buffer = buffer.slice(index + 2)
              const data = block.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n')
              if (!data) continue
              let event
              try { event = JSON.parse(data) } catch { continue }
              try { onEvent(normalizeEvent(event)) } catch (error) { this.log(`event handler failed: ${error?.stack || error}`) }
            }
          }
        } catch (error) {
          if (closed || this.stopped) return
          this.log(`event stream: ${error?.message || error}`)
        }
        await new Promise((resolve) => setTimeout(resolve, delay))
        delay = Math.min(delay * 2, 3000)
      }
    }
    void loop()
    return () => { closed = true; controller?.abort() }
  }

  async stop() {
    this.stopped = true
    const child = this.child
    if (!child) return
    await new Promise((resolve) => {
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} resolve() }, 2000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
      // Windows: no SIGTERM (TerminateProcess would stop only cmd.exe for a shim, leaving the server on its port).
      if (process.platform === 'win32') { if (!killTree(child.pid)) { clearTimeout(timer); resolve() } return }
      try { child.kill('SIGTERM') } catch { clearTimeout(timer); resolve() }
    })
  }
}
