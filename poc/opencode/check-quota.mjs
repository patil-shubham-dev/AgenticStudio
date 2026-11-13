/**
 * Minimal quota probe: ONE generate.text call with a free model through the user's
 * own running service. A 429 costs nothing; success costs a few tokens. Answers the
 * single question that gates the full run: has the gateway free-quota window reset?
 * No sessions created, nothing modified.
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const client = OpenCode.make({
  baseUrl: reg.url,
  headers: Service.headers({ url: reg.url, auth: reg.password === undefined ? undefined : { type: "basic", username: "opencode", password: reg.password } }),
});
const info = await client.server.info();
console.log(`[0] user service ${reg.url} v${info.version} pid=${info.pid}`);

const models = unwrap(await client.model.list());
const modelArr = Array.isArray(models) ? models : (models?.items ?? Object.values(models ?? {}));
const free = modelArr.filter((m) => m.type === "chat" && (m.enabled ?? true) && /free/i.test(`${m.modelID ?? m.id}`));
const pick = free.find((m) => /deepseek|glm/i.test(m.modelID)) ?? free[0];
console.log(`[1] probing with ${pick.modelID ?? pick.id} (${free.length} free models in catalog)`);

const t0 = performance.now();
try {
  const gen = await client.generate.text({ prompt: "Reply with exactly: OK", model: { providerID: pick.providerID, id: pick.modelID ?? pick.id } });
  const ms = Math.round(performance.now() - t0);
  const text = gen?.data?.text ?? gen?.text ?? null;
  console.log(`[2] QUOTA OPEN — one-shot OK in ${ms}ms, text="${text}"`);
  writeFileSync("quota-check.json", JSON.stringify({ open: true, model: pick.modelID ?? pick.id, latencyMs: ms, text }, null, 2));
} catch (e) {
  console.log(`[2] QUOTA CLOSED — ${e._tag ?? "?"} status=${e.status ?? "?"} reason=${e.reason ?? "?"} retryAfterMs=${e.retryAfterMs ?? "?"}`);
  console.log(`    ${String(e.message).slice(0, 160)}`);
  writeFileSync("quota-check.json", JSON.stringify({ open: false, status: e.status ?? null, reason: e.reason ?? null, retryAfterMs: e.retryAfterMs ?? null, error: String(e.message).slice(0, 200) }, null, 2));
}
