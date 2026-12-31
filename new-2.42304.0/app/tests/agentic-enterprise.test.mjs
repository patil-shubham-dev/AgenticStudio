import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  createWorkspacePolicyStore,
  evaluatePolicy,
  defaultPolicy,
  validatePolicyInput,
} = require("../electron/workspace-policy.cjs");
const {
  buildAuditExport,
  createAuditExporter,
  redactValue,
  redactString,
  redactUrl,
} = require("../electron/audit-export.cjs");
const { createTaskAnalyticsStore } = require("../electron/task-analytics.cjs");
const { routeModel } = require("../electron/model-routing.cjs");
const {
  createWorkflowRecorder,
  renderWorkflowSkill,
  validateWorkflowDescriptor,
} = require("../electron/workflows/workflow-recorder.cjs");
const { replayWorkflow, matchAnchors } = require("../electron/workflows/workflow-replay.cjs");
const {
  matchWindowsAppProfile,
  evaluateWindowsProfile,
  listWindowsAppProfiles,
} = require("../electron/windows-app-profiles.cjs");
const { createRemoteControl, createRemoteHttpHandler } = require("../electron/remote-control.cjs");
const { createAgenticService } = require("../electron/agentic-service.cjs");

function tempDir(t, prefix = "agentic-enterprise-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("workspace policy store validates, persists, scopes workspaces and recovers from corruption", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "policy.json");
  let clock = 1000;
  const store = createWorkspacePolicyStore({ fs, path, filePath: file, now: () => clock });
  assert.equal(store.getSnapshot().policy.approvalLevel, "standard");
  assert.equal(validatePolicyInput({ approvalLevel: "nonsense" }).valid, false);
  assert.equal(validatePolicyInput(defaultPolicy()).valid, true);

  const saved = store.setDefaultPolicy({
    approvalLevel: "strict",
    browser: { enabled: true, allowOrigins: ["https://app.example.com"], denyOrigins: ["https://evil.example.com"], allowUploads: false },
    computer: { enabled: true, denyApps: ["cmd.exe"] },
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.policy.approvalLevel, "strict");
  assert.deepEqual(saved.policy.browser.allowOrigins, ["https://app.example.com"]);

  const ws = store.setWorkspacePolicy("repo-1", {
    approvalLevel: "readOnly",
    browser: { enabled: true },
    computer: { enabled: false },
  });
  assert.equal(ws.ok, true);
  assert.equal(store.getPolicy("repo-1").approvalLevel, "readOnly");
  assert.equal(store.getPolicy("other").approvalLevel, "strict");

  clock = 2000;
  const reloaded = createWorkspacePolicyStore({ fs, path, filePath: file, now: () => clock });
  assert.equal(reloaded.getPolicy("repo-1").approvalLevel, "readOnly");
  assert.equal(reloaded.getPolicy("default").approvalLevel, "strict");
  assert.equal(reloaded.getSnapshot().updatedAt, 1000);

  assert.equal(reloaded.removeWorkspacePolicy("repo-1").ok, true);
  assert.equal(reloaded.getSnapshot().updatedAt, 2000);
  assert.equal(reloaded.getPolicy("repo-1").approvalLevel, "strict");

  // Corrupt file: fail closed to defaults, flag recovery and quarantine the bad bytes.
  fs.writeFileSync(file, "{not valid json", "utf8");
  const recovered = createWorkspacePolicyStore({ fs, path, filePath: file, now: () => clock });
  assert.equal(recovered.getSnapshot().recoveredFromCorruption, true);
  assert.equal(recovered.getPolicy("default").approvalLevel, "standard");
  assert.ok(fs.readdirSync(dir).some((name) => name.includes(".corrupt.")));
});

