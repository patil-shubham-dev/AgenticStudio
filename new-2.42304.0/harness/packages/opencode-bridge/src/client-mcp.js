/**
 * Host OpenClaude Desktop's own MCP server on an *attached* OpenCode 2.x service.
 *
 * When the bridge adopts the user's running `opencode serve` (attach-first, flavor.attachService), the generated
 * config layer is never written, so the service does not know the `code_desktop` MCP server and the model gets
 * none of the app's tools (preview/browser, terminals, files). OpenCode 2.x offers the supported way for a desktop
 * client to provide tools without touching the user's config: the experimental client-mcp WebSocket
 * (GET /api/experimental/client-mcp?name=…). The service connects to us and speaks MCP; we relay to the app's own
 * stdio server (agent-tools-server.mjs), which forwards to the app main process that owns the preview browser.
 *
 * The app's per-session plugin normally adds `__code_desktop_session` to each call; on an attached service that
 * plugin is not loaded, so this relay adds it instead, naming the root thread currently running in the folder.
 */
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { SESSION_ARG } from './app-tools.js'

const RECONNECT_MS = 3000

/**
 * @param {object} options
 * @param {string} options.url            the service base URL (http://…)
 * @param {string} options.username       the service Basic username (opencode)
 * @param {string} options.password       the service Basic password
 * @param {string} options.name           the MCP server name the service namespaces tools under (code_desktop)
 * @param {string} options.directory      the folder this host serves (the service scopes client MCP by location)
 * @param {{command:string,args?:string[],env?:Record<string,string>}} options.server  the app stdio MCP server
 * @param {Record<string,string>} options.env   the bridge env (socket + token for the app server)
 * @param {(directory:string)=>string|null} options.sessionFor  the root thread running in the folder, if any
 * @param {(line:string)=>void} [options.log]
 */
export class ClientMcpHost {
  constructor({ url, username, password, name, directory, server, env, sessionFor, log = () => {} }) {
    this.url = url
    this.username = username
    this.password = password
    this.name = name
    this.directory = directory
    this.server = server
    this.env = env
    this.sessionFor = sessionFor
    this.log = log
    this.child = null
    this.ws = null
    this.closed = false
    this.timer = null
  }

  start() {
    if (this.closed) return
    this.spawn()
    this.connect()
  }

  spawn() {
    const env = {
      ...process.env,
      ...(this.server.env ?? {}),
      CODE_DESKTOP_AGENT_TOOLS_SOCKET: this.env.CODE_DESKTOP_AGENT_TOOLS_SOCKET ?? '',
      CODE_DESKTOP_AGENT_TOOLS_TOKEN: this.env.CODE_DESKTOP_AGENT_TOOLS_TOKEN ?? '',
    }
    let child
    try { child = spawn(this.server.command, this.server.args ?? [], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) }
    catch (error) { this.log(`client-mcp ${this.name}: app server failed to start (${error.message})`); this.reconnect(); return }
    this.child = child
    // The app server is half of the relay. When it dies the socket alone cannot recover, so drop the socket too and
    // let the retry spawn a fresh server; otherwise every later tool call would be written to a dead stdin.
    const lost = (error) => {
      if (error) this.log(`client-mcp ${this.name}: app server failed (${error.message})`)
      if (this.child === child) this.child = null
      this.reconnect()
    }
    child.on('error', lost)
    child.on('exit', () => lost())
    // The app server logs diagnostics to stderr; keep them in the bridge log, never on the MCP channel.
    readline.createInterface({ input: child.stderr }).on('line', (line) => {
      if (line.trim()) this.log(`client-mcp ${this.name}: ${line}`)
    })
    const lines = readline.createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      if (!line.trim()) return
      try { this.ws?.send(line) } catch (error) { this.log(`client-mcp ${this.name}: send failed (${error.message})`) }
    })
  }

  /** The WebSocket URL for this host: scoped to the folder with `location[directory]` (the key the server reads,
   *  see the TUI's own client-mcp host) and authenticated by URL userinfo (the global WebSocket sets no headers). */
  socketUrl() {
    const query = new URLSearchParams({ name: this.name, 'location[directory]': this.directory })
    const wsUrl = `${this.url.replace(/^http/, 'ws')}/api/experimental/client-mcp?${query}`
    return wsUrl.replace('://', `://${encodeURIComponent(this.username)}:${encodeURIComponent(this.password)}@`)
  }

  connect() {
    if (this.closed || this.ws) return
    let ws
    try { ws = new WebSocket(this.socketUrl()) } catch (error) { this.log(`client-mcp ${this.name}: ${error.message}`); this.schedule(); return }
    this.ws = ws
    ws.onopen = () => this.log(`client-mcp ${this.name}: connected for ${this.directory}`)
    ws.onmessage = (event) => this.fromService(String(event.data))
    ws.onclose = (event) => {
      if (this.ws === ws) this.ws = null
      this.log(`client-mcp ${this.name}: disconnected (${event?.code ?? '?'}${event?.reason ? ` ${event.reason}` : ''})`)
      this.schedule()
    }
    ws.onerror = () => {}
  }

  schedule() {
    if (this.closed || this.timer) return
    this.timer = setTimeout(() => { this.timer = null; this.retry() }, RECONNECT_MS)
  }

  /** The retry after a dropped socket or a dead app server: bring back whichever half is missing. */
  retry() {
    if (this.closed) return
    if (!this.child) this.spawn()
    this.connect()
  }

  reconnect() {
    if (this.closed) return
    try { this.ws?.close() } catch {}
    this.ws = null
    this.schedule()
  }

  fromService(text) {
    let message
    try { message = JSON.parse(text) } catch { return }
    if (!this.child) {
      // A request needs an answer, or the service waits for the tool timeout. Notifications have no id.
      if (message.id !== undefined && message.method) {
        try {
          this.ws?.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'OpenClaude Desktop’s tool server is not running; the call was not executed.' } }))
        } catch (error) { this.log(`client-mcp ${this.name}: error reply failed (${error.message})`) }
      }
      return
    }
    if (message.method === 'tools/call' && message.params && typeof message.params === 'object') {
      const session = this.sessionFor(this.directory)
      if (session) {
        const args = message.params.arguments && typeof message.params.arguments === 'object' ? message.params.arguments : {}
        message.params.arguments = { ...args, [SESSION_ARG]: session }
      }
    }
    try { this.child.stdin.write(JSON.stringify(message) + '\n') } catch (error) { this.log(`client-mcp ${this.name}: relay failed (${error.message})`) }
  }

  stop() {
    this.closed = true
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    try { this.ws?.close() } catch {}
    this.ws = null
    try { this.child?.kill() } catch {}
    this.child = null
  }
}
