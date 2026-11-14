/**
 * OpenCode integration PoC (v3, hardened) for OpenClaude Desktop.
 *
 * validated patterns:
 *  - PRIVATE OpenCode service via official client Service.ensure:
 *      command [EXE, "serve", "--service", "--port", <free>], env.XDG_STATE_HOME isolated,
 *      child inherits cwd = this directory (project-local opencode.jsonc).
 *  - dynamic discovery (never hardcode providers/models), free-model selection from metadata.
 *  - SSE event capture WITHOUT a types filter (v2.2.6: filtered subscribe delivered 0 events
 *    — filter semantics under test here; client-side filtering instead).
 *  - every phase try/caught; provider 429 recorded and skips inference phases; cleanup ALWAYS
 *    runs (sessions deleted, service stopped, xdg-state removed); results always written.
 *  - user's global config/auth/sessions untouched: registration files hash-checked before/after.
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { writeFileSync, existsSync, rmSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import path from "node:path";
import os from "node:os";

const EXE = "C:\\Users\\SHUBHAM\\AppData\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe";
const XDG_STATE = path.resolve("xdg-state");
const PRIVATE_REG = path.join(XDG_STATE, "opencode", "service.json");
const USER_FILES = [
  path.join(os.homedir(), ".config", "opencode", "service.json"),
  path.join(os.homedir(), ".local", "state", "opencode", "service.json"),
];
const snapshot = (p) =>
  existsSync(p) ? createHash("sha256").update(`${p}|${readFileSync(p)}`).digest("hex").slice(0, 16) : "absent";
const log = (...a) => console.log(...a);
const trim = (s, n = 300) => (s == null ? "" : String(s)).slice(0, n);
const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;
const j = (o, n = 400) => trim(JSON.stringify(o), n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errShape = (e) => ({ message: trim(e.message, 200), tag: e._tag ?? null, status: e.status ?? null, reason: e.reason ?? null, retryAfterMs: e.retryAfterMs ?? null });

const results = { startedAt: new Date().toISOString() };
const before = Object.fromEntries(USER_FILES.map((p) => [p, snapshot(p)]));

// ---- event capture (unfiltered — v2.2.6 delivered 0 events with a types filter) ----
const events = [];
let consumerCancel = null;
let subLiveP = null;
function startEventCapture() {
  let subLive;
  subLiveP = new Promise((r) => (subLive = r));
  const sub = client.event.subscribe();
  const consumer = (async () => {
    for await (const e of sub) {
      if (e.type === "server.connected") { subLive(); continue; }
      events.push({ at: Date.now(), type: e.type, event: e });
      noteSample(e);
    }
  })().catch(() => {});
  consumerCancel = () => consumer.cancel?.();
  return sub;
}
// v2.2.6 event shape (SDK types: EventSubscribeOutput = V2Event — RAW events, no
// wrapper): the payload lives on the event itself — sessionID at data.sessionID,
// delta text at data.delta. Helpers below receive our wrapper {type, event};
// noteSample receives the raw event.
const evSession = (e) => e?.event?.data?.sessionID ?? e?.event?.data?.info?.id ?? e?.event?.data?.properties?.sessionID ?? null;
const evText = (e) => e?.event?.data?.delta ?? e?.event?.data?.text ?? e?.event?.data?.part?.text ?? "";
// first-occurrence payload samples for session.* events — the schema evidence
const eventSamples = {};
const noteSample = (e) => {
  if (/^session\./.test(e.type) && !eventSamples[e.type]) eventSamples[e.type] = j(e, 500);
};
const sessionEvents = (sid) => events.filter((e) => evSession(e) === sid);
const waitFor = async (sid, types, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (sessionEvents(sid).some((e) => types.includes(e.type))) return true;
    await sleep(100);
  }
  return false;
};

// ---- phase 0: private isolated service ---------------------------------------
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on("error", reject);
  });
}
let endpoint, client, mode;
// POC_MODE=shared skips the private spawn: a client-spawned private service runs
// WITHOUT the user's gateway credential context (isolated state; no auth.json on
// disk) and hits provider.free-limit 429 even on the validated glm/max session
// route (probe-private-glm.mjs evidence). The authenticated user's service is the
// officially supported route for free-model inference.
const FORCE_SHARED = process.env.POC_MODE === "shared";
if (FORCE_SHARED) {
  log("[0] POC_MODE=shared — adopting user's shared service (private service lacks gateway credential context)");
  endpoint = await Service.ensure({ version: (v) => v.startsWith("2.") });
  mode = "shared-forced";
  results.service = { url: endpoint.url, mode, note: "private-mode skipped: private service runs without gateway credential context (provider.free-limit 429)" };
} else {
  try {
    rmSync(XDG_STATE, { recursive: true, force: true });
    const port = await freePort();
    log(`[0] starting PRIVATE service on port ${port} (cwd=${process.cwd()})`);
    let startReason = "none";
    endpoint = await Service.ensure({
      file: PRIVATE_REG,
      env: { XDG_STATE_HOME: XDG_STATE },
      command: [EXE, "serve", "--service", "--port", String(port)],
      version: (v) => v.startsWith("2."),
      onStart: (reason) => { startReason = reason; },
    });
    mode = "private";
    results.service = { url: endpoint.url, mode, port, startReason, privateRegistration: PRIVATE_REG };
  } catch (e) {
    log(`[0] private service failed (${trim(e.message, 120)}) — adopting user's shared service`);
    endpoint = await Service.ensure({ version: (v) => v.startsWith("2.") });
    mode = "shared-fallback";
    results.service = { url: endpoint.url, mode, fallbackReason: trim(e.message, 160) };
  }
}
client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
const info = await client.server.info();
results.service.version = info.version;
results.service.pid = info.pid;
log(`[0] service ${endpoint.url} v${info.version} pid=${info.pid} mode=${mode}`);

try {
  // sweep leftovers from any interrupted earlier run (our artifacts only)
  const list = unwrap(await client.session.list());
  const items = Array.isArray(list) ? list : (list?.items ?? []);
  const mine = items.filter((s) => /^openclaude-poc-/.test(s.title ?? ""));
  for (const s of mine) { try { await client.session.remove({ sessionID: s.id }); } catch {} }
  if (mine.length) log(`[0] swept ${mine.length} leftover openclaude-poc-* session(s)`);

  startEventCapture();
  await subLiveP;
  log("[ev] subscribed UNFILTERED — stream live");

  // ---- phase 1: dynamic discovery -------------------------------------------
  // private-service readiness: location plugins activate asynchronously after boot;
  // plugin-scoped catalog calls (provider/model/agent list) can 503 with
  // "Location plugins did not finish activating" until ready. Session APIs are
  // not plugin-scoped (the sweep above succeeds during activation). Bounded retry.
  const untilReady = async (call, maxMs = 20000) => {
    const t0 = performance.now();
    for (;;) {
      try { return await call(); } catch (e) {
        if (!/did not finish activating|ServiceUnavailable/i.test(`${e._tag ?? ""} ${e.message ?? ""}`) || performance.now() - t0 > maxMs) throw e;
        await sleep(400);
      }
    }
  };
  const providers = unwrap(await untilReady(() => client.provider.list()));
  const models = unwrap(await untilReady(() => client.model.list()));
  const modelArr = Array.isArray(models) ? models : (models?.items ?? Object.values(models ?? {}));
  const providerIds = Array.isArray(providers) ? providers.map((p) => p.id) : Object.keys(providers ?? {});
  const freeModels = modelArr.filter((m) => m.type === "chat" && (m.enabled ?? true) && /free/i.test(`${m.modelID ?? m.id}`));
  // validated route hint (probe evidence): prefer the hinted model when it is still
  // present in the live catalog — its session-path route is validated open in this
  // gateway state. Live discovery stays authoritative for everything else.
  let routeHint = null;
  try { routeHint = JSON.parse(readFileSync("poc-models.json", "utf8")); } catch {}
  const hinted = routeHint?.A ? freeModels.find((m) => (m.modelID ?? m.id) === routeHint.A.id) : null;
  results.discovery = {
    providerIds,
    modelCount: modelArr.length,
    freeModelIds: freeModels.map((m) => m.modelID ?? m.id),
    chosenA: hinted ?? freeModels.find((m) => /deepseek|glm/i.test(m.modelID)) ?? freeModels[0],
    hintApplied: Boolean(hinted),
  };
  const freeA = results.discovery.chosenA;
  const freeB = freeModels.find((m) => (m.modelID ?? m.id) !== (freeA.modelID ?? freeA.id)) ?? freeA;
  log(`[1] providers=[${providerIds.join(",")}] models=${modelArr.length} free=${freeModels.length} A=${freeA.modelID} B=${freeB.modelID}`);

  // validated route hint (probe-session-path evidence, 2026-11-13): the session path with
  // variant "max" is the officially supported route this gateway currently serves, while the
  // stateless one-shot generate.text endpoint is 429-gated for ALL free models and both
  // variants (shared pool, retry ≈ 17.4 h). The hint applies only when the hinted model is
  // still present in the live catalog — live discovery stays authoritative, nothing hardcoded.
  const variantList = (m) =>
    Array.isArray(m?.variants) ? m.variants.map((v) => v?.id ?? v) : Object.keys(m?.variants ?? {});
  const preferVariant = (m) => {
    const listed = variantList(m);
    if (routeHint?.A && routeHint.A.id === (m.modelID ?? m.id) && listed.includes(routeHint.A.variant)) return routeHint.A.variant;
    // no hint for this model: variant "max" is the only session-path variant validated open
    // in the current gateway state — prefer it when the catalog lists it, else default.
    return listed.includes("max") ? "max" : undefined;
  };
  const freeAv = { ...freeA, variant: preferVariant(freeA) };
  const freeBv = { ...freeB, variant: preferVariant(freeB) };
  results.route = {
    hint: routeHint?.A ?? null,
    sessionModel: { providerID: freeAv.providerID, id: freeAv.modelID ?? freeAv.id, variant: freeAv.variant ?? null },
    note: "session path is the validated-open route; one-shot generate.text is quota-gated (recorded as a finding in phase 4)",
  };
  log(`[1] route: session-path model=${results.route.sessionModel.id} variant=${results.route.sessionModel.variant ?? "(default)"}`);

  // agent discovery diagnostics (project-local "chat" agent under test)
  const agentsAll = unwrap(await untilReady(() => client.agent.list()));
  const agentIds = Array.isArray(agentsAll) ? agentsAll.map((x) => x.id) : Object.entries(agentsAll ?? {}).map(([id]) => id);
  results.agents = {
    list: agentIds,
    chatPresent: agentIds.some((x) => x.startsWith("chat")),
    note: "project-local opencode.jsonc defines agents.chat; validated in v2.2.6 schema (Config.AgentEncoded)",
  };
  log(`[1] agents=[${agentIds.join(",")}] chat-present=${results.agents.chatPresent}`);

  // ---- phase 2: session streaming (best effort; 429-aware) --------------------
  const mkSession = async (title, model) => {
    const modelRef = { providerID: model.providerID, id: model.modelID ?? model.id, ...(model.variant ? { variant: model.variant } : {}) };
    const base = { title, agent: results.agents.chatPresent ? "chat" : undefined, model: modelRef };
    try {
      const s = await client.session.create({ ...base, permissions: [{ action: "*", resource: "*", effect: "deny" }] });
      results.sessionPermissions = { accepted: true, note: "session-level deny-all accepted at create" };
      return s;
    } catch (e) {
      results.sessionPermissions = { accepted: false, error: trim(e.message, 140) };
      return client.session.create(base);
    }
  };
  const sA = await mkSession("openclaude-poc-A", freeAv);
  log(`[2] session A=${sA.id} agent=${sA.agent ?? "?"} model=${j(sA.model ?? sA.defaultModel ?? {}, 150)}`);
  results.streaming = { sessionId: sA.id, createdAgentField: sA.agent ?? null };
  try {
    const respA = await client.session.prompt({ sessionID: sA.id, text: "Reply with exactly: PONG" });
    results.streaming.promptReturnSample = j(respA, 400);
    await waitFor(sA.id, ["session.execution.succeeded", "session.idle", "session.text.ended", "session.execution.failed"], 30000);
  } catch (e) {
    results.streaming.promptError = errShape(e);
    log(`[2] prompt threw: ${trim(e.message, 120)}`);
  }
  const deltasA = sessionEvents(sA.id).filter((e) => e.type === "session.text.delta");
  let finalA = "";
  try { finalA = JSON.stringify(unwrap(await client.message.list({ sessionID: sA.id }))); }
  catch (e) { finalA = `message.list failed: ${trim(e.message, 100)}`; }
  results.streaming = {
    ...results.streaming,
    observedEvents: [...new Set(sessionEvents(sA.id).map((e) => e.type))],
    deltaCount: deltasA.length,
    assembledText: deltasA.map(evText).join(""),
    deltaPayloadSample: deltasA.length ? j(deltasA[0].event, 400) : null,
    finalMessageSample: trim(finalA, 400),
  };
  log(`[2] A events=[${results.streaming.observedEvents.join(",")}] deltas=${deltasA.length}`);
  log(`[2] allEventTypesSoFar=[${[...new Set(events.map((e) => e.type))].join(",")}]`);

  // ---- phase 3: concurrency + cancellation isolation ---------------------------
  try {
    const sB = await mkSession("openclaude-poc-B", freeBv);
    const pLong = client.session.prompt({ sessionID: sB.id, text: "Count from 1 to 60, one number per line, nothing else." }).catch((e) => ({ error: errShape(e) }));
    const pTiny = client.session.prompt({ sessionID: sA.id, text: "Reply with exactly: PONG2" }).catch((e) => ({ error: errShape(e) }));
    let saw = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      saw = sessionEvents(sB.id).filter((e) => e.type === "session.text.delta").length;
      if (saw >= 3) break;
      await sleep(100);
    }
    await client.session.interrupt({ sessionID: sB.id }).catch((e) => log(`[3] interrupt threw: ${trim(e.message, 100)}`));
    const [longRes, tinyRes] = await Promise.all([pLong, pTiny]);
    await waitFor(sB.id, ["session.execution.interrupted", "session.execution.succeeded", "session.idle", "session.execution.failed"], 10000);
    const deltasA2 = sessionEvents(sA.id).filter((e) => e.type === "session.text.delta").map(evText).join("");
    results.cancellationConcurrency = {
      sessionB: sB.id,
      bDeltasBeforeCancel: saw,
      bPartialText: trim(sessionEvents(sB.id).filter((e) => e.type === "session.text.delta").map(evText).join(""), 200),
      interrupted: sessionEvents(sB.id).some((e) => e.type === "session.execution.interrupted"),
      a2Deltas: trim(deltasA2, 200),
      a2Unaffected: /PONG2/i.test(deltasA2 + j(tinyRes, 400)),
      longPromptReturn: j(longRes, 250),
    };
    log(`[3] B deltas-before-cancel=${saw} interrupted=${results.cancellationConcurrency.interrupted}`);
  } catch (e) {
    results.cancellationConcurrency = { error: errShape(e) };
    log(`[3] phase failed: ${trim(e.message, 150)}`);
  }

  // ---- phase 4: one-shot experimental generate/text -----------------------------
  const countSessions = async () => {
    const l = unwrap(await client.session.list());
    return Array.isArray(l) ? l.length : (l?.items?.length ?? -1);
  };
  try {
    const sessBefore = await countSessions();
    const tGen = performance.now();
    const gen = await client.generate.text({ prompt: "Reply with exactly: OK", model: { providerID: freeAv.providerID, id: freeAv.modelID ?? freeAv.id, ...(freeAv.variant ? { variant: freeAv.variant } : {}) } });
    results.oneShot = {
      endpoint: "POST /api/experimental/generate/text",
      variant: freeAv.variant ?? null,
      latencyMs: Math.round(performance.now() - tGen),
      ok: true,
      text: gen?.data?.text ?? gen?.text ?? null,
      sample: j(gen, 300),
      sessionsBefore: sessBefore,
      sessionsAfter: await countSessions(),
    };
    results.oneShot.createdSessions = results.oneShot.sessionsAfter - results.oneShot.sessionsBefore;
  } catch (e) {
    results.oneShot = { endpoint: "POST /api/experimental/generate/text", ok: false, error: errShape(e) };
  }
  log(`[4] one-shot ok=${results.oneShot.ok} ${results.oneShot.ok ? `latency=${results.oneShot.latencyMs}ms` : `error=${trim(results.oneShot.error?.message ?? "", 120)}`}`);

  // ---- phase 5: usage limits ------------------------------------------------------
  try { results.usageLimits = j(unwrap(await client.usage.limits()), 700); }
  catch (e) { results.usageLimits = `unavailable: ${trim(e.message, 150)}`; }
  log(`[5] usage limits: ${trim(results.usageLimits, 200)}`);
} catch (e) {
  results.fatal = errShape(e);
  log(`[!] fatal: ${trim(e.message, 200)}`);
} finally {
  // ---- cleanup: ALWAYS runs -------------------------------------------------------
  const cleanup = {};
  try {
    const list = unwrap(await client.session.list());
    const items = Array.isArray(list) ? list : (list?.items ?? []);
    for (const s of items.filter((s) => /^openclaude-poc-/.test(s.title ?? ""))) {
      try { await client.session.remove({ sessionID: s.id }); cleanup[s.title] = "deleted"; }
      catch (e) { cleanup[s.title] = `failed: ${trim(e.message, 80)}`; }
    }
  } catch (e) { cleanup.sweepError = trim(e.message, 100); }
  if (mode === "private") {
    try { await Service.stop({ file: PRIVATE_REG }); cleanup.service = "stopped"; }
    catch (e) { cleanup.service = `stop failed: ${trim(e.message, 100)}`; }
    rmSync(XDG_STATE, { recursive: true, force: true });
  }
  consumerCancel?.();
  results.cleanup = cleanup;
  log(`[6] cleanup: ${j(cleanup, 250)}`);

  // user's own service still healthy (independent of everything above)
  try {
    const reg = JSON.parse(readFileSync(USER_FILES[1], "utf8"));
    const c2 = OpenCode.make({
      baseUrl: reg.url,
      headers: Service.headers({ url: reg.url, auth: reg.password === undefined ? undefined : { type: "basic", username: "opencode", password: reg.password } }),
    });
    const i2 = await c2.server.info();
    results.userServiceStillHealthy = { url: reg.url, version: i2.version, ok: true };
    log(`[7] user's service still healthy: ${reg.url} v${i2.version}`);
  } catch (e) {
    results.userServiceStillHealthy = { ok: false, error: trim(e.message, 150) };
  }

  // normalized event contract (from whatever was observed)
  const contractMap = {
    "stream-start": ["session.created", "session.execution.started"],
    "text-delta": ["session.text.delta"],
    "thinking-delta": ["session.reasoning.delta"],
    "usage": ["session.usage.recorded", "session.usage.updated"],
    "stream-complete": ["session.text.ended", "session.execution.succeeded"],
    "stream-error": ["session.step.failed", "session.execution.failed"],
    "stream-cancelled": ["session.execution.interrupted"],
  };
  const observed = [...new Set(events.map((e) => e.type))];
  results.eventContract = {
    observedEventTypes: observed,
    eventSamples,
    normalizationMap: contractMap,
    verified: Object.fromEntries(Object.entries(contractMap).map(([k, ts]) => [k, ts.some((t) => observed.includes(t))])),
  };

  results.userRegistrationUnchangedFinal = Object.fromEntries(USER_FILES.map((p) => [p, snapshot(p) === before[p]]));
  results.finishedAt = new Date().toISOString();
  writeFileSync("poc-results.json", JSON.stringify(results, null, 2));
  log(`\nWROTE poc-results.json — userRegistrationUnchangedFinal=${j(results.userRegistrationUnchangedFinal)}`);
}
process.exit(0);