test("policy evaluation fails closed for origins, apps, disabled features, readOnly and restricted fields", () => {
  const policy = {
    approvalLevel: "standard",
    browser: {
      enabled: true,
      allowOrigins: ["https://app.example.com"],
      denyOrigins: ["https://blocked.example.com"],
      allowUploads: false,
      uploadDestinations: [],
      allowClipboardRead: false,
      allowClipboardWrite: false,
      allowDownloads: false,
    },
    computer: {
      enabled: true,
      allowApps: [],
      denyApps: ["cmd.exe", "powershell.exe"],
      allowClipboardWrite: false,
      allowFileSave: false,
      requireApprovalForLowRisk: false,
    },
  };

  const allowed = evaluatePolicy(policy, { surface: "browser", type: "hover", origin: "https://app.example.com" });
  assert.equal(allowed.decision, "allow");
  const notListed = evaluatePolicy(policy, { surface: "browser", type: "navigate", origin: "https://other.example.com" });
  assert.equal(notListed.decision, "deny");
  assert.equal(notListed.code, "origin_not_allowed");
  const deniedOrigin = evaluatePolicy(policy, { surface: "browser", type: "navigate", origin: "https://blocked.example.com" });
  assert.equal(deniedOrigin.decision, "deny");
  assert.equal(deniedOrigin.code, "origin_denied");
  const missingOrigin = evaluatePolicy(policy, { surface: "browser", type: "click" });
  assert.equal(missingOrigin.decision, "deny");
  assert.equal(missingOrigin.code, "origin_missing");
  const click = evaluatePolicy(policy, { surface: "browser", type: "click", origin: "https://app.example.com" });
  assert.equal(click.decision, "approval");
  const upload = evaluatePolicy(policy, { surface: "browser", type: "upload", origin: "https://app.example.com" });
  assert.equal(upload.decision, "deny");
  assert.equal(upload.code, "upload_disabled");
  const evalDenied = evaluatePolicy(policy, { surface: "browser", type: "eval", origin: "https://app.example.com" });
  assert.equal(evalDenied.decision, "deny");
  const takeover = evaluatePolicy(policy, { surface: "browser", type: "type", origin: "https://app.example.com", sensitive: true });
  assert.equal(takeover.decision, "takeover");
  const disabledBrowser = evaluatePolicy({ ...policy, browser: { ...policy.browser, enabled: false } }, { surface: "browser", type: "hover", origin: "https://app.example.com" });
  assert.equal(disabledBrowser.decision, "deny");
  assert.equal(disabledBrowser.code, "browser_disabled");
  const deniedApp = evaluatePolicy(policy, { surface: "computer", type: "click", app: "cmd.exe" });
  assert.equal(deniedApp.decision, "deny");
  assert.equal(deniedApp.code, "app_denied");
  const missingApp = evaluatePolicy(policy, { surface: "computer", type: "click" });
  assert.equal(missingApp.decision, "deny");
  assert.equal(missingApp.code, "app_missing");
  const readOnly = evaluatePolicy({ ...policy, approvalLevel: "readOnly" }, { surface: "browser", type: "click", origin: "https://app.example.com" });
  assert.equal(readOnly.decision, "deny");
  assert.equal(readOnly.code, "readonly_blocked");
  const readOnlyAllowed = evaluatePolicy({ ...policy, approvalLevel: "readOnly" }, { surface: "browser", type: "screenshot", origin: "https://app.example.com" });
  assert.equal(readOnlyAllowed.decision, "allow");
});

test("audit export redacts secrets, screenshots, URLs, prevents CSV injection and is deterministic", () => {
  const records = [
    {
      id: "r1",
      time: 1700000000000,
      surface: "browser",
      action: "type",
      outcome: "success",
      risk: "medium",
      approval: "granted",
      verified: true,
      durationMs: 42,
      target: "=cmd|' /C calc'!A0",
      url: "https://user:pass@example.com/path?token=abc&view=1",
      reason: "Authorization: Bearer supersecrettoken password=hunter2",
      detail: {
        password: "hunter2",
        token: "abc123",
        text: "Authorization: Bearer supersecrettoken password=hunter2",
        note: "https://user:pass@example.com/path?token=abc&view=1",
      },
      screenshot: { id: "shot-1", width: 100, height: 50, dataUrl: "data:image/png;base64,AAAA", pixels: [1, 2, 3], regions: [{ sensitive: true }] },
    },
  ];
  const exported = buildAuditExport(records, { generatedAt: 1700000000000 });
  const json = exported.json;
  for (const secret of ["hunter2", "supersecrettoken", "abc123", "data:image/png;base64", "user:pass"]) {
    assert.equal(json.includes(secret), false, `JSON export leaked ${secret}`);
  }
  assert.ok(json.includes("[REDACTED]"));
  assert.equal(json.includes("dataUrl"), false);
  assert.equal(/(^|,)=cmd/m.test(exported.csv), false, "CSV formula must be neutralized");
  assert.ok(exported.csv.includes("'=cmd"));
  assert.equal(exported.metadata.redacted, true);
  assert.equal(exported.metadata.screenshotsRedacted, true);
  assert.equal(exported.records[0].screenshot.id, "shot-1");
  assert.equal(exported.records[0].screenshot.width, 100);

  const again = buildAuditExport(records, { generatedAt: 1700000000000 });
  assert.equal(again.json, json);
  assert.equal(again.csv, exported.csv);
  assert.equal(redactValue({ apiKey: "sk-123", nested: { cookie: "sid=1" } }).apiKey, "[REDACTED]");
  assert.equal(redactString("password=topsecret").includes("topsecret"), false);
  assert.equal(redactUrl("https://app.example.com/cb?token=xyz&ok=1").includes("xyz"), false);
  const exporter = createAuditExporter();
  assert.equal(exporter.toJson(records, { generatedAt: 1700000000000 }), json);
});

