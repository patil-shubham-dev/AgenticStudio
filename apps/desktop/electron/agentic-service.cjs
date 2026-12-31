"use strict";

// Integration facade for the enterprise P2 capabilities: workspace policy,
// redacted audit export, task analytics, cost-aware model routing, workflow
// recording + skill export + re-observed replay, Windows app profiles, remote
// Windows control and the unified Browser/Computer activity center.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const { createWorkspacePolicyStore, defaultPolicy } = require("./workspace-policy.cjs");
const { buildAuditExport, redactString } = require("./audit-export.cjs");
const { createTaskAnalyticsStore } = require("./task-analytics.cjs");
const { routeModel } = require("./model-routing.cjs");
const {
  createWorkflowRecorder,
  parseWorkflow,
  renderWorkflowSkill,
  validateWorkflowDescriptor,
  serializeWorkflow,
} = require("./workflows/workflow-recorder.cjs");
const { replayWorkflow } = require("./workflows/workflow-replay.cjs");
const {
  createActivityCenterStore,
  activityEventsFromPreviewState,
  normalizeActivityEvent,
} = require("./activity-center-store.cjs");
const {
  listWindowsAppProfiles,
  evaluateWindowsProfile,
  matchWindowsAppProfile,
} = require("./windows-app-profiles.cjs");
const { createRemoteControl, createRemoteHttpHandler } = require("./remote-control.cjs");

const WORKFLOW_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;
const MAX_ACTIVE_RECORDINGS = 16;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function safeWorkflowId(value) {
  const id = String(value ?? "");
  if (!WORKFLOW_ID_RE.test(id) || id === "." || id === "..") return null;
  return id;
}

function slugify(value) {
  const slug = String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return slug || "workflow";
}

function activityToAuditRecord(event) {
  return {
    id: event.id,
    time: event.at,
    surface: event.surface === "browser" || event.surface === "computer" ? event.surface : "computer",
    action: event.kind,
    outcome: event.status === "completed" ? "success" : event.status === "failed" ? "failure" : event.status === "blocked" || event.status === "denied" ? "blocked" : event.status,
    risk: event.risk,
    approval: event.approval,
    verified: event.verified === true,
    durationMs: event.durationMs,
    target: event.target,
    url: event.url,
    app: event.app,
    reason: event.reason,
    sessionId: event.sessionId,
    tabId: event.tabId,
    screenshotId: event.screenshotId,
  };
}

