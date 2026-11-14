/**
 * Body-shape probe (READ-ONLY): verify the JSON shapes of the health and
 * provider-catalog endpoints the existing bridge depends on, on the installed
 * v2.2.6 service. Prints structural keys and counts only — provider/model ids
 * are fine, but no credential fields, no full model dumps.
 */
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const auth = reg.password === undefined ? undefined : "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64");
const H = { ...(auth ? { authorization: auth } : {}), accept: "application/json" };
const shape = (v, d = 0) => {
  if (v == null) return v;
  if (Array.isArray(v)) return v.length ? [shape(v[0], d + 1), `…(${v.length})`] : [];
  if (typeof v === "object") {
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      if (/^(password|token|secret|key|api_key|apikey|auth)$/i.test(k)) { o[k] = "[omit]"; continue; }
      o[k] = d > 2 ? "…" : shape(val, d + 1);
    }
    return o;
  }
  return typeof v === "string" && v.length > 60 ? `[${v.length} chars]` : v;
};
for (const p of ["/global/health", "/api/info", "/config/providers", "/api/provider"]) {
  try {
    const r = await fetch(reg.url + p, { headers: H, signal: AbortSignal.timeout(5000) });
    const body = await r.json().catch(() => "(unparseable)");
    console.log(`${p} -> ${r.status}`);
    console.log(JSON.stringify(shape(body)));
  } catch (e) {
    console.log(`${p} -> ERR ${String(e.message).slice(0, 80)}`);
  }
}
