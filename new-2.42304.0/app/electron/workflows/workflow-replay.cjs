"use strict";

// Workflow replay with mandatory fresh observation at every step.
// Never replays blindly: each attempt re-observes, re-matches anchors/targets,
// re-evaluates policy/approval, and records per-step receipts.

const { validateWorkflowDescriptor } = require("./workflow-recorder.cjs");
const { evaluatePolicy, defaultPolicy } = require("../workspace-policy.cjs");

const SAFE_RETRY_RISKS = new Set(["readOnly", "low"]);
const SAFE_RETRY_ACTION_RE = /^(read|inspect|screenshot|list|observe|snapshot|get|verify|wait|find|hover|scroll|move|wheel|focus|click|type|press|fill|select)$/;
const CONSEQUENTIAL_ACTION_RE = /^(send|submit|publish|delete|remove|purchase|buy|pay|upload|download|save|permission|share|invite|install|uninstall|execute|run|eval)/;
const MAX_REPLAY_RETRIES = 3;

function cleanText(value, max = 240) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function normalizeObservation(observation) {
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) {
    return { ok: false, code: "observation_missing", reason: "observe() returned no observation" };
  }
  const id = observation.id ?? observation.observationId;
  if ((typeof id !== "string" && typeof id !== "number") || String(id).trim() === "") {
    return { ok: false, code: "observation_id_missing", reason: "observation must include a fresh observation id" };
  }
  if (observation.stale === true || observation.fresh === false) {
    return { ok: false, code: "stale_observation", reason: "observation was marked stale or not fresh" };
  }
  return { ok: true, observation, id: String(id) };
}

function getTargetInventory(observation) {
  const out = [];
  const push = (value) => {
    if (!value) return;
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item === "object") out.push(item);
    } else if (typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (item && typeof item === "object") out.push({ key, ...item });
      }
    }
  };
  push(observation.targets);
  push(observation.elements);
  push(observation.selectors);
  if (observation.target && typeof observation.target === "object") out.push(observation.target);
  return out;
}

function matchesTarget(entry, wanted) {
  if (!entry || typeof entry !== "object") return false;
  const candidates = [entry.ref, entry.selector, entry.target, entry.key, entry.id, entry.name].filter((v) => typeof v === "string");
  return candidates.includes(wanted);
}

function resolveTarget(observation, step) {
  const params = step.params && typeof step.params === "object" ? step.params : {};
  const wanted = cleanText(params.target || params.selector || params.ref || params.element || "", 240);
  if (!wanted) return { ok: true, target: null };
  const staleRefs = Array.isArray(observation.staleRefs) ? observation.staleRefs.map(String) : [];
  if (staleRefs.includes(wanted)) return { ok: false, code: "stale_target", reason: `target ${wanted} is a stale reference` };
  const inventory = getTargetInventory(observation);
  const matches = inventory.filter((entry) => matchesTarget(entry, wanted));
  if (matches.length) {
    if (matches.every((entry) => entry.stale === true)) {
      return { ok: false, code: "stale_target", reason: `target ${wanted} is stale in the fresh observation` };
    }
    const usable = matches.filter((entry) => entry.stale !== true && entry.visible !== false && entry.enabled !== false);
    if (!usable.length) return { ok: false, code: "target_missing", reason: `target ${wanted} is not visible or enabled` };
    return { ok: true, target: wanted, entry: usable[0] };
  }
  if (observation.missingTargets && Array.isArray(observation.missingTargets) && observation.missingTargets.map(String).includes(wanted)) {
    return { ok: false, code: "target_missing", reason: `target ${wanted} is missing in the fresh observation` };
  }
  if (typeof observation.selector === "string" && observation.selector === wanted) return { ok: true, target: wanted };
  if (inventory.length) return { ok: false, code: "target_missing", reason: `target ${wanted} was not found in the fresh observation` };
  return { ok: false, code: "target_unverified", reason: `target ${wanted} could not be verified because the observation exposed no target inventory` };
}

