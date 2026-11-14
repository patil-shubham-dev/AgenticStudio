/**
 * Probe: is the OpenCode gateway 429 gateway-level or per-model?
 * Connects to the USER's own running service (registration file), sweeps leftover
 * openclaude-poc-* sessions from the crashed run, then:
 *   1. generate.text with a DIFFERENT free model than the one that 429'd
 *   2. if that succeeds: full streaming capture on a fresh poc session, then delete
 * Never prints the registration password. Creates/deletes only openclaude-poc-* sessions.
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { writeFileSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;
const j = (o, n = 400) => String(JSON.stringify(o)).slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = {};

// connect to the user's own service via its registration file
const regPath = path.join(os.homedir(), ".local", "state", "opencode", "service.json");
const reg = JSON.parse(readFileSync(regPath, "utf8"));
const endpoint = {
  url: reg.url,
  auth: reg.password === undefined ? undefined : { type: "basic", username: "opencode", password: reg.password },
};
const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
const info = await client.server.info();
console.log(`[0] user service ${reg.url} v${info.version} pid=${info.pid}`);

// sweep leftovers from the crashed run (our artifacts only)
const list = unwrap(await client.session.list());
const items = Array.isArray(list) ? list : (list?.items ?? []);
const mine = items.filter((s) => /^openclaude-poc-/.test(s.title ?? ""));
for (const s of mine) {
  try { await client.session.remove({ sessionID: s.id }); console.log(`[sweep] deleted ${s.title}`); }
  catch (e) { console.log(`[sweep] failed ${s.title}: ${e.message}`); }
}

// dynamic discovery — pick a free model DIFFERENT from the one that 429'd (deepseek-v4.1-flash-free)
const models = unwrap(await client.model.list());
const modelArr = Array.isArray(models) ? models : (models?.items ?? Object.values(models ?? {}));
const free = modelArr.filter((m) => m.type === "chat" && (m.enabled ?? true) && /free/i.test(`${m.modelID ?? m.id}`));
console.log(`[1] ${modelArr.length} models, free=${free.length}: ${free.map((m) => m.modelID ?? m.id).join(", ")}`);
const alt = free.find((m) => !/deepseek/i.test(m.modelID ?? m.id)) ?? free[0];
out.probeModel = { providerID: alt.providerID, id: alt.modelID ?? alt.id, name: alt.name };

// probe 1: one-shot generate/text with the alternate free model
const t0 = performance.now();
try {
  const gen = await client.generate.text({ prompt: "Reply with exactly: OK", model: { providerID: alt.providerID, id: alt.modelID ?? alt.id } });
  out.oneShot = { ok: true, latencyMs: Math.round(performance.now() - t0), sample: j(gen, 300), text: gen?.data?.text ?? gen?.text ?? null };
  console.log(`[2] one-shot OK ${out.oneShot.latencyMs}ms text="${out.oneShot.text}"`);
} catch (e) {
  out.oneShot = { ok: false, latencyMs: Math.round(performance.now() - t0), error: e.message, tag: e._tag ?? null, status: e.status ?? null, reason: e.reason ?? null, retryAfterMs: e.retryAfterMs ?? null };
  console.log(`[2] one-shot FAILED: ${j(out.oneShot, 300)}`);
}

if (!out.oneShot.ok) {
  writeFileSync("probe-results.json", JSON.stringify(out, null, 2));
  console.log("DONE — quota appears gateway-level; no further inference attempted");
  process.exit(0);
}

// probe 2: full streaming capture (events + deltas + cancel + concurrency) in fallback mode
const EVENT_TYPES = [
  "session.created", "session.execution.started", "session.execution.succeeded", "session.execution.failed",
  "session.execution.interrupted", "session.step.started", "session.step.first-token", "session.step.ended",
  "session.step.failed", "session.text.started", "session.text.delta", "session.text.ended",
  "session.reasoning.started", "session.reasoning.delta", "session.reasoning.ended",
  "session.usage.recorded", "session.idle", "session.retry.scheduled",
];
const events = [];
let subLive;
const subLiveP = new Promise((r) => (subLive = r));
const sub = client.event.subscribe({ types: EVENT_TYPES });
const consumer = (async () => {
  for await (const e of sub) {
    if (e.type === "server.connected") { subLive(); continue; }
    events.push({ at: Date.now(), type: e.type, event: e });
  }
})().catch(() => {});
await subLiveP;
console.log("[ev] subscribed");

const evSession = (e) => e.event?.sessionID ?? e.event?.sessionInfo?.id ?? e.event?.properties?.sessionID ?? null;
const evText = (e) => e.event?.delta ?? e.event?.text ?? e.event?.part?.text ?? e.event?.properties?.delta ?? e.event?.properties?.text ?? "";

const mkSession = (title, model) =>
  client.session.create({ title, model: { providerID: model.providerID, id: model.modelID } }).catch(async (e) => {
    console.log(`[warn] create with permissions failed (${String(e.message).slice(0, 80)}), retrying without`);
    return client.session.create({ title, model: { providerID: model.providerID, id: model.modelID } });
  });

let sC = null;
try {
  sC = await mkSession("openclaude-poc-C", alt);
  console.log(`[3] session C=${sC.id}`);
  await client.session.prompt({ sessionID: sC.id, text: "Count from 1 to 30, one number per line, nothing else." });
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const deltas = events.filter((e) => evSession(e) === sC.id && e.type === "session.text.delta");
    if (deltas.length >= 10) break;
    if (events.some((e) => evSession(e) === sC.id && (e.type === "session.execution.succeeded" || e.type === "session.execution.failed"))) break;
    await sleep(200);
  }
  const deltasC = events.filter((e) => evSession(e) === sC.id && e.type === "session.text.delta");
  const assembled = deltasC.map(evText).join("");
  out.streaming = {
    observedEvents: [...new Set(events.filter((e) => evSession(e) === sC.id).map((e) => e.type))],
    deltaCount: deltasC.length,
    assembledSample: assembled.slice(0, 400),
    reasoningDeltas: events.some((e) => evSession(e) === sC.id && e.type === "session.reasoning.delta"),
    usageRecorded: events.some((e) => evSession(e) === sC.id && e.type === "session.usage.recorded"),
  };
  console.log(`[3] deltas=${deltasC.length} assembled="${assembled.slice(0, 120)}"`);
  console.log(`[3] event types: ${out.streaming.observedEvents.join(",")}`);

  // cancel test: same session, long prompt, interrupt mid-stream
  const p2 = client.session.prompt({ sessionID: sC.id, text: "Count from 1 to 90, one number per line, nothing else." }).catch((e) => ({ error: e.message }));
  await sleep(4000);
  await client.session.interrupt({ sessionID: sC.id });
  const r2 = await p2;
  out.cancel = {
    interruptedEvent: events.some((e) => evSession(e) === sC.id && e.type === "session.execution.interrupted"),
    promptReturn: j(r2, 200),
  };
  console.log(`[4] interrupted=${out.cancel.interruptedEvent}`);
} catch (e) {
  out.error = e.message;
  console.log(`[err] ${e.message}`);
} finally {
  if (sC?.id) { try { await client.session.remove({ sessionID: sC.id }); console.log("[5] session C deleted"); } catch (e) { console.log(`[5] delete failed: ${e.message}`); } }
  consumer.cancel?.();
}
writeFileSync("probe-results.json", JSON.stringify(out, null, 2));
console.log("WROTE probe-results.json");
process.exit(0);
