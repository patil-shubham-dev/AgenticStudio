/**
 * FAST lifecycle-only PoC pass (no model inference — safe under gateway 429).
 * Validates: private service spawn/isolation, unfiltered SSE event capture,
 * session create/remove event flow, agent discovery, usage limits, full cleanup.
 * Full streaming/inference validation lives in poc.mjs (re-run after free-quota reset).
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
const trim = (s, n = 250) => (s == null ? "" : String(s)).slice(0, n);
const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;
const j = (o, n = 400) => trim(JSON.stringify(o), n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = { startedAt: new Date().toISOString() };
const before = Object.fromEntries(USER_FILES.map((p) => [p, snapshot(p)]));
const events = [];
let consumerCancel = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on("error", reject);
  });
}

try {
  rmSync(XDG_STATE, { recursive: true, force: true });
  const port = await freePort();
  log(`[0] private service on port ${port}`);
  const endpoint = await Service.ensure({
    file: PRIVATE_REG,
    env: { XDG_STATE_HOME: XDG_STATE },
    command: [EXE, "serve", "--service", "--port", String(port)],
    version: (v) => v.startsWith("2."),
  });
  results.service = { url: endpoint.url, port, mode: "private", privateRegistration: PRIVATE_REG };
  const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
  const info = await client.server.info();
  results.service.version = info.version;
  results.service.pid = info.pid;
  log(`[0] ready v${info.version} pid=${info.pid}`);

  const list = unwrap(await client.session.list());
  const items = Array.isArray(list) ? list : (list?.items ?? []);
  for (const s of items.filter((s) => /^openclaude-poc-/.test(s.title ?? ""))) {
    try { await client.session.remove({ sessionID: s.id }); } catch {}
  }

  // unfiltered event capture (tests the types-filter hypothesis)
  let subLive;
  const subLiveP = new Promise((r) => (subLive = r));
  const sub = client.event.subscribe();
  const consumer = (async () => {
    for await (const e of sub) {
      if (e.type === "server.connected") { subLive(); continue; }
      events.push({ at: Date.now(), type: e.type, event: e });
    }
  })().catch(() => {});
  consumerCancel = () => consumer.cancel?.();
  await subLiveP;
  log("[ev] subscribed UNFILTERED");

  // discovery
  const providers = unwrap(await client.provider.list());
  const models = unwrap(await client.model.list());
  const modelArr = Array.isArray(models) ? models : (models?.items ?? Object.values(models ?? {}));
  const freeModels = modelArr.filter((m) => m.type === "chat" && (m.enabled ?? true) && /free/i.test(`${m.modelID ?? m.id}`));
  results.discovery = {
    providerIds: Array.isArray(providers) ? providers.map((p) => p.id) : Object.keys(providers ?? {}),
    modelCount: modelArr.length,
    freeCount: freeModels.length,
  };
  log(`[1] models=${modelArr.length} free=${freeModels.length}`);

  // agents
  const agentsAll = unwrap(await client.agent.list());
  const agentIds = Array.isArray(agentsAll) ? agentsAll.map((x) => x.id) : Object.entries(agentsAll ?? {}).map(([id]) => id);
  results.agents = { list: agentIds, chatPresent: agentIds.some((x) => x.startsWith("chat")) };
  log(`[1] agents=[${agentIds.join(",")}] chat-present=${results.agents.chatPresent}`);

  // session lifecycle with event capture — create a session, watch session.created arrive, delete it
  const free = freeModels[0];
  const sC = await client.session.create({ title: "openclaude-poc-LC", model: { providerID: free.providerID, id: free.modelID } });
  results.sessionLifecycle = { created: sC.id, createdAgentField: sC.agent ?? null };
  log(`[2] session ${sC.id} created; waiting for session.created event...`);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (events.some((e) => e.type === "session.created")) break;
    await sleep(150);
  }
  await sleep(800); // let any follow-up events land
  results.sessionLifecycle.eventsForSession = [...new Set(events.filter((e) => (e.event?.sessionID ?? e.event?.sessionInfo?.id) === sC.id).map((e) => e.type))];
  results.sessionLifecycle.allObservedTypes = [...new Set(events.map((e) => e.type))];
  results.sessionLifecycle.sessionCreatedSeen = events.some((e) => e.type === "session.created");
  log(`[2] sessionCreatedSeen=${results.sessionLifecycle.sessionCreatedSeen} allTypes=[${results.sessionLifecycle.allObservedTypes.join(",") || "(none)"}]`);
  await client.session.remove({ sessionID: sC.id });
  await sleep(600);
  results.sessionLifecycle.removeEvents = [...new Set(events.map((e) => e.type))].filter((t) => /delete|remove/i.test(t));
  log(`[2] removed; remove-event types=[${results.sessionLifecycle.removeEvents.join(",") || "(none)"}]`);

  // usage limits endpoint (no inference)
  try { results.usageLimits = j(unwrap(await client.usage.limits()), 600); }
  catch (e) { results.usageLimits = `unavailable: ${trim(e.message, 150)}`; }
  log(`[3] usage limits: ${trim(results.usageLimits, 180)}`);
} catch (e) {
  results.fatal = { message: trim(e.message, 200), tag: e._tag ?? null, status: e.status ?? null };
  log(`[!] ${trim(e.message, 180)}`);
} finally {
  const cleanup = {};
  try {
    // NOTE: `client` is scoped inside try; re-derive for sweep via user files is unnecessary —
    // sweep only matters for full poc.mjs runs; here the single session was already removed.
  } catch {}
  try { await Service.stop({ file: PRIVATE_REG }); cleanup.service = "stopped"; }
  catch (e) { cleanup.service = `stop failed: ${trim(e.message, 100)}`; }
  rmSync(XDG_STATE, { recursive: true, force: true });
  consumerCancel?.();
  results.cleanup = cleanup;
  results.userRegistrationUnchangedFinal = Object.fromEntries(USER_FILES.map((p) => [p, snapshot(p) === before[p]]));
  results.finishedAt = new Date().toISOString();
  writeFileSync("poc-lifecycle-results.json", JSON.stringify(results, null, 2));
  log(`\nWROTE poc-lifecycle-results.json — registrationUnchanged=${j(results.userRegistrationUnchangedFinal)}`);
}
process.exit(0);
