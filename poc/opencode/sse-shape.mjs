/**
 * SSE payload-shape capture: passive listener on the user's service event
 * stream. Prints ONLY structural evidence — observed event types, and for
 * session.* events a trimmed payload with privacy-sensitive fields masked
 * (title, any string >120 chars is elided). No inference, no sessions created.
 * This conversation itself emits session events continuously, so 12s suffices.
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const client = OpenCode.make({
  baseUrl: reg.url,
  headers: Service.headers({ url: reg.url, auth: reg.password === undefined ? undefined : { type: "basic", username: "opencode", password: reg.password } }),
});

const mask = (v, depth = 0) => {
  if (v == null) return v;
  if (typeof v === "string") return v.length > 120 ? `[${v.length} chars]` : v;
  if (typeof v !== "object") return v;
  if (depth > 4) return "…";
  if (Array.isArray(v)) return v.slice(0, 4).map((x) => mask(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (/^(title|text|content|parts|summary|password|secret|key|token)$/i.test(k)) { out[k] = "[masked]"; continue; }
    out[k] = mask(val, depth + 1);
  }
  return out;
};

const seen = [];
const samples = {};
const sub = client.event.subscribe();
let connected = false;
const consumer = (async () => {
  for await (const e of sub) {
    if (e.type === "server.connected") { connected = true; console.log("[0] SSE connected"); continue; }
    if (!seen.includes(e.type)) {
      seen.push(e.type);
      if (/^session\./.test(e.type) || /^message\./.test(e.type)) samples[e.type] = mask(e);
    }
  }
})().catch((err) => console.log(`[!] consumer error: ${String(err).slice(0, 120)}`));

await new Promise((r) => setTimeout(r, 12000));
console.log(`[1] connected=${connected} types(${seen.length}): ${seen.join(", ")}`);
console.log(`[2] session/message payload samples:`);
console.log(JSON.stringify(samples, null, 1));
writeFileSync("sse-shape.json", JSON.stringify({ connected, types: seen, samples }, null, 2));
console.log("[3] wrote sse-shape.json");
process.exit(0);