test("task analytics computes reliability metrics, percentiles, dashboard and recovers from corruption", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "analytics.json");
  const store = createTaskAnalyticsStore({ fs, path, filePath: file, now: () => 5000 });
  const tasks = [
    { id: "t1", surface: "browser", model: "cheap", durationMs: 1000, tokenCost: 0.01, success: true, verified: true, taskType: "navigate", at: 1 },
    { id: "t2", surface: "browser", model: "cheap", durationMs: 3000, tokenCost: 0.02, success: false, verified: false, unsafeAction: true, taskType: "navigate", at: 2 },
    { id: "t3", surface: "computer", model: "strong", durationMs: 2000, tokenCost: 0.05, success: true, verified: false, takeover: true, takeoverCompleted: true, recoveryAttempted: true, recoverySucceeded: true, taskType: "edit", at: 3 },
    { id: "t4", surface: "computer", model: "strong", durationMs: 4000, tokenCost: 0.06, success: true, verified: true, recoveryAttempted: true, recoverySucceeded: false, taskType: "edit", at: 4 },
  ];
  for (const task of tasks) store.recordTask(task);
  const summary = store.summary();
  assert.equal(summary.total, 4);
  assert.equal(summary.verifiedSuccess, 2);
  assert.equal(summary.successRate, 2 / 4);
  assert.equal(summary.unsafeActionCount, 1);
  assert.equal(summary.recoveryRate, 1 / 2);
  assert.equal(summary.latency.p50, 2000);
  assert.equal(summary.latency.p95, 4000);
  assert.equal(Math.round(summary.totalTokenCost * 100) / 100, 0.14);
  const dashboard = store.dashboard();
  assert.equal(dashboard.overall.total, 4);
  assert.equal(dashboard.bySurface.browser.total, 2);
  assert.equal(dashboard.bySurface.computer.total, 2);
  assert.equal(dashboard.byModel.strong.total, 2);
  assert.ok(dashboard.bySurfaceModel["browser/cheap"]);

  const reloaded = createTaskAnalyticsStore({ fs, path, filePath: file, now: () => 6000 });
  assert.equal(reloaded.summary().total, 4);

  fs.writeFileSync(file, "not json at all", "utf8");
  const recovered = createTaskAnalyticsStore({ fs, path, filePath: file, now: () => 7000 });
  assert.equal(recovered.getSnapshot().recoveredFromCorruption, true);
  assert.equal(recovered.summary().total, 0);
});

test("cost-aware model routing picks the cheapest eligible model and fails closed", () => {
  const catalog = [
    { id: "frontier-pricey", qualityTier: "frontier", inputCostPerToken: 0.00001, outputCostPerToken: 0.00003, capabilities: ["tools", "browser", "vision"], maxSensitivity: "restricted", available: true },
    { id: "mid-cheap", qualityTier: "high", inputCostPerToken: 0.000001, outputCostPerToken: 0.000002, capabilities: ["tools", "browser"], maxSensitivity: "internal", available: true },
    { id: "basic", qualityTier: "basic", inputCostPerToken: 0.0000001, outputCostPerToken: 0.0000001, capabilities: ["tools"], maxSensitivity: "public", available: true },
    { id: "offline", qualityTier: "high", inputCostPerToken: 0, outputCostPerToken: 0, capabilities: ["tools"], available: false },
    { id: "no-cost", qualityTier: "high" },
  ];
  const profile = { complexityTier: "high", estimatedInputTokens: 1000, estimatedOutputTokens: 500, sensitivity: "internal", requiredCapabilities: ["tools"], budgetUsd: 1 };
  const routed = routeModel(profile, catalog);
  assert.equal(routed.ok, true);
  assert.equal(routed.modelId, "mid-cheap");
  assert.ok(routed.estimatedCostUsd > 0);
  assert.ok(routed.estimatedCostUsd < 1);
  assert.ok(routed.rejected.some((item) => item.modelId === "basic"));
  assert.ok(routed.rejected.some((item) => item.modelId === "offline"));

  const budgetBlocked = routeModel({ ...profile, budgetUsd: 0.0000001 }, catalog);
  assert.equal(budgetBlocked.ok, false);
  assert.equal(budgetBlocked.selected, null);

  const sensitive = routeModel({ ...profile, sensitivity: "restricted" }, catalog);
  assert.equal(sensitive.ok, true);
  assert.equal(sensitive.modelId, "frontier-pricey");

  const vision = routeModel({ ...profile, requiredCapabilities: ["tools", "vision"] }, catalog);
  assert.equal(vision.ok, true);
  assert.equal(vision.modelId, "frontier-pricey");

  const impossible = routeModel({ ...profile, requiredCapabilities: ["tools", "computer"] }, catalog);
  assert.equal(impossible.ok, false);
  assert.equal(impossible.eligibleCount, 0);

  const invalid = routeModel({ complexityTier: "nonsense" }, catalog);
  assert.equal(invalid.ok, false);
  assert.equal(routeModel(profile, "not-an-array").ok, false);
});

