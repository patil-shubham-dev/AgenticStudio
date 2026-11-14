/**
 * v2 model-table + SSE probe, attempt 2 (READ-ONLY, no model quota):
 *   0. clean up any leftover openclaude-probe-* sessions (probe-v2-catalog.mjs
 *      could not see the wrapped create response and skipped its cleanup)
 *   1. full model table from /api/model — ids, providers, cost, limit, variants,
 *      capabilities.input (pricing/limits are not credentials; settings/headers
 *      values are never read)
 *   2. provider table from /api/provider (id/name/integration/activation only)
 *   3. SSE headers test on the global /api/event with a real session id
 *   4. probe session deleted
 * Results → probe-v2-models.json.
 */
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const trim = (s, n) => String(s ?? "").slice(0, n);
const result = { cleaned: [], modelTable: [], providerTable: [], missing: [] };

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const auth = reg.password === undefined ? undefined : "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64");
const headers = { ...(auth ? { authorization: auth } : {}), accept: "application/json" };
const unwrap = (body) => (body && typeof body === "object" && !Array.isArray(body) && body.data !== undefined ? body.data : body);

console.log(`[0] attaching ${reg.url} (read-only)`);

// ---- 0. delete leftover probe sessions ---------------------------------------------
try {
  const r = await fetch(reg.url + "/api/session", { headers, signal: AbortSignal.timeout(5000) });
  const body = unwrap(await r.json().catch(() => null));
  const list = Array.isArray(body) ? body : (Array.isArray(body?.items) ? body.items : []);
  result.listShape = { status: r.status, count: list.length, firstKeys: list[0] ? Object.keys(list[0]).slice(0, 10) : null };
  for (const session of list) {
    if (typeof session?.id === "string" && /^openclaude-probe/i.test(session?.title ?? "")) {
      const d = await fetch(reg.url + `/api/session/${session.id}`, { method: "DELETE", headers, signal: AbortSignal.timeout(5000) });
      result.cleaned.push({ id: session.id, title: session.title, status: d.status });
      console.log(`[0] deleted leftover probe session ${session.id} (${d.status})`);
    }
  }
} catch (e) {
  result.listError = trim(e?.message, 120);
  console.log(`[0] session list failed: ${trim(e?.message, 120)}`);
}

// ---- 1. model table -----------------------------------------------------------------
try {
  const r = await fetch(reg.url + "/api/model", { headers, signal: AbortSignal.timeout(5000) });
  const models = unwrap(await r.json().catch(() => null));
  const list = Array.isArray(models) ? models : (Array.isArray(models?.items) ? models.items : []);
  result.modelCount = list.length;
  const providers = new Map();
  for (const m of list) {
    const entry = {
      id: m.id, modelID: m.modelID, providerID: m.providerID, type: m.type, family: m.family,
      name: m.name,
      status: m.status ?? null,
      cost: m.cost && typeof m.cost === "object" ? { input: m.cost.input ?? null, output: m.cost.output ?? null } : null,
      limit: m.limit && typeof m.limit === "object" ? { context: m.limit.context ?? null, output: m.limit.output ?? null, input: m.limit.input ?? null } : null,
      variants: Array.isArray(m.variants) ? m.variants.map((v) => (typeof v === "string" ? v : v?.id)).filter(Boolean) : (m.variants && typeof m.variants === "object" ? Object.keys(m.variants) : []),
      inputModalities: Array.isArray(m.capabilities?.input) ? m.capabilities.input : (m.capabilities?.input && typeof m.capabilities.input === "object" ? Object.keys(m.capabilities.input) : null),
      reasoning: m.capabilities?.reasoning ?? null,
    };
    result.modelTable.push(entry);
    const bucket = providers.get(m.providerID) ?? { models: 0, free: 0, varianted: 0, limited: 0 };
    bucket.models++;
    if (entry.cost && Number(entry.cost.input) === 0 && Number(entry.cost.output) === 0) bucket.free++;
    if (entry.variants.length) bucket.variated++;
    if (entry.limit && Number.isFinite(entry.limit.context)) bucket.limited++;
    providers.set(m.providerID, bucket);
  }
  result.providerSummary = Object.fromEntries(providers);
  const free = result.modelTable.filter((m) => m.cost && Number(m.cost.input) === 0 && Number(m.cost.output) === 0);
  result.freeModels = free.map((m) => `${m.providerID}/${m.id}`);
  console.log(`[1] /api/model: ${list.length} models across ${providers.size} providers; free(cost 0/0): ${free.length}`);
  console.log(`    provider summary: ${JSON.stringify(result.providerSummary)}`);
  console.log(`    free ids: ${result.freeModels.join(", ") || "(none)"}`);
} catch (e) {
  result.modelError = trim(e?.message, 120);
  console.log(`[1] /api/model failed: ${trim(e?.message, 120)}`);
}

// ---- 2. provider table ---------------------------------------------------------------
try {
  const r = await fetch(reg.url + "/api/provider", { headers, signal: AbortSignal.timeout(5000) });
  const data = unwrap(await r.json().catch(() => null));
  const list = Array.isArray(data) ? data : [];
  result.providerTable = list.map((p) => ({ id: p.id, name: p.name, integrationID: p.integrationID, activation: p.activation, hasModels: Boolean(p.models && Object.keys(p.models).length) }));
  console.log(`[2] /api/provider: ${list.length} providers → ${JSON.stringify(result.providerTable)}`);
} catch (e) {
  result.providerError = trim(e?.message, 120);
  console.log(`[2] /api/provider failed: ${trim(e?.message, 120)}`);
}

// ---- 3. SSE headers on the global stream --------------------------------------------
try {
  const r = await fetch(reg.url + "/api/event", { headers: { ...(auth ? { authorization: auth } : {}), accept: "text/event-stream" }, signal: AbortSignal.timeout(3000) });
  result.globalEvent = { status: r.status, contentType: r.headers.get("content-type") };
  console.log(`[3] /api/event ${r.status} ${result.globalEvent.contentType}`);
  try { r.body.cancel(); } catch {}
} catch (e) {
  result.globalEvent = { error: trim(e?.message, 120) };
  console.log(`[3] /api/event: ${trim(e?.message, 120)}`);
}

writeFileSync("probe-v2-models.json", JSON.stringify(result, null, 2));
console.log(`[4] wrote probe-v2-models.json`);