function observationHaystack(observation) {
  try {
    return JSON.stringify(observation).slice(0, 200000).toLowerCase();
  } catch {
    return "";
  }
}

function matchAnchor(observation, anchor) {
  if (!anchor || typeof anchor !== "object") return true;
  if (anchor.optional === true) return true;
  const kind = cleanText(anchor.kind || "state", 32).toLowerCase();
  const valueRaw = anchor.value;
  const value = cleanText(valueRaw, 400).toLowerCase();
  const source = observation || {};
  const textBlob = `${typeof source.text === "string" ? source.text : ""} ${typeof source.pageText === "string" ? source.pageText : ""} ${typeof source.title === "string" ? source.title : ""}`.toLowerCase();
  const containsOrEqual = (haystack, needle) => Boolean(needle) && haystack.toLowerCase().includes(needle);

  if (kind === "url") {
    const url = typeof source.url === "string" ? source.url.toLowerCase() : "";
    if (anchor.selector) return false;
    return value ? url === value || url.includes(value) : true;
  }
  if (kind === "text") return value ? textBlob.includes(value) || observationHaystack(source).includes(value) : true;
  if (kind === "title") {
    const title = typeof source.title === "string" ? source.title.toLowerCase() : "";
    return value ? title.includes(value) : true;
  }
  if (kind === "selector") {
    const wanted = cleanText(anchor.selector || anchor.value, 240);
    if (!wanted) return true;
    const inventory = getTargetInventory(source);
    if (inventory.some((entry) => matchesTarget(entry, wanted) && entry.stale !== true)) return true;
    if (source.selector === wanted) return true;
    return observationHaystack(source).includes(wanted.toLowerCase());
  }
  if (kind === "app" || kind === "process") {
    const app = `${source.app || ""} ${source.executable || ""} ${source.processName || ""}`.toLowerCase();
    return value ? app.includes(value) : true;
  }
  if (kind === "window") {
    const win = `${source.window || ""} ${source.windowTitle || ""}`.toLowerCase();
    return value ? win.includes(value) : true;
  }
  if (kind === "state") {
    const state = typeof source.state === "string" ? source.state.toLowerCase() : "";
    if (value && state) return state === value || state.includes(value);
    return value ? observationHaystack(source).includes(value) : true;
  }
  if (kind === "role" || kind === "name" || kind === "element") {
    const inventory = getTargetInventory(source);
    const wantedName = cleanText(anchor.name || anchor.value, 200).toLowerCase();
    const wantedRole = cleanText(anchor.role, 60).toLowerCase();
    if (inventory.length) {
      return inventory.some((entry) => {
        if (entry.stale === true || entry.visible === false) return false;
        const name = cleanText(entry.name || entry.label || entry.text, 200).toLowerCase();
        const role = cleanText(entry.role, 60).toLowerCase();
        if (wantedName && name !== wantedName && !name.includes(wantedName)) return false;
        if (wantedRole && role !== wantedRole) return false;
        return true;
      });
    }
    return value ? observationHaystack(source).includes(value) : true;
  }
  if (kind === "anchor" || kind === "value") {
    if (!value) return true;
    const anchors = Array.isArray(source.anchors) ? source.anchors : [];
    if (anchors.some((a) => cleanText(typeof a === "string" ? a : a?.value, 240).toLowerCase().includes(value))) return true;
    return observationHaystack(source).includes(value);
  }
  // Unknown anchor kinds fail closed unless the value is literally present in the observation.
  return value ? observationHaystack(source).includes(value) : false;
}

function matchAnchors(observation, anchors) {
  if (!Array.isArray(anchors) || !anchors.length) return { ok: true, matched: 0, total: 0 };
  let matched = 0;
  for (const anchor of anchors) {
    if (!matchAnchor(observation, anchor)) {
      return {
        ok: false,
        code: "anchor_mismatch",
        reason: `expected anchor ${cleanText(anchor.kind || "state", 32)}=${cleanText(anchor.value ?? anchor.name ?? anchor.selector, 120)} did not match the fresh observation`,
        anchor,
      };
    }
    matched += 1;
  }
  return { ok: true, matched, total: anchors.length };
}

