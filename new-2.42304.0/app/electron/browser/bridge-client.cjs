// Agentic Studio's end of the Chrome bridge: connects to a native host's socket (protocol.cjs) and turns
// execute_tool / get_status into promises matched by tool_use_id. Notifications from the extension are emitted as
// "notification"; the socket closing as "close".
//
//   const client = await ChromeBridgeClient.connect({ log });
//   await client.executeTool("ping") → { pong: true, … }
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { socketDir, endpointOf, encode, FrameReader, MAX_PENDING } = require("./protocol.cjs");
const { normalizeMessage, describeMessage } = require("./compat.cjs");
const { validateToolCatalog } = require("./catalog.cjs");

const DEFAULT_TIMEOUT_MS = 30_000;

class BridgeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

/** The hosts' sockets, newest first. A socket whose host process is gone is removed. */
function listSockets(dir = socketDir()) {
  let stat;
  try { stat = fs.lstatSync(dir); } catch { return []; }
  if (!stat.isDirectory() || stat.isSymbolicLink() || (typeof process.getuid === "function" && stat.uid !== process.getuid())) return [];
  const sockets = [];
  for (const name of fs.readdirSync(dir)) {
    const match = /^(\d+)\.sock$/.exec(name);
    if (!match) continue;
    const file = path.join(dir, name);
    if (!alive(Number(match[1]))) { try { fs.unlinkSync(file); } catch {} continue; }
    try {
      const stat = fs.statSync(file);
      // A Windows pointer file is created before its pipe name is written; a reader can catch it empty.
      if (process.platform === "win32" && stat.size === 0) continue;
      sockets.push({ file, pid: Number(match[1]), mtime: stat.mtimeMs });
    } catch {}
  }
  return sockets.sort((a, b) => b.mtime - a.mtime);
}

class ChromeBridgeClient extends EventEmitter {
  constructor(socket, { log = () => {}, file = null } = {}) {
    super();
    this.socket = socket;
    this.file = file;
    this.log = log;
    this.pending = new Map(); // tool_use_id → { resolve, reject, timer }
    this.closed = false;
    const reader = new FrameReader((message) => this.receive(message), (error) => { this.log(`host sent ${error.message}`); socket.destroy(); });
    socket.on("data", (chunk) => reader.push(chunk));
    socket.on("error", (error) => this.log(`socket error: ${error.message}`));
    socket.on("close", () => {
      this.closed = true;
      for (const [, waiting] of this.pending) { clearTimeout(waiting.timer); waiting.reject(new BridgeError("disconnected", "The Chrome extension disconnected.")); }
      this.pending.clear();
      this.emit("close");
    });
  }