function createAgenticService(options = {}) {
  const userDataDir = options.userDataDir;
  if (typeof userDataDir !== "string" || !userDataDir) throw new Error("createAgenticService requires userDataDir");
  const baseDir = path.join(userDataDir, "agentic");
  const workflowsDir = path.join(baseDir, "workflows");
  const skillsDir = path.join(baseDir, "skills");
  ensureDir(baseDir);
  ensureDir(workflowsDir);
  ensureDir(skillsDir);
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const getPreviewStates = typeof options.getPreviewStates === "function" ? options.getPreviewStates : () => [];

  const workspacePolicy = createWorkspacePolicyStore({
    fs, path, filePath: path.join(baseDir, "policy.json"), now,
  });
  const analytics = createTaskAnalyticsStore({
    fs, path, filePath: path.join(baseDir, "analytics.json"), now,
  });
  const activityCenter = createActivityCenterStore({ now });
  const remote = createRemoteControl({ enabled: false, policyStore: workspacePolicy, now });
  const activeRecordings = new Map();
  const remoteHttpHandler = createRemoteHttpHandler({ control: remote, now });

  // Safe read-only remote handlers; consequential handlers are injected by the host.
  remote.registerHandler("health", async () => ({
    ok: true, enabled: remote.isEnabled(), platform: process.platform, time: now(),
  }), { risk: "readOnly", description: "Report remote control availability." });
  remote.registerHandler("activity.snapshot", async (params) => ({
    ok: true, snapshot: activityCenter.snapshot({ limit: Number.isInteger(params.limit) ? params.limit : 50 }),
  }), { risk: "readOnly", description: "Read the unified activity center snapshot." });
  remote.registerHandler("policy.evaluate", async (params) => ({
    ok: true, evaluation: workspacePolicy.evaluate("default", params.action),
  }), { risk: "readOnly", description: "Evaluate a Browser/Computer action against workspace policy." });
  if (options.remoteHandlers && typeof options.remoteHandlers === "object") {
    for (const [action, entry] of Object.entries(options.remoteHandlers)) {
      if (!entry || typeof entry !== "object") continue;
      try { remote.registerHandler(action, entry.handler, entry.meta || {}); } catch { /* ignore bad handler */ }
    }
  }

  function ingestPreviewStates() {
    let added = 0;
    for (const item of getPreviewStates()) {
      if (!item || typeof item.sessionId !== "string") continue;
      for (const event of activityEventsFromPreviewState(item.sessionId, item.state)) {
        activityCenter.record(event);
        added += 1;
      }
    }
    return added;
  }

  function workflowFilePath(id) {
    const safe = safeWorkflowId(id);
    if (!safe) return null;
    return path.join(workflowsDir, `${safe}.json`);
  }

  function skillFilePath(id) {
    const safe = safeWorkflowId(id);
    if (!safe) return null;
    return path.join(skillsDir, `${safe}.SKILL.md`);
  }

  function saveWorkflow(descriptor) {
    const validation = validateWorkflowDescriptor(descriptor);
    if (!validation.valid) throw new Error(`invalid workflow descriptor: ${validation.errors.join("; ")}`);
    const file = workflowFilePath(descriptor.id);
    if (!file) throw new Error("workflow id contains unsupported characters");
    const json = serializeWorkflow(descriptor);
    const skill = renderWorkflowSkill(descriptor);
    const skillFile = skillFilePath(descriptor.id);
    fs.writeFileSync(file, json, { encoding: "utf8", mode: 0o600 });
    fs.writeFileSync(skillFile, skill, { encoding: "utf8", mode: 0o600 });
    return { file, skillFile, json, skill };
  }

  function loadWorkflow(id) {
    const file = workflowFilePath(id);
    if (!file || !fs.existsSync(file)) return null;
    try {
      const descriptor = parseWorkflow(fs.readFileSync(file, "utf8"));
      return { descriptor, file, skillFile: skillFilePath(id) };
    } catch {
      return null;
    }
  }

  function listWorkflows() {
    const out = [];
    let names = [];
    try { names = fs.readdirSync(workflowsDir); } catch { names = []; }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -5);
      const loaded = loadWorkflow(id);
      if (!loaded) continue;
      const { descriptor } = loaded;
      out.push({
        id: descriptor.id,
        name: descriptor.name,
        surface: descriptor.surface,
        description: descriptor.description,
        tags: descriptor.tags,
        createdAt: descriptor.createdAt,
        finishedAt: descriptor.finishedAt,
        verified: descriptor.verified,
        stepCount: descriptor.steps.length,
        hasSkill: fs.existsSync(skillFilePath(id)),
        skillFile: skillFilePath(id),
      });
    }
    return out.sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
  }

  function buildAudit(params = {}) {
    const format = params.format === "csv" ? "csv" : "json";
    if (Array.isArray(params.records)) {
      const built = buildAuditExport(params.records, { generatedAt: params.generatedAt });
      return {
        ok: true, format, recordCount: built.records.length, metadata: built.metadata,
        content: format === "csv" ? built.csv : built.json,
        fileName: `agentic-audit-${new Date(built.metadata.generatedAt ?? now()).toISOString().replace(/[:.]/g, "-")}.${format}`,
        records: built.records,
      };
    }
    ingestPreviewStates();
    const filters = params.filters && typeof params.filters === "object" ? { surface: params.filters.surface, status: params.filters.status, sessionId: params.filters.sessionId, query: params.filters.query } : {};
    const events = activityCenter.list({ ...filters, limit: Number.isInteger(params.limit) ? params.limit : 5000 });
    const records = events.map(activityToAuditRecord);
    const built = buildAuditExport(records, { generatedAt: now() });
    return {
      ok: true, format, recordCount: built.records.length, metadata: built.metadata,
      content: format === "csv" ? built.csv : built.json,
      fileName: `agentic-audit-${new Date(built.metadata.generatedAt ?? now()).toISOString().replace(/[:.]/g, "-")}.${format}`,
      records: built.records,
    };
  }

  function snapshot() {
    ingestPreviewStates();
    return {
      policy: workspacePolicy.getSnapshot(),
      analytics: {
        summary: analytics.summary(),
        dashboard: analytics.dashboard(),
        size: analytics.size,
        eventCount: analytics.eventCount,
        recoveredFromCorruption: analytics.getSnapshot().recoveredFromCorruption,
        lastError: analytics.getSnapshot().lastError,
      },
      activity: activityCenter.snapshot({ limit: 100 }),
      workflows: listWorkflows(),
      remote: remote.snapshot(),
      windowsProfiles: listWindowsAppProfiles(),
      agents: {
        activityCenterVersion: activityCenter.snapshot({ limit: 0 }).schemaVersion,
        workflowSchemaVersion: 1,
      },
    };
  }

  function startRecording(params = {}) {
    if (activeRecordings.size >= MAX_ACTIVE_RECORDINGS) return { ok: false, error: "too_many_active_recordings" };
    try {
      const recorder = createWorkflowRecorder({
        name: params.name, surface: params.surface, description: params.description,
        id: params.id, tags: params.tags, now,
      });
      activeRecordings.set(recorder.id, recorder);
      return { ok: true, id: recorder.id, state: recorder.state };
    } catch (error) {
      return { ok: false, error: redactString(String(error?.message || error), 200) };
    }
  }

  function recordingStep(params = {}) {
    const recorder = activeRecordings.get(String(params.id ?? ""));
    if (!recorder) return { ok: false, error: "unknown_recording" };
    try {
      const step = recorder.record(params.step);
      return { ok: true, id: recorder.id, step, stepCount: recorder.stepCount };
    } catch (error) {
      return { ok: false, error: redactString(String(error?.message || error), 200) };
    }
  }

  function finishRecording(params = {}) {
    const recorder = activeRecordings.get(String(params.id ?? ""));
    if (!recorder) return { ok: false, error: "unknown_recording" };
    const outcome = recorder.finish(params.result);
    if (!outcome.ok || !outcome.descriptor) {
      activeRecordings.delete(recorder.id);
      return { ok: false, reason: outcome.reason || "workflow was not successful" };
    }
    const saved = saveWorkflow(outcome.descriptor);
    activeRecordings.delete(recorder.id);
    analytics.recordTask({
      id: outcome.descriptor.id,
      surface: outcome.descriptor.surface,
      taskType: "workflow",
      success: true,
      verified: outcome.descriptor.verified === true,
      durationMs: Math.max(0, (outcome.descriptor.finishedAt ?? now()) - (outcome.descriptor.createdAt ?? now())),
      at: outcome.descriptor.finishedAt ?? now(),
    });
    activityCenter.record({
      surface: outcome.descriptor.surface,
      kind: "workflow_recorded",
      status: "completed",
      summary: `Recorded workflow ${outcome.descriptor.name}`,
      workflowId: outcome.descriptor.id,
      verified: outcome.descriptor.verified === true,
      risk: "low",
    });
    return { ok: true, descriptor: outcome.descriptor, skill: saved.skill, file: saved.file, skillFile: saved.skillFile };
  }

  function replayDescriptor(descriptorOrId, implementation, replayOptions = {}) {
    let descriptor = descriptorOrId;
    if (typeof descriptorOrId === "string") {
      const loaded = loadWorkflow(descriptorOrId);
      if (!loaded) return { ok: false, status: "workflow_not_found", reason: "workflow was not found", receipts: [], stepsCompleted: 0 };
      descriptor = loaded.descriptor;
    }
    const result = replayWorkflow(descriptor, implementation, { ...replayOptions, now });
    const surface = descriptor && (descriptor.surface === "browser" || descriptor.surface === "computer") ? descriptor.surface : "computer";
    for (const receipt of result.receipts || []) {
      activityCenter.record({
        surface,
        kind: `workflow_${receipt.action || "step"}`,
        status: receipt.outcome === "success" ? "completed" : receipt.outcome === "blocked" || receipt.outcome === "denied" ? "blocked" : "failed",
        summary: `Workflow ${descriptor?.name || "replay"} step ${(receipt.stepIndex ?? 0) + 1}`,
        workflowId: descriptor?.id,
        stepIndex: Number.isInteger(receipt.stepIndex) ? receipt.stepIndex : undefined,
        risk: receipt.risk,
        approval: receipt.approval && receipt.approval.granted === true ? "granted" : receipt.approval?.required ? "required" : "none",
        verified: receipt.verified === true,
        target: receipt.target ?? receipt.action?.targetLabel,
        reason: receipt.reason,
      });
    }
    if (descriptor && descriptor.id) {
      analytics.recordTask({
        id: `${descriptor.id}:${now()}`,
        surface,
        taskType: "workflow_replay",
        success: result.ok === true,
        verified: result.ok === true && (result.receipts || []).every((receipt) => receipt.verified !== false),
        durationMs: Math.max(0, (result.finishedAt ?? now()) - (result.startedAt ?? now())),
        at: result.finishedAt ?? now(),
      });
    }
    return result;
  }

  function deleteWorkflow(id) {
    const file = workflowFilePath(id);
    if (!file) return { ok: false, error: "invalid_workflow_id" };
    let removed = false;
    try { fs.rmSync(file); removed = true; } catch { /* missing */ }
    const skillFile = skillFilePath(id);
    try { fs.rmSync(skillFile); } catch { /* missing */ }
    return { ok: true, removed };
  }

  function handle(action, params = {}) {
    switch (action) {
      case "agentic-snapshot": return snapshot();
      case "agentic-policy-get": return workspacePolicy.getSnapshot();
      case "agentic-policy-set-default": return workspacePolicy.setDefaultPolicy(params.policy);
      case "agentic-policy-set-workspace": return workspacePolicy.setWorkspacePolicy(params.workspaceId, params.policy ?? null);
      case "agentic-policy-evaluate": return workspacePolicy.evaluate(params.workspaceId ?? "default", params.action);
      case "agentic-audit-export": return buildAudit(params);
      case "agentic-analytics-get": return analytics.getSnapshot();
      case "agentic-analytics-record": return analytics.recordTask(params.task ?? params);
      case "agentic-analytics-reset": analytics.reset(); return { ok: true };
      case "agentic-route-model": return routeModel(params.profile, params.catalog, params.options);
      case "agentic-workflow-record-start": return startRecording(params);
      case "agentic-workflow-record-step": return recordingStep(params);
      case "agentic-workflow-record-success": {
        const recorder = activeRecordings.get(String(params.id ?? ""));
        if (!recorder) return { ok: false, error: "unknown_recording" };
        try { return { ok: true, ...recorder.markSuccess(params.verification) }; }
        catch (error) { return { ok: false, error: redactString(String(error?.message || error), 200) }; }
      }
      case "agentic-workflow-record-failure": {
        const recorder = activeRecordings.get(String(params.id ?? ""));
        if (!recorder) return { ok: false, error: "unknown_recording" };
        try { return { ok: true, ...recorder.markFailure(params.reason) }; }
        catch (error) { return { ok: false, error: redactString(String(error?.message || error), 200) }; }
      }
      case "agentic-workflow-record-finish": return finishRecording(params);
      case "agentic-workflow-list": return { ok: true, workflows: listWorkflows() };
      case "agentic-workflow-get": {
        const loaded = loadWorkflow(params.id);
        if (!loaded) return { ok: false, error: "workflow_not_found" };
        let skill = null;
        try { skill = fs.readFileSync(loaded.skillFile, "utf8"); } catch { /* no skill */ }
        return { ok: true, descriptor: loaded.descriptor, skill };
      }
      case "agentic-workflow-delete": return deleteWorkflow(params.id);
      case "agentic-workflow-replay": {
        const adapter = params.adapter && options.replayAdapters ? options.replayAdapters[params.adapter] : null;
        if (!adapter || typeof adapter.observe !== "function" || typeof adapter.act !== "function") {
          return { ok: false, status: "adapter_unavailable", reason: "No runtime replay adapter is registered for this workflow." };
        }
        return replayDescriptor(params.id, adapter, { maxRetries: params.maxRetries, policy: params.policy });
      }
      case "agentic-windows-profiles": return { ok: true, profiles: listWindowsAppProfiles() };
      case "agentic-windows-profile-match": return { ok: true, match: (() => {
        const matched = matchWindowsAppProfile(params);
        return { matched: matched.matched, matchedBy: matched.matchedBy, profile: { ...matched.profile, titlePatterns: matched.profile.titlePatterns.map((re) => re.source) } };
      })() };
      case "agentic-windows-profile-evaluate": return { ok: true, evaluation: evaluateWindowsProfile(params) };
      case "activity-center-snapshot": {
        const added = ingestPreviewStates();
        return { ...activityCenter.snapshot(params.filters ?? params), ingested: added };
      }
      case "activity-center-record": {
        const event = activityCenter.record(params.event ?? params);
        return { ok: true, event };
      }
      case "activity-center-clear": return { ok: activityCenter.clear() };
      case "remote-control-snapshot": return remote.snapshot();
      case "remote-control-set-enabled": return { ok: true, enabled: remote.setEnabled(params.enabled === true), snapshot: remote.snapshot() };
      case "remote-control-pair": return remote.requestPairing(params);
      case "remote-control-complete-pairing": return remote.completePairing(params);
      case "remote-control-revoke": return { ok: remote.revokeDevice(params), snapshot: remote.snapshot() };
      case "remote-control-audit": return { ok: true, audit: remote.audit };
      default: throw new Error("Unknown operation.");
    }
  }

  function dispose() {
    activeRecordings.clear();
    remote.setEnabled(false);
  }

  return {
    handle,
    snapshot,
    buildAudit,
    ingestPreviewStates,
    replayWorkflow: replayDescriptor,
    saveWorkflow,
    loadWorkflow,
    listWorkflows,
    activityCenter,
    analytics,
    workspacePolicy,
    remote,
    remoteHttpHandler,
    get activityEvents() { return activityCenter.list(); },
    recordActivity(event) { return activityCenter.record(event); },
    recordTask(task) { return analytics.recordTask(task); },
    dispose,
  };
}

module.exports = {
  createAgenticService,
  activityToAuditRecord,
  normalizeActivityEvent,
  safeWorkflowId,
  slugify,
  parseWorkflow,
};