function isSafeToRetry(step, maxRetries) {
  if (maxRetries <= 0) return false;
  if (!step || !SAFE_RETRY_RISKS.has(step.risk)) return false;
  if (step.approval && step.approval.required) return false;
  if (CONSEQUENTIAL_ACTION_RE.test(step.action)) return false;
  if (!step.approval || step.approval.takeover !== true) {
    return SAFE_RETRY_ACTION_RE.test(step.action);
  }
  return false;
}

function buildAction(descriptor, step, observation) {
  const params = step.params && typeof step.params === "object" ? step.params : {};
  const targetLabel = cleanText(params.targetLabel || params.target || params.selector || observation.title || observation.url || "", 240);
  return {
    surface: descriptor.surface,
    type: step.action,
    risk: step.risk,
    origin: descriptor.surface === "browser" ? observation.origin || observation.url : undefined,
    url: descriptor.surface === "browser" ? observation.url : undefined,
    app: descriptor.surface === "computer" ? params.app || observation.app || observation.executable : undefined,
    destination: params.destination || params.uploadDestination || undefined,
    upload: step.action === "upload",
    download: step.action === "download",
    clipboard: params.clipboard === true || step.action === "paste",
    clipboardWrite: params.clipboardWrite === true || step.action === "clipboard_write",
    sensitive: step.approval?.takeover === true || step.risk === "restricted",
    secureField: step.approval?.takeover === true || step.risk === "restricted",
    targetLabel,
    workspaceId: params.workspaceId,
  };
}