test("Windows app profiles match processes/titles and fail closed for secure and sensitive apps", () => {
  const profiles = listWindowsAppProfiles();
  assert.ok(profiles.length >= 10);
  const excel = matchWindowsAppProfile({ processName: "C:\\Program Files\\Microsoft Office\\EXCEL.EXE", title: "Budget - Excel" });
  assert.equal(excel.matched, true);
  assert.equal(excel.profile.id, "excel");
  assert.equal(excel.matchedBy, "process+title");
  const titleOnly = matchWindowsAppProfile({ processName: "unknown.exe", title: "Inbox - Outlook" });
  assert.equal(titleOnly.profile.id, "outlook");
  const generic = matchWindowsAppProfile({ processName: "weird-tool.exe" });
  assert.equal(generic.matched, false);
  assert.equal(generic.profile.id, "generic-windows-app");

  const uac = evaluateWindowsProfile({ processName: "consent.exe", title: "User Account Control", action: "click" });
  assert.equal(uac.decision, "blocked");
  assert.equal(uac.requiresTakeover, true);
  const vault = evaluateWindowsProfile({ processName: "Bitwarden.exe", action: "type" });
  assert.equal(vault.decision, "takeover");
  assert.equal(vault.requiresTakeover, true);
  const allowed = evaluateWindowsProfile({ processName: "EXCEL.EXE", action: "read" });
  assert.equal(allowed.decision, "allow");
  const approved = evaluateWindowsProfile({ processName: "EXCEL.EXE", action: "delete" });
  assert.equal(approved.decision, "approval");
  assert.equal(approved.requiresApproval, true);
  assert.ok(approved.extension.hints.length > 0);
});

test("workflow recorder saves only successful workflows, redacts step parameters and renders a skill", () => {
  let clock = 100;
  const recorder = createWorkflowRecorder({ name: "Invoice download", surface: "browser", now: () => clock });
  recorder.record({ action: "navigate", risk: "low", params: { url: "https://app.example.com/invoices" }, expectedAnchors: [{ kind: "url", value: "app.example.com" }] });
  const typed = recorder.record({ action: "type", risk: "medium", params: { target: "#search", value: "secret-search", password: "hunter2" } });
  assert.equal(typed.params.value, "[REDACTED]");
  assert.equal(typed.params.password, "[REDACTED]");
  const click = recorder.record({ action: "click", risk: "medium", params: { target: "button.Download" }, expectedAnchors: [{ kind: "selector", value: "button.Download" }] });
  assert.equal(click.approval.required, false); // only high/restricted carry an approval checkpoint; policy still requires approval at replay
  recorder.markSuccess({ verified: true, method: "text", summary: "Invoice ready" });
  clock = 200;
  const finished = recorder.finish();
  assert.equal(finished.ok, true);
  assert.equal(finished.descriptor.successful, true);
  assert.equal(finished.descriptor.verified, true);
  assert.equal(finished.descriptor.steps.length, 3);
  const validation = validateWorkflowDescriptor(finished.descriptor);
  assert.equal(validation.valid, true, validation.errors.join("; "));
  assert.equal(JSON.stringify(finished.descriptor).includes("secret-search"), false);
  assert.equal(JSON.stringify(finished.descriptor).includes("hunter2"), false);
  const skill = renderWorkflowSkill(finished.descriptor);
  assert.ok(skill.startsWith("---\n"));
  assert.ok(skill.includes('surface: browser'));
  assert.ok(skill.includes("Re-observe"));
  assert.ok(skill.includes("Observe first"));
  assert.equal(skill.includes("hunter2"), false);
  assert.equal(recorder.serialize().includes("secret-search"), false);

  const failed = createWorkflowRecorder({ name: "Broken flow", surface: "computer", now: () => clock });
  failed.record({ action: "click", risk: "low", params: { target: "OK" } });
  failed.markFailure("boom");
  const failedResult = failed.finish();
  assert.equal(failedResult.ok, false);
  assert.equal(failedResult.descriptor, null);
  const storage = { text: "", write(value) { this.text = value; } };
  assert.equal(failed.save(storage).saved, false);
  assert.equal(storage.text, "");
});

