/**
 * /config/providers content check (READ-ONLY): content-type, byte length, and a
 * STRUCTURAL preview only (top-level keys / array shape). No credential values.
 */
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const auth = reg.password === undefined ? undefined : "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64");

const r = await fetch(reg.url + "/config/providers", {
  headers: { ...(auth ? { authorization: auth } : {}), accept: "application/json" },
  signal: AbortSignal.timeout(5000),
});
const text = await r.text();
console.log(`status=${r.status} contentType=${r.headers.get("content-type")} bytes=${text.length}`);
console.log(`first120=${JSON.stringify(text.slice(0, 120))}`);
try {
  const body = JSON.parse(text);
  const keys = Object.keys(body);
  console.log(`parsed: top-level type=${Array.isArray(body) ? "array" : typeof body} keys(${keys.length})=${keys.slice(0, 12).join(",")}`);
  if (!Array.isArray(body)) {
    const first = Object.entries(body)[0];
    if (first) {
      const [pid, pv] = first;
      console.log(`first provider id=${JSON.stringify(pid)} value keys=${pv && typeof pv === "object" ? Object.keys(pv).slice(0, 15).join(",") : typeof pv}`);
      if (pv && typeof pv === "object" && pv.models && typeof pv.models === "object") {
        console.log(`  models: ${Object.keys(pv.models).length} entries, first ids: ${Object.keys(pv.models).slice(0, 5).join(",")}`);
      }
    }
  }
} catch (e) {
  console.log(`JSON.parse failed: ${String(e.message).slice(0, 80)}`);
}