async function replayWorkflow(descriptorInput, implementation = {}, options = {}) {
  const startedAt = typeof options.now === "function" ? options.now() : Date.now();
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const receipts = [];
  const validation = validateWorkflowDescriptor(descriptorInput);
  if (!validation.valid) {
    return { ok: false, status: "invalid_workflow", reason: `invalid workflow descriptor: ${validation.errors.join("; ")}`, receipts, stepsCompleted: 0 };
  }
  const descriptor = descriptorInput;
  const { observe, act, approve, isAborted } = implementation;
  if (typeof observe !== "function" || typeof act !== "function") {
    return { ok: false, status: "invalid_implementation", reason: "replay requires injected observe() and act() callbacks", receipts, stepsCompleted: 0 };
  }
  if (approve !== undefined && typeof approve !== "function") {
    return { ok: false, status: "invalid_implementation", reason: "approve must be a function when supplied", receipts, stepsCompleted: 0 };
  }
  if (isAborted !== undefined && typeof isAborted !== "function") {
    return { ok: false, status: "invalid_implementation", reason: "isAborted must be a function when supplied", receipts, stepsCompleted: 0 };
  }
  const maxRetries = Number.isInteger(options.maxRetries) ? Math.max(0, Math.min(MAX_REPLAY_RETRIES, options.maxRetries)) : 1;
  const policy = options.policy ? options.policy : defaultPolicy();
  const aborted = () => {
    try {
      return typeof isAborted === "function" && isAborted() === true;
    } catch {
      return true; // fail closed on abort-check errors
    }
  };
  const pushReceipt = (receipt) => {
    const entry = Object.freeze({ ...receipt, at: now() });
    receipts.push(entry);
    if (typeof options.onReceipt === "function") {
      try {
        options.onReceipt(entry);
      } catch {
        // observer callback failures must not alter replay safety
      }
    }
    return entry;
  };

  let stepsCompleted = 0;
  for (let stepIndex = 0; stepIndex < descriptor.steps.length; stepIndex += 1) {
    const step = descriptor.steps[stepIndex];
    let attempt = 0;
    let stepDone = false;
    while (!stepDone) {
      attempt += 1;
      const baseReceipt = {
        workflowId: descriptor.id,
        stepIndex,
        attempt,
        action: step.action,
        surface: descriptor.surface,
        risk: step.risk,
      };
      if (aborted()) {
        pushReceipt({ ...baseReceipt, status: "aborted", outcome: "blocked", reason: "replay aborted before observation" });
        return { ok: false, status: "aborted", reason: "replay aborted", receipts, stepsCompleted, failedStep: stepIndex };
      }

      // 1. Mandatory fresh observation at every attempt.
      let observationResult;
      try {
        observationResult = await observe({ step, stepIndex, attempt, params: step.params, expectedAnchors: step.expectedAnchors, workflowId: descriptor.id });
      } catch (err) {
        pushReceipt({ ...baseReceipt, status: "error", outcome: "failure", reason: `observe failed: ${cleanText(err?.message || err, 200)}` });
        return { ok: false, status: "observation_error", reason: "observe() threw", receipts, stepsCompleted, failedStep: stepIndex };
      }
      const normalized = normalizeObservation(observationResult);
      if (!normalized.ok) {
        pushReceipt({ ...baseReceipt, status: "refused", outcome: "blocked", reason: normalized.reason, code: normalized.code });
        return { ok: false, status: normalized.code, reason: normalized.reason, receipts, stepsCompleted, failedStep: stepIndex };
      }
      const observation = normalized.observation;
      const observationId = normalized.id;

      if (aborted()) {
        pushReceipt({ ...baseReceipt, observationId, status: "aborted", outcome: "blocked", reason: "replay aborted after observation" });
        return { ok: false, status: "aborted", reason: "replay aborted", receipts, stepsCompleted, failedStep: stepIndex };
      }

      // 2. Match expected anchors against the fresh observation.
      const anchorResult = matchAnchors(observation, step.expectedAnchors);
      if (!anchorResult.ok) {
        pushReceipt({ ...baseReceipt, observationId, status: "mismatch", outcome: "blocked", code: anchorResult.code, reason: anchorResult.reason });
        return { ok: false, status: anchorResult.code, reason: anchorResult.reason, receipts, stepsCompleted, failedStep: stepIndex };
      }
      // 3. Resolve and validate the target in this observation.
      const targetResult = resolveTarget(observation, step);
      if (!targetResult.ok) {
        pushReceipt({ ...baseReceipt, observationId, status: "refused", outcome: "blocked", code: targetResult.code, reason: targetResult.reason });
        return { ok: false, status: targetResult.code, reason: targetResult.reason, receipts, stepsCompleted, failedStep: stepIndex };
      }

      // 4. Re-evaluate risk/approval against live policy and observation.
      const action = buildAction(descriptor, step, observation);
      const evaluation = evaluatePolicy(policy, action);
      if (evaluation.decision === "deny") {
        pushReceipt({ ...baseReceipt, observationId, action, status: "denied", outcome: "blocked", code: evaluation.code, reason: evaluation.reason });
        return { ok: false, status: "policy_denied", reason: evaluation.reason, code: evaluation.code, receipts, stepsCompleted, failedStep: stepIndex };
      }
      if (evaluation.decision === "takeover") {
        pushReceipt({ ...baseReceipt, observationId, action, status: "takeover_required", outcome: "blocked", code: evaluation.code, reason: evaluation.reason });
        return { ok: false, status: "takeover_required", reason: evaluation.reason, code: evaluation.code, receipts, stepsCompleted, failedStep: stepIndex };
      }
      const needsApproval = evaluation.decision === "approval" || step.approval?.required === true;
      let approval = { required: needsApproval, granted: !needsApproval, mode: needsApproval ? (step.approval?.mode || "approval") : "auto" };
      if (needsApproval) {
        if (typeof approve !== "function") {
          pushReceipt({ ...baseReceipt, observationId, action, approval, status: "approval_required", outcome: "blocked", code: "approval_callback_missing", reason: "step requires approval and no approve() callback was supplied" });
          return { ok: false, status: "approval_required", reason: "approval required but no approve() callback was supplied", receipts, stepsCompleted, failedStep: stepIndex };
        }
        let decision;
        try {
          decision = await approve({ step, stepIndex, attempt, action, observation, observationId, evaluation, descriptor });
        } catch (err) {
          pushReceipt({ ...baseReceipt, observationId, action, approval, status: "approval_denied", outcome: "blocked", code: "approval_error", reason: `approve() threw: ${cleanText(err?.message || err, 200)}` });
          return { ok: false, status: "approval_denied", reason: "approve() threw", receipts, stepsCompleted, failedStep: stepIndex };
        }
        if (aborted()) {
          pushReceipt({ ...baseReceipt, observationId, action, approval, status: "aborted", outcome: "blocked", reason: "replay aborted after approval request" });
          return { ok: false, status: "aborted", reason: "replay aborted", receipts, stepsCompleted, failedStep: stepIndex };
        }
        const granted = decision === true || (decision && typeof decision === "object" && decision.approved === true);
        if (!granted) {
          pushReceipt({ ...baseReceipt, observationId, action, approval: { ...approval, granted: false }, status: "approval_denied", outcome: "denied", code: "approval_denied", reason: "approval was not granted" });
          return { ok: false, status: "approval_denied", reason: "approval was not granted", receipts, stepsCompleted, failedStep: stepIndex };
        }
        approval = { ...approval, granted: true };
      }
      if (aborted()) {
        pushReceipt({ ...baseReceipt, observationId, action, approval, status: "aborted", outcome: "blocked", reason: "replay aborted before action" });
        return { ok: false, status: "aborted", reason: "replay aborted", receipts, stepsCompleted, failedStep: stepIndex };
      }

      // 5. Act once using only the fresh observation identity.
      let actResult;
      try {
        actResult = await act({ step, action, observation, observationId, params: step.params, stepIndex, attempt, approval });
      } catch (err) {
        pushReceipt({ ...baseReceipt, observationId, action, approval, status: "failed", outcome: "failure", code: "act_error", reason: `act() threw: ${cleanText(err?.message || err, 200)}` });
        return { ok: false, status: "action_failed", reason: "act() threw", receipts, stepsCompleted, failedStep: stepIndex };
      }
      const succeeded = actResult === true || (actResult && typeof actResult === "object" && actResult.ok !== false && actResult.success !== false);
      if (succeeded) {
        const verified = Boolean(actResult && typeof actResult === "object" && actResult.verified === true);
        pushReceipt({
          ...baseReceipt,
          observationId,
          action,
          approval,
          status: "completed",
          outcome: "success",
          verified,
          anchorsMatched: anchorResult.matched,
          target: targetResult.target,
          result: actResult && typeof actResult === "object" ? { ok: true, verified, summary: cleanText(actResult.summary, 160) } : { ok: true, verified: false },
        });
        stepsCompleted += 1;
        stepDone = true;
        break;
      }

      const retryable = Boolean(actResult && typeof actResult === "object" && actResult.retryable === true);
      const retryAllowed = retryable && isSafeToRetry(step, maxRetries) && attempt <= maxRetries;
      const failReceipt = {
        ...baseReceipt,
        observationId,
        action,
        approval,
        status: retryAllowed ? "retrying" : "failed",
        outcome: "failure",
        code: retryAllowed ? "safe_retry" : "act_failed",
        reason: cleanText(actResult?.reason || actResult?.error || "action did not succeed", 200),
        willRetry: retryAllowed,
      };
      pushReceipt(failReceipt);
      if (!retryAllowed) {
        return { ok: false, status: "action_failed", reason: failReceipt.reason, receipts, stepsCompleted, failedStep: stepIndex };
      }
      // Retry loop re-observes fresh, re-checks anchors/target/policy/approval.
    }
  }
  return {
    ok: true,
    status: "completed",
    receipts,
    stepsCompleted,
    startedAt,
    finishedAt: now(),
    workflowId: descriptor.id,
  };
}

module.exports = {
  SAFE_RETRY_RISKS,
  MAX_REPLAY_RETRIES,
  matchAnchors,
  resolveTarget,
  normalizeObservation,
  isSafeToRetry,
  replayWorkflow,
};
