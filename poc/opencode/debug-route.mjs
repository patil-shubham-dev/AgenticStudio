/**
 * Debug the session.active/get shapes (previous extraction silently swallowed errors).
 * Privacy: prints only structural keys and known-safe metadata fields (ids, model,
 * agent, timestamps, token counts). Never message text, never titles, never secrets.
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;
const safeShape = (v, depth = 0) => {
  if (v == null) return v;
  if (depth > 3) return "…";
  if (Array.isArray(v)) return v.slice(0, 5).map((x) => safeShape(x, depth + 1));
  if (typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v)) {
      if (/^(title|text|content|parts|summary|password|token|secret|key)$/i.test(k)) { out[k] = "[omitted]"; continue; }
      out[k] = safeShape(v[k], depth + 1);
    }
    return out;
  }
  return v;
};

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const client = OpenCode.make({
  baseUrl: reg.url,
  headers: Service.headers({ url: reg.url, auth: reg.password === undefined ? undefined : { type: "basic", username: "opencode", password: reg.password } }),
});

console.log("=== session.active raw shape ===");
try {
  const act = await client.session.active();
  console.log(JSON.stringify(safeShape(act)));
} catch (e) {
  console.log(`session.active threw: ${String(e.message).slice(0, 200)}`);
}

console.log("=== session.get on active candidate ===");
let sid = null;
try {
  const act = unwrap(await client.session.active());
  sid = typeof act === "string" ? act : (act?.sessionID ?? act?.id ?? null);
  if (Array.isArray(act)) sid = act[0]?.sessionID ?? act[0]?.id ?? (typeof act[0] === "string" ? act[0] : null);
  console.log(`candidate id: ${sid ?? "(none)"}`);
} catch {}
if (sid) {
  try {
    const g = await client.session.get({ sessionID: sid });
    console.log(JSON.stringify(safeShape(g)));
  } catch (e) {
    console.log(`session.get threw: ${String(e.message).slice(0, 240)}`);
  }
}

console.log("=== last assistant message metadata (if session known) ===");
if (sid) {
  try {
    const msgs = unwrap(await client.message.list({ sessionID: sid }));
    const arr = Array.isArray(msgs) ? msgs : (msgs?.items ?? []);
    console.log(`messages: ${arr.length}`);
    const last = [...arr].reverse().find((m) => m.type === "assistant" || m.role === "assistant");
    if (last) {
      const { id, type, role, providerID, modelID, tokens, cost, time, model } = last;
      console.log(JSON.stringify({ id, type: type ?? role, providerID, modelID, model, tokens, cost, time }));
    } else {
      console.log("no assistant message found");
    }
  } catch (e) {
    console.log(`message.list threw: ${String(e.message).slice(0, 240)}`);
  }
}

console.log("=== fallback: 3 most recent sessions (metadata only, NO titles) ===");
try {
  const list = unwrap(await client.session.list());
  const items = Array.isArray(list) ? list : (list?.items ?? []);
  const recent = [...items]
    .sort((a, b) => (b?.time?.updated ?? b?.updated ?? 0) - (a?.time?.updated ?? a?.updated ?? 0))
    .slice(0, 3);
  for (const s of recent) {
    const { id, agent, model, defaultModel, time } = s;
    console.log(JSON.stringify({ id, agent, model: model ?? defaultModel ?? null, time }));
  }
} catch (e) {
  console.log(`session.list threw: ${String(e.message).slice(0, 200)}`);
}