test("workflow replay requires fresh observation at every step and re-checks anchors, targets, policy, approval and retries", async () => {
  const recorder = createWorkflowRecorder({ name: "Replay flow", surface: "browser", now: () => 10 });
  recorder.record({ action: "navigate", risk: "low", params: { target: "Search" }, expectedAnchors: [{ kind: "url", value: "app.example.com" }] });
  recorder.record({ action: "click", risk: "low", params: { target: "#submit" }, expectedAnchors: [{ kind: "selector", value: "#submit" }] });
  recorder.markSuccess({ verified: true });
  const descriptor = recorder.finish().descriptor;

  // Happy path: two fresh observations with distinct ids, one per step.
  let observeCalls = 0;
  const observed = [];
  const result = await replayWorkflow(descriptor, {
    observe: async () => {
      observeCalls += 1;
      const observation = { id: `obs-${observeCalls}`, url: "https://app.example.com/search", origin: "https://app.example.com", targets: [{ ref: "#submit", name: "Search", visible: true, enabled: true }], text: "Search" };
      observed.push(observation.id);
      return observation;
    },
    act: async ({ observationId }) => ({ ok: true, verified: true, summary: `done ${observationId}` }),
  }, { now: () => 50 });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.stepsCompleted, 2);
  assert.equal(observeCalls, 2);
  assert.deepEqual(result.receipts.map((r) => r.observationId), ["obs-1", "obs-2"]);

  // Missing observation id fails closed.
  const missingId = await replayWorkflow(descriptor, {
    observe: async () => ({ url: "https://app.example.com" }),
    act: async () => true,
  });
  assert.equal(missingId.ok, false);
  assert.equal(missingId.status, "observation_id_missing");

  // Anchor mismatch blocks before acting.
  let acted = 0;
  const mismatch = await replayWorkflow(descriptor, {
    observe: async () => ({ id: "o1", url: "https://other.example.com", origin: "https://other.example.com", targets: [{ ref: "#submit" }] }),
    act: async () => { acted += 1; return true; },
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, "anchor_mismatch");
  assert.equal(acted, 0);

  // Stale target in the fresh observation blocks.
  const stale = await replayWorkflow(descriptor, {
    observe: async () => ({ id: "o1", url: "https://app.example.com", origin: "https://app.example.com", targets: [{ ref: "#submit", stale: true }] }),
    act: async () => true,
  });
  assert.equal(stale.ok, false);
  assert.ok(["stale_target", "target_missing"].includes(stale.status));
  assert.equal(stale.receipts.at(-1).status, "refused");

  // High-risk step requires live approval; denial blocks, grant allows.
  const highRecorder = createWorkflowRecorder({ name: "Send mail", surface: "browser", now: () => 20 });
  highRecorder.record({ action: "click", risk: "high", params: { target: "#send" }, expectedAnchors: [{ kind: "url", value: "mail.example.com" }] });
  highRecorder.markSuccess({ verified: true });
  const highDescriptor = highRecorder.finish().descriptor;
  let approvalAsked = 0;
  const denied = await replayWorkflow(highDescriptor, {
    observe: async () => ({ id: "o1", url: "https://mail.example.com", origin: "https://mail.example.com", targets: [{ ref: "#send" }] }),
    approve: async () => { approvalAsked += 1; return false; },
    act: async () => true,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, "approval_denied");
  assert.equal(approvalAsked, 1);
  let actedAfterApproval = 0;
  const granted = await replayWorkflow(highDescriptor, {
    observe: async () => ({ id: "o1", url: "https://mail.example.com", origin: "https://mail.example.com", targets: [{ ref: "#send" }] }),
    approve: async () => true,
    act: async () => { actedAfterApproval += 1; return { ok: true, verified: true }; },
  });
  assert.equal(granted.ok, true);
  assert.equal(actedAfterApproval, 1);

  // Safe low-risk click retries once with a fresh observation; consequential steps never retry.
  let clickAttempts = 0;
  const retried = await replayWorkflow(descriptor, {
    observe: async ({ stepIndex, attempt }) => ({ id: `o-${stepIndex}-${attempt}`, url: "https://app.example.com", origin: "https://app.example.com", targets: [{ ref: "#submit", name: "Search" }], text: "Search" }),
    act: async ({ stepIndex }) => {
      if (stepIndex === 1 && clickAttempts++ === 0) return { ok: false, retryable: true, reason: "transient" };
      return { ok: true, verified: true };
    },
  }, { maxRetries: 2 });
  assert.equal(retried.ok, true, retried.reason || retried.status);
  assert.ok(retried.receipts.some((receipt) => receipt.status === "retrying"));
  assert.equal(clickAttempts, 2);

  const sendRecorder = createWorkflowRecorder({ name: "Submit", surface: "browser", now: () => 30 });
  sendRecorder.record({ action: "submit", risk: "low", params: { target: "#submit" } });
  sendRecorder.markSuccess({ verified: true });
  const sendDescriptor = sendRecorder.finish().descriptor;
  let sendAttempts = 0;
  const noRetry = await replayWorkflow(sendDescriptor, {
    observe: async () => ({ id: "o1", url: "https://app.example.com", origin: "https://app.example.com", targets: [{ ref: "#submit" }] }),
    act: async () => { sendAttempts += 1; return { ok: false, retryable: true, reason: "network" }; },
  }, { maxRetries: 3 });
  assert.equal(noRetry.ok, false);
  assert.equal(sendAttempts, 1);
  assert.equal(noRetry.receipts.at(-1).willRetry, false);

  assert.equal(matchAnchors({ url: "https://app.example.com/x", title: "App" }, [{ kind: "url", value: "app.example.com" }, { kind: "title", value: "app" }]).ok, true);
  assert.equal(matchAnchors({ url: "https://other.example.com" }, [{ kind: "url", value: "app.example.com" }]).ok, false);
});

test("remote control is disabled by default, pairs with one-time code, binds approvals and revokes tokens", async () => {
  let clock = 1000;
  const remote = createRemoteControl({ now: () => clock });
  assert.equal(remote.requestPairing().ok, false);
  assert.equal((await remote.invoke({ action: "anything" })).code, "remote_disabled");

  remote.setEnabled(true);
  const pairing = remote.requestPairing({ label: "Laptop" });
  assert.equal(pairing.ok, true);
  assert.match(pairing.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(remote.completePairing({ code: "WRONG-CODE" }).ok, false);
  const paired = remote.completePairing({ code: pairing.code.toLowerCase(), deviceName: "QA Laptop", platform: "win32" });
  assert.equal(paired.ok, true);
  assert.ok(paired.token.length > 20);
  assert.equal(remote.completePairing({ code: pairing.code }).ok, false, "pairing code is single use");
  assert.equal(JSON.stringify(remote.snapshot()).includes(paired.token), false);
  assert.equal(JSON.stringify(remote.snapshot()).includes("tokenHash"), false);
  assert.equal(remote.authenticate({ token: paired.token })?.name, "QA Laptop");
  assert.equal(remote.authenticate({ token: "bad-token-value-that-is-long-enough" }), null);

  let runs = 0;
  remote.registerHandler("computer.type", async (params) => ({ typed: params.text, runs: ++runs }), { risk: "high" });
  remote.registerHandler("health", async () => ({ up: true }), { risk: "readOnly" });
  assert.equal((await remote.invoke({ token: paired.token, action: "health" })).ok, true);
  assert.equal((await remote.invoke({ action: "health" })).status, 401);

  const first = await remote.invoke({ token: paired.token, action: "computer.type", params: { text: "hello" } });
  assert.equal(first.ok, false);
  assert.equal(first.status, 428);
  assert.equal(first.code, "approval_required");
  assert.ok(first.approvalToken);
  assert.equal(runs, 0);

  // Token is bound to the exact params fingerprint.
  const wrongParams = await remote.invoke({ token: paired.token, action: "computer.type", params: { text: "other" }, approvalToken: first.approvalToken });
  assert.equal(wrongParams.ok, false);
  assert.equal(wrongParams.code, "approval_required");

  const helloAgain = await remote.invoke({ token: paired.token, action: "computer.type", params: { text: "hello" }, approvalToken: wrongParams.approvalToken });
  assert.equal(helloAgain.ok, false);
  assert.equal(helloAgain.code, "approval_required");
  const approved = await remote.invoke({ token: paired.token, action: "computer.type", params: { text: "hello" }, approvalToken: helloAgain.approvalToken });
  assert.equal(approved.ok, true, approved.code || approved.message);
  assert.equal(approved.status, 200);
  assert.equal(runs, 1);

  const replay = await remote.invoke({ token: paired.token, action: "computer.type", params: { text: "hello" }, approvalToken: helloAgain.approvalToken });
  assert.equal(replay.ok, false, "approval tokens are single use");
  assert.equal(replay.code, "approval_required");

  assert.equal((await remote.invoke({ token: paired.token, action: "not.registered" })).code, "action_not_allowed");
  assert.equal((await remote.invoke({ token: "bad-token-value-that-is-long-enough", action: "health" })).status, 401);

  assert.equal(remote.revokeDevice({ deviceId: paired.device.id }), true);
  assert.equal((await remote.invoke({ token: paired.token, action: "health" })).status, 401);
  assert.equal(JSON.stringify(remote.audit).includes(paired.token), false);
  assert.ok(remote.audit.some((entry) => entry.code === "unauthorized"));
});

test("remote control honours policy and its HTTP handler rejects malformed/unauthenticated traffic", async () => {
  const policy = { approvalLevel: "strict", browser: { enabled: true }, computer: { enabled: true, allowApps: ["notepad.exe"], denyApps: [] } };
  const store = createWorkspacePolicyStore({});
  store.setDefaultPolicy(policy);
  const remote = createRemoteControl({ enabled: true, policyStore: store });
  const pairing = remote.requestPairing();
  const paired = remote.completePairing({ code: pairing.code });
  remote.registerHandler("notepad.click", async () => ({ clicked: true }), { risk: "low" });
  const denied = await remote.invoke({ token: paired.token, action: "notepad.click", params: { app: "cmd.exe" } });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "app_not_allowed");

  const handler = createRemoteHttpHandler({ control: remote });
  const call = async (method, url, body, headers = {}) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = headers;
    req.socket = { remoteAddress: "127.0.0.1" };
    const res = { status: 0, headers: null, body: null, writeHead(status, h) { this.status = status; this.headers = h; }, end(text) { this.body = text; } };
    const running = handler(req, res);
    if (body !== undefined) req.emit("data", Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
    req.emit("end");
    await running;
    return { status: res.status, headers: res.headers, json: res.body ? JSON.parse(res.body) : null };
  };
  assert.equal((await call("GET", "/health")).json.enabled, true);
  assert.equal((await call("POST", "/invoke", { action: "notepad.click", params: { app: "cmd.exe" } }, { authorization: `Bearer ${paired.token}` })).status, 403);
  assert.equal((await call("POST", "/invoke", { action: "notepad.click", params: { app: "notepad.exe" } }, { authorization: `Bearer ${paired.token}` })).status, 428);
  assert.equal((await call("POST", "/invoke", "{broken", { authorization: `Bearer ${paired.token}` })).json.code, "invalid_json");
  assert.equal((await call("POST", "/invoke", { action: "notepad.click" })).status, 401);
  assert.equal((await call("GET", "/unknown")).status, 404);
});

test("agentic service integrates policy, activity, analytics, workflows, audit, routing, profiles and remote control", async (t) => {
  const dir = tempDir(t, "agentic-service-");
  let clock = 1000;
  let observeCount = 0;
  const service = createAgenticService({
    userDataDir: dir,
    now: () => clock,
    getPreviewStates: () => [{
      sessionId: "s1",
      state: {
        activeTabId: "tab-1",
        actionReceipts: [{
          id: "receipt-1",
          at: 900,
          kind: "click",
          action: "click",
          summary: "Clicked Submit on ?token=secret123",
          afterUrl: "https://example.com/done?token=abc",
          verified: true,
          target: "Submit",
          durationMs: 120,
        }],
        takeover: { id: "tk-1", createdAt: 950, status: "waiting_user", reason: "Login required", url: "https://example.com/login", automatic: true },
      },
    }],
    replayAdapters: {
      browser: {
        observe: async ({ stepIndex, attempt }) => {
          observeCount += 1;
          return { id: `obs-${stepIndex}-${attempt}-${observeCount}`, url: "https://example.com/form", origin: "https://example.com", targets: [{ ref: "#name" }], text: "Form" };
        },
        act: async () => ({ ok: true, verified: true }),
      },
    },
  });
  t.after(() => service.dispose());

  const snapshot = service.handle("agentic-snapshot", {});
  assert.ok(snapshot.activity.events.some((event) => event.id === "receipt-1"));
  assert.ok(snapshot.activity.events.some((event) => event.kind === "takeover" && event.status === "waiting_user"));
  assert.equal(snapshot.activity.counts.browser >= 2, true);
  assert.ok(snapshot.windowsProfiles.length > 0);
  assert.equal(JSON.stringify(snapshot).includes("secret123"), false);
  assert.equal(JSON.stringify(snapshot).includes("https://example.com/done?token=abc"), false);

  // Workspace policy through desktop boundary.
  assert.equal(service.handle("agentic-policy-set-default", {
    policy: { approvalLevel: "standard", browser: { enabled: true, allowOrigins: ["https://example.com"] }, computer: { enabled: true } },
  }).ok, true);
  assert.equal(service.handle("agentic-policy-evaluate", { action: { surface: "browser", type: "hover", origin: "https://example.com" } }).decision, "allow");
  assert.equal(service.handle("agentic-policy-evaluate", { action: { surface: "browser", type: "navigate", origin: "https://example.com" } }).decision, "approval");
  assert.equal(service.handle("agentic-policy-evaluate", { action: { surface: "browser", type: "navigate", origin: "https://evil.example.com" } }).decision, "deny");

  // Workflow recording + skill export + replay with adapter.
  const started = service.handle("agentic-workflow-record-start", { name: "Fill form", surface: "browser" });
  assert.equal(started.ok, true);
  const step = service.handle("agentic-workflow-record-step", {
    id: started.id,
    step: { action: "click", risk: "low", params: { target: "#name", value: "secret-value" }, expectedAnchors: [{ kind: "url", value: "example.com" }] },
  });
  assert.equal(step.ok, true);
  assert.equal(step.step.params.value, "[REDACTED]");
  assert.equal(service.handle("agentic-workflow-record-success", { id: started.id, verification: { verified: true } }).ok, true);
  clock = 1500;
  const finished = service.handle("agentic-workflow-record-finish", { id: started.id });
  assert.equal(finished.ok, true);
  assert.ok(fs.existsSync(finished.file));
  assert.ok(fs.existsSync(finished.skillFile));
  assert.ok(finished.skill.includes("Re-observe"));
  assert.equal(fs.readFileSync(finished.file, "utf8").includes("secret-value"), false);
  const list = service.handle("agentic-workflow-list", {});
  assert.equal(list.workflows.length, 1);
  assert.equal(list.workflows[0].hasSkill, true);
  const got = service.handle("agentic-workflow-get", { id: finished.descriptor.id });
  assert.equal(got.ok, true);
  assert.equal(got.descriptor.steps.length, 1);

  const replayed = await service.handle("agentic-workflow-replay", { id: finished.descriptor.id, adapter: "browser", maxRetries: 1 });
  assert.equal(replayed.ok, true, replayed.reason || replayed.status || "replay failed");
  assert.equal(observeCount, 1);
  const missingAdapter = service.handle("agentic-workflow-replay", { id: finished.descriptor.id, adapter: "nope" });
  assert.equal(missingAdapter.ok, false);
  assert.equal(missingAdapter.status, "adapter_unavailable");

  // Analytics from workflow events + explicit task.
  service.handle("agentic-analytics-record", { task: { id: "manual-1", surface: "computer", model: "cheap", success: true, verified: true, durationMs: 1000, tokenCost: 0.001 } });
  const analytics = service.handle("agentic-analytics-get", {});
  assert.ok(analytics.metrics.total >= 2);
  assert.ok(analytics.dashboard.bySurface);
  assert.ok(analytics.metrics.successRate > 0);

  // Audit export from the merged activity center is redacted.
  const csv = service.handle("agentic-audit-export", { format: "csv" });
  assert.equal(csv.ok, true);
  assert.equal(csv.format, "csv");
  assert.ok(csv.content.startsWith("id,time,surface,action,outcome"));
  assert.equal(csv.content.includes("secret123"), false);
  assert.equal(csv.content.includes("token=abc"), false);
  const json = service.handle("agentic-audit-export", { format: "json" });
  assert.equal(JSON.parse(json.content).metadata.redacted, true);
  assert.equal(JSON.parse(json.content).records.some((record) => record.action === "takeover"), true);

  // Routing, Windows profiles, remote control through the facade.
  assert.equal(service.handle("agentic-route-model", {
    profile: { complexityTier: "basic", estimatedInputTokens: 10, estimatedOutputTokens: 10, sensitivity: "public", requiredCapabilities: ["tools"] },
    catalog: [{ id: "m1", qualityTier: "basic", inputCostPerToken: 0.000001, outputCostPerToken: 0.000001, capabilities: ["tools"] }],
  }).modelId, "m1");
  assert.equal(service.handle("agentic-windows-profile-evaluate", { processName: "consent.exe", action: "click" }).evaluation.decision, "blocked");
  assert.equal(service.handle("remote-control-set-enabled", { enabled: true }).enabled, true);
  const pair = service.handle("remote-control-pair", { label: "Phone" });
  assert.equal(pair.ok, true);
  const completed = service.handle("remote-control-complete-pairing", { code: pair.code, deviceName: "Phone" });
  assert.equal(completed.ok, true);
  assert.equal(service.handle("remote-control-snapshot", {}).devices.length, 1);
  assert.equal(service.handle("remote-control-revoke", { deviceId: completed.device.id }).snapshot.devices.length, 0);
  assert.equal(service.handle("activity-center-snapshot", { filters: { surface: "browser" } }).events.every((event) => event.surface === "browser"), true);

  // Deleting the workflow removes both descriptor and skill.
  assert.equal(service.handle("agentic-workflow-delete", { id: finished.descriptor.id }).removed, true);
  assert.equal(service.handle("agentic-workflow-list", {}).workflows.length, 0);
  assert.throws(() => service.handle("does-not-exist", {}), /Unknown operation/);
});
