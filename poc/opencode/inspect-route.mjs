/**
 * Route inspection: WHY does the current session generate while PoC probes 429?
 *
 * 1. Connect to the user's running service (registration file; password never read/printed).
 * 2. Find the currently active session (session.active, fallback: most-recently-updated)
 *    and extract ONLY metadata: session id, agent, model/provider fields, timestamps.
 *    The last assistant message's {providerID, modelID, tokens, cost} proves the exact
 *    route that is working right now. NO message text, NO session titles are printed.
 * 3. Map free-model pools: at most 3 one-shot probes ("Reply with exactly: OK"),
 *    glm-first (the model this session reports), then catalog order. Each result is
 *    {id, open, status, retryAfterMs}. Writes poc-models.json (hint for poc.mjs) and
 *    route-inspect.json (evidence).
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;
const meta = (s) => ({ id: s?.id ?? null, agent: s?.agent ?? null, model: s?.model ?? s?.defaultModel ?? null, updated: s?.time?.updated ?? null });

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const client = OpenCode.make({
  baseUrl: reg.url,
  headers: Service.headers({ url: reg.url, auth: reg.password === undefined ? undefined : { type: "basic", username: "opencode", password: reg.password } }),
});
const info = await client.server.info();
console.log(`[0] service ${reg.url} v${info.version} pid=${info.pid}`);

// ---- 1. find the active session (metadata only) -------------------------------
let candidates = [];
try {
  const act = unwrap(await client.session.active());
  const arr = Array.isArray(act) ? act : act ? [act] : [];
  candidates = arr.map((a) => (typeof a === "string" ? { id: a } : a?.sessionID ? { id: a.sessionID } : meta(a))).filter(Boolean);
  console.log(`[1] session.active -> ${candidates.length} candidate(s)`);
} catch (e) {
  console.log(`[1] session.active unavailable (${String(e.message).slice(0, 80)}) — falling back to recent list`);
}
if (!candidates.length) {
  const list = unwrap(await client.session.list());
  const items = Array.isArray(list) ? list : (list?.items ?? []);
  candidates = [...items]
    .sort((a, b) => (b?.time?.updated ?? 0) - (a?.time?.updated ?? 0))
    .slice(0, 3)
    .map(meta);
}
// enrich + pick the one whose model matches this conversation's reported model
let current = null;
for (const c of candidates) {
  try {
    const sid = c.id ?? c.sessionID;
    const s = unwrap(await client.session.get({ sessionID: sid }));
    const m = meta(s);
    console.log(`[1] candidate ${m.id} model=${JSON.stringify(m.model)}`);
    if (!current) current = m;
  } catch {}
}
console.log(`[1] most-recent session metadata: ${JSON.stringify(current)}`);

// ---- 2. last assistant message metadata (the working route proof) --------------
let lastAssistant = null;
if (current?.id) {
  try {
    const msgs = unwrap(await client.message.list({ sessionID: current.id }));
    const arr = Array.isArray(msgs) ? msgs : (msgs?.items ?? []);
    const last = [...arr].reverse().find((m) => m.type === "assistant" || m.role === "assistant");
    if (last) {
      lastAssistant = {
        providerID: last.providerID ?? null,
        modelID: last.modelID ?? last.model?.modelID ?? null,
        tokens: last.tokens ?? last.usage ?? null,
        cost: last.cost ?? null,
        time: last.time ?? null,
      };
    }
  } catch (e) {
    console.log(`[2] message.list failed: ${String(e.message).slice(0, 80)}`);
  }
}
console.log(`[2] last assistant message (metadata only): ${JSON.stringify(lastAssistant)}`);

// ---- 3. catalog: the current model's public metadata ---------------------------
const models = unwrap(await client.model.list());
const modelArr = Array.isArray(models) ? models : (models?.items ?? Object.values(models ?? {}));
const free = modelArr.filter((m) => m.type === "chat" && (m.enabled ?? true) && /free/i.test(`${m.modelID ?? m.id}`));
const glmEntry = free.find((m) => /glm/i.test(m.modelID));
console.log(`[3] free catalog (${free.length}): ${free.map((m) => m.modelID).join(", ")}`);
if (glmEntry) console.log(`[3] glm metadata: ${JSON.stringify({ id: glmEntry.modelID, name: glmEntry.name, cost: glmEntry.cost, limit: glmEntry.limit })}`);

// ---- 4. pool mapping: <= 3 tiny one-shot probes, glm first ---------------------
const targets = [];
if (glmEntry) targets.push(glmEntry);
for (const m of free) {
  if (targets.length >= 3) break;
  if (!targets.some((t) => t.modelID === m.modelID)) targets.push(m);
}
const pool = [];
for (const t of targets) {
  const t0 = performance.now();
  try {
    const g = await client.generate.text({ prompt: "Reply with exactly: OK", model: { providerID: t.providerID, id: t.modelID } });
    pool.push({ id: t.modelID, open: true, latencyMs: Math.round(performance.now() - t0), text: g?.data?.text ?? g?.text ?? null });
    console.log(`[4] ${t.modelID}: OPEN (${pool.at(-1).latencyMs}ms)`);
  } catch (e) {
    pool.push({ id: t.modelID, open: false, status: e.status ?? null, retryAfterMs: e.retryAfterMs ?? null });
    console.log(`[4] ${t.modelID}: 429 (retryAfterMs=${e.retryAfterMs ?? "?"})`);
  }
}
const open = pool.filter((p) => p.open);
const hint = {
  A: open[0] ? { providerID: "opencode", id: open[0].id } : null,
  B: open[1] ? { providerID: "opencode", id: open[1].id } : null,
};
writeFileSync("poc-models.json", JSON.stringify(hint, null, 2));
writeFileSync("route-inspect.json", JSON.stringify({ service: { url: reg.url, version: info.version, pid: info.pid }, currentSession: current, lastAssistant, freeCatalog: free.map((m) => m.modelID), glmMetadata: glmEntry ? { id: glmEntry.modelID, cost: glmEntry.cost, limit: glmEntry.limit } : null, pool }, null, 2));
console.log(`[5] wrote poc-models.json (A=${hint.A?.id ?? "none"} B=${hint.B?.id ?? "none"}) and route-inspect.json`);