  /** Connects to one host's socket: `file`, or the newest live one in `dir`. */
  static connect({ dir = socketDir(), file = null, log = () => {}, timeoutMs = 5000 } = {}) {
    const candidates = file ? [{ file }] : listSockets(dir);
    if (!candidates.length) return Promise.reject(new BridgeError("not_connected", "The Chrome extension isn't connected: no native host is running."));
    return new Promise((resolve, reject) => {
      const attempt = (index) => {
        if (index >= candidates.length) { reject(new BridgeError("not_connected", "The Chrome extension isn't connected: no native host answered.")); return; }
        // Windows: <pid>.sock names the host's named pipe (protocol.cjs endpointOf).
        const target = endpointOf(candidates[index].file);
        if (!target) { attempt(index + 1); return; }
        const socket = net.createConnection(target);
        let settled = false;
        const next = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          attempt(index + 1);
        };
        const timer = setTimeout(next, timeoutMs);
        socket.once("connect", () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.removeAllListeners("error");
          log(`connected to ${candidates[index].file}`);
          resolve(new ChromeBridgeClient(socket, { log, file: candidates[index].file }));
        });
        socket.once("error", next);
        socket.once("close", next);
      };
      attempt(0);
    });
  }

  receive(message) {
    try { message = normalizeMessage(message); }
    catch (error) { this.log(`host sent a rejected message: ${error.message}`); this.socket.destroy(); return; }
    if (!message) return;
    this.log(`host→electron ${describeMessage(message)}`);
    if (message.method === "tool_response") {
      const waiting = this.pending.get(message.tool_use_id);
      if (!waiting) return;
      this.pending.delete(message.tool_use_id);
      clearTimeout(waiting.timer);
      const error = message.params?.error;
      if (error) {
        const { code, message: text, ...data } = error;
        waiting.reject(Object.assign(new BridgeError(code ?? "tool_error", text ?? "The extension couldn't do that."), Object.keys(data).length ? { data } : {}));
      }
      else waiting.resolve(message.params?.result);
      return;
    }
    this.emit(message.method, message.params ?? {}, message.tool_use_id ?? null);
  }

  /** signal: aborted, the request is given up (rejected as stopped) and the extension is told to stop it (cancel_tool). */
  request(method, params = {}, { timeoutMs = DEFAULT_TIMEOUT_MS, toolUseId = `toolu_bridge_${crypto.randomUUID()}`, signal = null } = {}) {
    if (this.closed) return Promise.reject(new BridgeError("disconnected", "The Chrome extension disconnected."));
    if (signal?.aborted) return Promise.reject(new BridgeError("stopped", "The turn was stopped."));
    if (this.pending.size >= MAX_PENDING) return Promise.reject(new BridgeError("too_many_pending", "The Chrome bridge is waiting for too many answers."));
    return new Promise((resolve, reject) => {
      // Timed out: the extension is told to stop too, so nothing more runs after the model hears the call failed.
      const timer = setTimeout(() => this.cancel(toolUseId)?.reject(new BridgeError("timeout", `The Chrome extension didn't answer within ${Math.round(timeoutMs / 1000)} s. It was told to stop; steps it had begun may have run.`)), timeoutMs);
      const stop = () => this.cancel(toolUseId)?.reject(new BridgeError("stopped", "The turn was stopped."));
      const settled = (fn) => (value) => { signal?.removeEventListener?.("abort", stop); fn(value); };
      this.pending.set(toolUseId, { resolve: settled(resolve), reject: settled(reject), timer });
      signal?.addEventListener?.("abort", stop, { once: true });
      this.log(`electron→host ${method}${params?.name ? ` ${params.name}` : ""} [${toolUseId}]`);
      try {
        this.socket.write(encode({ method, params, tool_use_id: toolUseId }));
      } catch (error) {
        this.pending.delete(toolUseId);
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", stop);
        reject(new BridgeError("disconnected", `The Chrome bridge couldn't send the call: ${error.message}`));
      }
    });
  }

  /** The extension's live catalog: its own tool names and schemas, validated and never guessed here. */
  listTools(options) { return this.request("tools/list", {}, options).then((response) => validateToolCatalog(response)); }

  /** Stops waiting for a request (its answer is dropped) and tells the extension to stop it. → its pending entry, or null. */
  cancel(toolUseId) {
    const waiting = this.pending.get(toolUseId);
    if (!waiting) return null;
    this.pending.delete(toolUseId);
    clearTimeout(waiting.timer);
    this.log(`electron→host cancel_tool [${toolUseId}]`);
    if (!this.closed) { try { this.socket.write(encode({ method: "cancel_tool", params: {}, tool_use_id: toolUseId })); } catch {} }
    return waiting;
  }

  getStatus(options) { return this.request("get_status", {}, options); }
  /** options.allowedHosts: the sites the call may act on (the extension's sites.js); omitted, it isn't limited. */
  executeTool(name, args = {}, options = {}) {
    const { allowedHosts, ...rest } = options;
    return this.request("execute_tool", { name, args, ...(Array.isArray(allowedHosts) ? { allowedHosts } : {}) }, rest);
  }
  close() { this.socket.end(); }
}

module.exports = { ChromeBridgeClient, BridgeError, listSockets };
