/**
 * Disambiguation probe: the full PoC run failed on the PRIVATE service with
 * FreeUsageLimitError — but it used deepseek-v4.1-flash-free (discovery's pick),
 * NOT the hinted glm-5.3-flash-free whose session path is validated open on the
 * shared service. Two variables changed at once; this probe isolates the model:
 *   private service + glm-5.3-flash-free variant max + ONE tiny session prompt.
 *   OPEN  -> the private service works; the PoC run failed on model choice only.
 *   429   -> the private service lacks working gateway credentials (anonymous
 *            pool) and inference can only ride the shared service (fallback mode).
 * SSE capture unfiltered from before spawn; deny-all permissions with fallback;
 * cleanup ALWAYS (session removed, service stopped, xdg-state removed).
 * No credentials are ever read or printed.
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { writeFileSync, rmSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

const EXE = "C:\\Users\\SHUBHAM\\AppData\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe";
const XDG_STATE = path.resolve("xdg-state-probe");
const PRIVATE_REG = path.join(XDG_STATE, "opencode", "service.json");
const trim = (s, n = 300) => (s == null ? "" : String(s)).slice(0, n);
const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () =>
  new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => res(p)); });
    srv.on("error", rej);
  });

const result = { target: { providerID: "opencode", id: "glm-5.3-flash-free", variant: "max" }, eventTypes: [], deltas: "" };
let client = null;
let session = null;
try {
  rmSync(XDG_STATE, { recursive: true, force: true });
  const port = await freePort();
  const endpoint = await Service.ensure({
    file: PRIVATE_REG,
    env: { XDG_STATE_HOME: XDG_STATE },
    command: [EXE, "serve", "--service", "--port", String(port)],
    version: (v) => v.startsWith("2."),
  });
  client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
  const info = await client.server.info();
  result.service = { url: endpoint.url, version: info.version, pid: info.pid };
  console.log(`[0] private service ${endpoint.url} v${info.version} pid=${info.pid}`);

  // SSE capture from the start
  const events = [];
  const sub = client.event.subscribe();
  const consumer = (async () => {
    for await (const e of sub) {
      if (e.type === "server.connected") continue;
      events.push(e);
    }
  })().catch(() => {});
  const evSession = (e) => e?.data?.sessionID ?? e?.data?.info?.id ?? null;
  const evText = (e) => e?.data?.delta ?? "";

  // readiness + discovery (verify the hinted model is in the live catalog)
  const untilReady = async (call, maxMs = 20000) => {
    const t0 = performance.now();
    for (;;) {
      try { return await call(); } catch (e) {
        if (!/did not finish activating|ServiceUnavailable/i.test(`${e._tag ?? ""} ${e.message ?? ""}`) || performance.now() - t0 > maxMs) throw e;
        await sleep(400);
      }
    }
  };
  const models = unwrap(await untilReady(() => client.model.list()));
  const modelArr = Array.isArray(models) ? models : (models?.items ?? Object.values(models ?? {}));
  const glm = modelArr.find((m) => (m.modelID ?? m.id) === "glm-5.3-flash-free" && m.type === "chat");
  if (!glm) throw new Error("hinted model not in live catalog");
  const listed = Array.isArray(glm.variants) ? glm.variants.map((v) => v?.id ?? v) : Object.keys(glm.variants ?? {});
  result.catalogVariantList = listed;
  console.log(`[1] catalog: glm present, variants=[${listed.join(",")}]`);

  // session with inline variant, deny-all permissions with fallback
  const base = { title: "openclaude-probe-private-glm", model: { providerID: "opencode", id: "glm-5.3-flash-free", variant: "max" } };
  try {
    session = unwrap(await client.session.create({ ...base, permissions: [{ action: "*", resource: "*", effect: "deny" }] }));
    result.permissionsAccepted = true;
  } catch {
    session = unwrap(await client.session.create(base));
    result.permissionsAccepted = false;
  }
  console.log(`[2] session ${session.id} created (permissionsAccepted=${result.permissionsAccepted})`);

  // ONE tiny prompt on the session path
  const t0 = performance.now();
  const resp = await client.session.prompt({ sessionID: session.id, text: "Reply with exactly: OK" });
  result.promptAcceptMs = Math.round(performance.now() - t0);
  console.log(`[3] prompt accepted in ${result.promptAcceptMs}ms — waiting for completion…`);

  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const mine = events.filter((e) => evSession(e) === session.id);
    result.eventTypes = [...new Set(mine.map((e) => e.type))];
    result.deltas = mine.filter((e) => e.type === "session.text.delta").map(evText).join("");
    if (/ok/i.test(result.deltas)) break;
    const failed = mine.find((e) => e.type === "session.step.failed" || e.type === "session.execution.failed");
    if (failed) {
      result.failureEvent = trim(JSON.stringify(failed), 600);
      break;
    }
    await sleep(250);
  }
  result.sessionPathOpened = Boolean(result.deltas && /ok/i.test(result.deltas));
  console.log(`[4] ${result.sessionPathOpened ? "OPEN" : "not opened"} — types: ${result.eventTypes.join(",")}`);
  if (result.deltas) console.log(`[4] reply: "${trim(result.deltas, 60)}"`);
  if (result.failureEvent) console.log(`[4] failure event: ${result.failureEvent}`);

  // route/usage proof from message metadata
  try {
    const msgs = unwrap(await client.message.list({ sessionID: session.id }));
    const arr = Array.isArray(msgs) ? msgs : (msgs?.items ?? []);
    const idle = arr.find((m) => m.type === "idle");
    const last = [...arr].reverse().find((m) => m.type === "assistant" || m.role === "assistant");
    result.messageMeta = { idle: idle ? { outcome: idle.outcome, errorType: idle.error?.type ?? null, errorMessage: idle.error?.message ? trim(idle.error.message, 160) : null } : null, assistant: last ? { tokens: last.tokens ?? null, cost: last.cost ?? null } : null };
    console.log(`[5] message meta: ${JSON.stringify(result.messageMeta)}`);
  } catch (e) {
    console.log(`[5] message.list failed: ${trim(e.message, 100)}`);
  }
} catch (e) {
  result.error = { tag: e._tag ?? null, message: trim(e.message, 200), status: e.status ?? null };
  console.log(`[X] ${e._tag ?? "?"} ${e.status ?? ""}: ${trim(e.message, 180)}`);
} finally {
  if (session?.id && client) { try { await client.session.remove({ sessionID: session.id }); result.cleanedUp = true; } catch (e) { result.cleanedUp = false; result.cleanupError = trim(e.message, 100); } }
  if (existsSync(PRIVATE_REG)) { try { await Service.stop({ file: PRIVATE_REG }); result.serviceStopped = true; } catch (e) { result.serviceStopped = false; } }
  rmSync(XDG_STATE, { recursive: true, force: true });
  console.log(`[6] cleanup done (serviceStopped=${result.serviceStopped ?? "n/a"})`);
}
writeFileSync("private-glm-check.json", JSON.stringify(result, null, 2));
console.log(`[7] wrote private-glm-check.json (sessionPathOpened=${result.sessionPathOpened ?? false})`);
process.exit(0);
