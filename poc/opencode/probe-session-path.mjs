/**
 * Session-path probe v2: v1 was inconclusive (session.prompt returned in 23ms
 * with 0 parts — acceptance, not generation; the session was removed before the
 * async result could be inspected). v2 does it correctly:
 *   1. start UNFILTERED SSE capture BEFORE creating anything
 *   2. create session (model ref inline variant=max — the shape this
 *      conversation's own sessions record)
 *   3. ONE tiny prompt on the session path
 *   4. wait until the session shows completion or error events (cap 60s)
 *   5. prove the route from message.list metadata only (providerID/modelID/
 *      tokens — same method that proved this conversation's route)
 *   6. always remove the probe session
 * Metadata + our own fixed prompt's reply only; gateway error strings are safe.
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;
const trim = (s, n) => String(s ?? "").slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const client = OpenCode.make({
  baseUrl: reg.url,
  headers: Service.headers({ url: reg.url, auth: reg.password === undefined ? undefined : { type: "basic", username: "opencode", password: reg.password } }),
});
const info = await client.server.info();
console.log(`[0] service ${reg.url} v${info.version} pid=${info.pid}`);

// ---- 1. SSE capture first ------------------------------------------------------
const events = [];
const sub = client.event.subscribe();
const consumer = (async () => {
  for await (const e of sub) {
    if (e.type === "server.connected") continue;
    events.push({ at: Date.now(), type: e.type, event: e });
  }
})().catch(() => {});
await sleep(300); // let the stream connect

// v2 wire events are {type, data:{sessionID, delta, …}} — the SDK yields them as-is,
// so the session/delta accessors must look under `data` (poc-results.json eventSamples).
const evSession = (e) => e.event?.data?.sessionID ?? e.event?.sessionID ?? e.event?.sessionInfo?.id ?? e.event?.properties?.sessionID ?? null;
const evText = (e) => e.event?.data?.delta ?? e.event?.data?.text ?? e.event?.delta ?? e.event?.text ?? e.event?.properties?.delta ?? e.event?.properties?.text ?? "";

// ---- 2-3. session + one tiny prompt --------------------------------------------
const MODEL = { providerID: "opencode", id: "glm-5.3-flash-free", variant: "max" };
const result = { target: MODEL, eventTypes: [], deltas: "", promptRespParts: -1, totalEvents: 0, consumerError: null };
let session = null;
try {
  session = unwrap(await client.session.create({ title: "openclaude-probe-sessionpath", model: MODEL }));
  console.log(`[1] session created id=${session.id}`);
  const t0 = performance.now();
  const resp = await client.session.prompt({ sessionID: session.id, text: "Reply with exactly: OK" });
  result.promptAcceptMs = Math.round(performance.now() - t0);
  const r = unwrap(resp);
  result.promptRespParts = Array.isArray(r?.parts) ? r.parts.length : -1;
  console.log(`[2] prompt accepted in ${result.promptAcceptMs}ms (response parts=${result.promptRespParts}) — waiting for async completion…`);

  // ---- 4. wait for completion or error events for THIS session -------------------
  const end = Date.now() + 60000;
  let done = false;
  while (Date.now() < end && !done) {
    const mine = events.filter((e) => evSession(e) === session.id);
    result.eventTypes = [...new Set(mine.map((e) => e.type))];
    result.totalEvents = events.length;
    result.deltas = mine.filter((e) => e.type.includes("delta") || /text/i.test(e.type)).map(evText).join("");
    if (/ok/i.test(result.deltas)) done = true;
    else if (mine.some((e) => /error|interrupt/i.test(e.type))) { result.errorMessage = trim(mine.find((e) => /error|interrupt/i.test(e.type))?.event?.error?.message ?? mine.find((e) => /error|interrupt/i.test(e.type))?.event?.properties?.error ?? mine.find((e) => /error|interrupt/i.test(e.type))?.event?.error ?? "", 200); done = true; }
    else await sleep(250);
  }
  console.log(`[3] ${done ? "completion observed" : "TIMEOUT (60s)"} — event types: ${result.eventTypes.join(", ") || "(none)"} (all-session events seen: ${result.totalEvents})`);
  if (result.deltas) console.log(`[3] assembled reply: "${trim(result.deltas, 60)}"`);
  if (result.errorMessage) console.log(`[3] async error: ${result.errorMessage}`);
} catch (e) {
  result.error = { status: e.status ?? null, retryAfterMs: e.retryAfterMs ?? null, message: trim(e.message, 180) };
  console.log(`[X] ${e.status ?? "?"} retryAfterMs=${e.retryAfterMs ?? "?"}: ${trim(e.message, 160)}`);
}

// ---- 5. route proof from message metadata ---------------------------------------
if (session?.id) {
  try {
    const msgs = unwrap(await client.message.list({ sessionID: session.id }));
    const arr = Array.isArray(msgs) ? msgs : (msgs?.items ?? []);
    const last = [...arr].reverse().find((m) => m.type === "assistant" || m.role === "assistant");
    result.routeProof = last
      ? { providerID: last.providerID ?? null, modelID: last.modelID ?? null, variant: last.variant ?? null, tokens: last.tokens ?? null, cost: last.cost ?? null, error: last.error ? trim(JSON.stringify(last.error), 160) : null }
      : { note: "no assistant message recorded" };
    console.log(`[4] route proof (metadata): ${JSON.stringify(result.routeProof)}`);
    // Our own fixed prompt's tiny reply (gateway error strings are safe; this is the
    // reply to "Reply with exactly: OK"): proves generation end-to-end even when the
    // SSE capture misses the deltas.
    const textParts = (Array.isArray(last?.parts) ? last.parts : []).filter((p) => p?.type === "text" && typeof p?.text === "string");
    result.replyText = trim(textParts.map((p) => p.text).join(""), 80);
    if (result.replyText) console.log(`[4] assistant reply text: "${result.replyText}"`);
  } catch (e) {
    result.routeProof = { note: `message.list failed: ${trim(e.message, 100)}` };
  }
}

// ---- 6. cleanup ------------------------------------------------------------------
if (session?.id) {
  try { await client.session.remove({ sessionID: session.id }); result.cleanedUp = true; console.log(`[5] probe session removed`); }
  catch (e) { result.cleanedUp = false; console.log(`[5] remove failed: ${trim(e.message, 100)}`); }
}
try { consumer.cancel?.(); } catch {}
result.sessionPathOpened = Boolean(result.deltas && /ok/i.test(result.deltas));
writeFileSync("variant-session-check.json", JSON.stringify(result, null, 2));
console.log(`[6] wrote variant-session-check.json (sessionPathOpened=${result.sessionPathOpened})`);
// The SDK's subscription iterator holds the event loop open; we attach to the user's
// service and must not stop it, so exit explicitly once the evidence is written.
process.exit(0);
