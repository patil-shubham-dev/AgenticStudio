/**
 * Route-family probe (READ-ONLY, GET only, status codes only): which HTTP route
 * families does the installed OpenCode v2.2.6 service actually serve — the 1.x
 * paths the existing opencode-bridge targets (/global/health, /config/providers,
 * /session, /global/event) or the v2 /api/* paths the official @opencode/client
 * uses? Connects to the user's own running service via its registration file.
 * Prints only method/path/status — no bodies, no headers, no secrets.
 */
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const auth = reg.password === undefined ? undefined : "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64");
const base = reg.url;

const PATHS = [
  ["GET", "/global/health"],
  ["GET", "/api/info"],
  ["GET", "/config/providers"],
  ["GET", "/api/provider"],
  ["GET", "/config"],
  ["GET", "/session"],
  ["GET", "/api/session"],
  ["GET", "/api/sessions"],
  ["GET", "/event"],
  ["GET", "/api/event"],
];

console.log(`base=${base} (auth ${auth ? "applied" : "absent"})`);
for (const [method, p] of PATHS) {
  try {
    const response = await fetch(base + p, {
      method,
      headers: { ...(auth ? { authorization: auth } : {}), accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    console.log(`${response.status}  ${method} ${p}`);
  } catch (e) {
    console.log(`ERR   ${method} ${p} (${String(e.name ?? e.message).slice(0, 60)})`);
  }
}

// SSE endpoints: connect briefly, report status then abort (no content consumed).
for (const p of ["/global/event", "/api/event", "/event"]) {
  try {
    const controller = new AbortController();
    const response = await fetch(base + p, {
      headers: { ...(auth ? { authorization: auth } : {}), accept: "text/event-stream" },
      signal: controller.signal,
    });
    console.log(`${response.status}  SSE ${p} (contentType=${(response.headers.get("content-type") ?? "?").split(";")[0]})`);
    controller.abort();
  } catch (e) {
    console.log(`ERR   SSE ${p} (${String(e.name ?? e.message).slice(0, 60)})`);
  }
}
console.log("probe complete");
