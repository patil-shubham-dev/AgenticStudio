const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const readline = require("node:readline");

const OFFICE_EXECUTABLES = ["office365-mcp.exe", "office365-mcp", "office365-mcp-stdio.mjs"];
const OFFICE_RESOURCE_PATHS = Object.freeze([
  ...OFFICE_EXECUTABLES,
  path.join("office365-mcp", "office365-mcp-stdio.mjs"),
]);
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;

// Resolution order: explicit option, explicit environment override, then the
// packaged resource next to the app. The clone never guesses a path inside the
// installed Claude package and never runs an Office MCP it did not resolve.
function resolveOfficeCommand({
  command,
  args = [],
  env = process.env,
  resourcesPath = process.resourcesPath,
  appPath = null,
  runtime = process.execPath,
  exists = file => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  },
} = {}) {
  const override = command !== undefined && command !== null && command !== "" ? command : env.OPENCLAUDE_OFFICE_MCP_COMMAND;
  if (override !== undefined && override !== null && override !== "") {
    if (typeof override !== "string" || !override.trim()) throw new Error("An Office MCP command must be configured explicitly.");
    return { command: override, args: [...args], source: override === command ? "override" : "environment" };
  }
  const roots = [resourcesPath, env.OPENCLAUDE_OFFICE_MCP_DIR, appPath ? path.join(appPath, "resources") : null].filter(Boolean);
  const candidates = roots.flatMap(root => OFFICE_RESOURCE_PATHS.map(name => path.join(root, name)));
  const found = candidates.find(file => exists(file));
  if (!found) throw new Error("An Office MCP command must be configured explicitly; no packaged office365-mcp was found.");
  if (found.endsWith(".mjs")) {
    const nodeEnv = process.versions.electron ? { ...(env || process.env), ELECTRON_RUN_AS_NODE: "1" } : undefined;
    return { command: runtime, args: [found, ...args], source: "packaged", ...(nodeEnv ? { env: nodeEnv } : {}) };
  }
  return { command: found, args: [...args], source: "packaged" };
}

function validateTools(result) {
  if (!result || typeof result !== "object" || !Array.isArray(result.tools)) throw new Error("Office MCP tools/list returned an invalid result.");
  const names = new Set();
  return result.tools.map(tool => {
    if (!tool || typeof tool.name !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(tool.name)) throw new Error("Office MCP returned a tool with an invalid name.");
    if (names.has(tool.name)) throw new Error(`Office MCP returned a duplicate tool: ${tool.name}.`);
    names.add(tool.name);
    if (tool.inputSchema !== undefined && (tool.inputSchema === null || typeof tool.inputSchema !== "object")) throw new Error(`Office MCP tool ${tool.name} has an invalid input schema.`);
    return { name: tool.name, description: typeof tool.description === "string" ? tool.description : "", inputSchema: tool.inputSchema ?? { type: "object" } };
  });
}

class OfficeMcpProcess {
  constructor(options = {}) {
    this.options = options;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > MAX_TIMEOUT_MS) throw new Error("Office MCP request timeout is invalid.");
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.serverInfo = null;
    this.initialized = null;
  }

  async start() {
    if (this.child) return this;
    const launch = resolveOfficeCommand(this.options);
    const child = spawn(launch.command, launch.args, { cwd: this.options.cwd, env: launch.env || this.options.env || process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    this.launch = launch;
    const lines = readline.createInterface({ input: child.stdout });
    lines.on("line", line => this.#onLine(line));
    child.on("error", error => this.#fail(error));
    child.on("exit", (code, signal) => this.#fail(new Error(`Office MCP exited (${code ?? signal}).`)));
    return this;
  }

  #onLine(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== "object") return;
    // Server-initiated request: answer explicitly instead of leaving it hanging.
    if (typeof message.method === "string" && message.id !== undefined && message.id !== null) {
      const outcome = this.options.onRequest?.(message) ?? { error: { code: -32601, message: "Office MCP client does not implement this request." } };
      this.#write({ jsonrpc: "2.0", id: message.id, ...outcome });
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) pending.reject(Object.assign(new Error(message.error.message || "Office MCP request failed."), { code: message.error.code, data: message.error.data }));
    else pending.resolve(message.result);
  }

  #write(message) {
    if (!this.child?.stdin?.writable) throw new Error("Office MCP process is not running.");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #fail(error) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
    this.child = null;
    this.initialized = null;
  }

  call(method, params = {}, { timeoutMs = this.timeoutMs } = {}) {
    return this.start().then(() => {
      const id = this.nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(new Error(`Office MCP request timed out: ${method}`));
        }, timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
        try { this.#write({ jsonrpc: "2.0", id, method, params }); }
        catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
      });
    });
  }

  async initialize({ protocolVersion = "2025-06-18", clientInfo = { name: "Agentic Studio", version: "0.0.0" }, capabilities = {} } = {}) {
    if (this.initialized) return this.initialized;
    this.initialized = this.call("initialize", { protocolVersion, capabilities, clientInfo }).then(result => {
      if (!result || typeof result !== "object" || typeof result.protocolVersion !== "string") throw new Error("Office MCP initialize returned an invalid result.");
      this.serverInfo = result.serverInfo ?? null;
      this.#write({ jsonrpc: "2.0", method: "notifications/initialized" });
      return { protocolVersion: result.protocolVersion, serverInfo: this.serverInfo, capabilities: result.capabilities ?? {} };
    }).catch(error => { this.initialized = null; throw error; });
    return this.initialized;
  }

  async listTools() {
    await this.initialize();
    return validateTools(await this.call("tools/list", {}));
  }

  async setAccessToken(token) {
    if (typeof token !== "string" || !token) throw new Error("An Office access token is required.");
    // The token crosses the process boundary only in this request and is never persisted or logged here.
    return this.call("office/auth/setAccessToken", { accessToken: token });
  }

  readMsalCache() { return this.options.cache?.read?.() ?? ""; }
  writeMsalCache(value) { return this.options.cache?.write?.(value); }

  stop() {
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    this.initialized = null;
    this.#fail(new Error("Office MCP process stopped."));
    try { child.stdin?.end(); } catch { /* already closed */ }
    child.kill();
  }

  async shutdown({ timeoutMs = 2000 } = {}) {
    const child = this.child;
    if (!child) return;
    const exited = new Promise(resolve => child.once("exit", () => resolve(true)));
    this.stop();
    let timer;
    const stopped = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); })]);
    clearTimeout(timer);
    if (!stopped) {
      try { child.kill("SIGKILL"); } catch { /* already exited */ }
    }
  }
}

module.exports = { OFFICE_EXECUTABLES, OFFICE_RESOURCE_PATHS, OfficeMcpProcess, resolveOfficeCommand, validateTools };
