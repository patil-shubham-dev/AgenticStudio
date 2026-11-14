/**
 * v2 catalog + event-endpoint probe (READ-ONLY attach, no model quota):
 *   1. /api/info               — generation anchor (version, pid, content-type)
 *   2. /api/provider           — SDK-verified route, response shape UNVERIFIED
 *   3. /api/model, /api/model/default, /api/experimental/usage/limits
 *   4. per-session SSE (GET /api/session/:id/event) vs global /api/event —
 *      headers only, then abort; the probe session is created and deleted
 * Structural previews only: keys, counts, ids, names. Never values of
 * credential-adjacent fields (options, headers, keys, tokens).
 * Results → probe-v2-catalog.json.
 */
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const trim = (s, n) => String(s ?? "").slice(0, n);
const result = {};

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const auth = reg.password === undefined ? undefined : "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64");
const headers = { ...(auth ? { authorization: auth } : {}), accept: "application/json" };

/** One GET: status/content-type/shape — never field values. */
async function get(route, timeout = 5000) {
  const entry = { route };
  try {
    const r = await fetch(reg.url + route, { headers, signal: AbortSignal.timeout(timeout) });
    entry.status = r.status;
    entry.contentType = r.headers.get("content-type");
    const text = await r.text();
    entry.bytes = text.length;
    entry.first80 = trim(text, 80);
    try {
      const body = JSON.parse(text);
      entry.parsed = shape(body);
    } catch {
      entry.parsed = null; // HTML shell or plain text
    }
  } catch (e) {
    entry.error = `${e?.name}: ${trim(e?.message, 120)}`;
  }
  return entry;
}

/** Structural preview: types, keys, counts, ids/names of the first entries. */
function shape(body, depth = 0) {
  if (depth > 3) return typeof body;
  if (Array.isArray(body)) return { array: body.length, first: body.length ? shape(body[0], depth + 1) : null };
  if (body && typeof body === "object") {
    const out = {};
    for (const key of Object.keys(body).slice(0, 12)) {
      const value = body[key];
      if (Array.isArray(value)) out[key] = { array: value.length, first: value.length ? shape(value[0], depth + 1) : null };
      else if (value && typeof value === "object") out[key] = shape(value, depth + 1);
      else out[key] = typeof value === "string" && /^[a-z0-9][a-z0-9._/-]{0,60}$/i.test(value) ? value : typeof value;
    }
    return out;
  }
  return typeof body;
}

console.log(`[0] attaching ${reg.url} (read-only)`);

// ---- 1. /api/info -----------------------------------------------------------------
result.info = await get("/api/info");
console.log(`[1] /api/info ${result.info.status} ${result.info.contentType ?? "?"} parsed=${JSON.stringify(result.info.parsed)}`);

// ---- 2-3. catalog + limits ---------------------------------------------------------
for (const route of ["/api/provider", "/api/model", "/api/model/default", "/api/experimental/usage/limits"]) {
  const entry = await get(route);
  result[route] = entry;
  console.log(`[2] ${route} ${entry.status} ${entry.contentType ?? "?"} parsed=${JSON.stringify(entry.parsed)}`);
}

// ---- 4. per-session SSE vs global SSE (headers only, then abort) --------------------
let session = null;
try {
  const r = await fetch(reg.url + "/api/session", {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ title: "openclaude-probe-catalog", model: { providerID: "opencode", id: "glm-5.3-flash-free", variant: "max" } }),
    signal: AbortSignal.timeout(5000),
  });
  const body = await r.json().catch(() => null);
  session = body && typeof body === "object" && typeof body.id === "string" ? body.id : null;
  console.log(`[3] session create ${r.status} id=${session ?? "(none)"}`);
} catch (e) {
  console.log(`[3] session create failed: ${trim(e?.message, 120)}`);
}

if (session) {
  const probeSse = async (route) => {
    const entry = { route, sessionScoped: route.includes(session) };
    const controller = new AbortController();
    try {
      const r = await fetch(reg.url + route, {
        headers: { ...(auth ? { authorization: auth } : {}), accept: "text/event-stream" },
        signal: controller.signal,
      });
      entry.status = r.status;
      entry.contentType = r.headers.get("content-type");
      entry.headersArrived = true;
      // Read at most ~2s of body to see whether events flow without any prompt.
      const timer = setTimeout(() => controller.abort(), 2000);
      try {
        const reader = r.body.getReader();
        const chunk = await reader.read();
        entry.bodyStarted = Boolean(chunk.value);
        if (chunk.value) entry.bodyFirst80 = trim(new TextDecoder().decode(chunk.value), 80);
      } catch { entry.bodyStarted = entry.bodyStarted ?? false; }
      clearTimeout(timer);
      controller.abort();
    } catch (e) {
      entry.error = `${e?.name}: ${trim(e?.message, 100)}`;
      entry.headersArrived = Boolean(entry.contentType);
    }
    return entry;
  };
  result.perSessionEvent = await probeSse(`/api/session/${session}/event`);
  console.log(`[4] per-session event: ${JSON.stringify({ ...result.perSessionEvent, sessionScoped: undefined })}`);
  result.globalEvent = await probeSse("/api/event");
  console.log(`[4] global event:      ${JSON.stringify(result.globalEvent)}`);
}

// ---- cleanup ------------------------------------------------------------------------
if (session) {
  try {
    const r = await fetch(reg.url + `/api/session/${session}`, { method: "DELETE", headers, signal: AbortSignal.timeout(5000) });
    console.log(`[5] probe session deleted (${r.status})`);
  } catch (e) {
    console.log(`[5] delete failed: ${trim(e?.message, 100)}`);
  }
}

writeFileSync("probe-v2-catalog.json", JSON.stringify(result, null, 2));
console.log(`[6] wrote probe-v2-catalog.json`);
