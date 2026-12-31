"use strict";

// Records successful Browser/Computer workflows into reusable, redacted skill descriptors.
// Only workflows explicitly marked successful produce a saveable descriptor.

const crypto = require("node:crypto");
const { redactValue, stableStringify, REDACTED } = require("../audit-export.cjs");

const WORKFLOW_SCHEMA_VERSION = 1;
const MAX_WORKFLOW_STEPS = 200;
const MAX_SERIALIZED_BYTES = 256 * 1024;
const MAX_ANCHORS_PER_STEP = 24;
const MAX_PARAM_TEXT = 500;
const SURFACES = new Set(["browser", "computer"]);
const RISKS = new Set(["readOnly", "low", "medium", "high", "restricted"]);
const APPROVAL_CHECKPOINT_RISKS = new Set(["high", "restricted"]);
const SECRET_PARAM_KEYS = /^(value|text|input|secret|password|passcode|otp|token|clipboard|clipboardText|cookie|authorization|apiKey|api_key)$/i;

function cleanText(value, max = 240) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function redactParams(params, { sensitive = false } = {}) {
  if (params === undefined || params === null) return {};
  const redacted = redactValue(params, { maxDepth: 5, maxItems: 60, maxKeys: 60, maxString: MAX_PARAM_TEXT });
  if (!redacted || typeof redacted !== "object" || Array.isArray(redacted)) {
    return sensitive ? { redacted: REDACTED } : {};
  }
  // Typed text/values can carry credentials, so free-form input parameters are
  // always redacted; sensitive steps redact the entire parameter object.
  if (sensitive) return { redacted: REDACTED };
  const out = { ...redacted };
  for (const key of Object.keys(out)) {
    if (SECRET_PARAM_KEYS.test(key) && typeof out[key] !== "boolean") out[key] = REDACTED;
  }
  return out;
}

function normalizeAnchors(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const raw of input.slice(0, MAX_ANCHORS_PER_STEP)) {
    if (raw === null || raw === undefined) continue;
    if (typeof raw === "string" || typeof raw === "number") {
      const value = cleanText(String(raw), 240);
      if (value) out.push({ kind: "text", value });
      continue;
    }
    if (typeof raw !== "object" || Array.isArray(raw)) continue;
    const kind = cleanText(raw.kind || raw.type || "state", 32).toLowerCase() || "state";
    const value = redactValue(raw.value !== undefined ? raw.value : raw.expected !== undefined ? raw.expected : raw.text !== undefined ? raw.text : "", { maxString: 300 });
    const anchor = { kind, value };
    if (raw.optional === true) anchor.optional = true;
    if (raw.role) anchor.role = cleanText(raw.role, 48);
    if (raw.name) anchor.name = cleanText(String(raw.name), 160);
    if (raw.url) anchor.url = redactValue(String(raw.url), { maxString: 300 });
    if (raw.selector) anchor.selector = cleanText(String(raw.selector), 240);
    if (raw.title) anchor.title = cleanText(String(raw.title), 160);
    if (raw.window) anchor.window = cleanText(String(raw.window), 160);
    if (raw.app) anchor.app = cleanText(String(raw.app), 120);
    out.push(anchor);
  }
  return out;
}

function normalizeStep(input, index) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("workflow step must be an object");
  }
  const action = cleanText(input.action || input.name || input.type, 64).toLowerCase();
  if (!action || !/^[a-z0-9_.:-]+$/.test(action)) throw new TypeError("workflow step requires a safe action name");
  const sensitive = input.sensitive === true || input.secureField === true;
  const requestedRisk = cleanText(input.risk, 24) || "medium";
  const risk = RISKS.has(requestedRisk) ? requestedRisk : "high";
  const approvalInput = input.approval;
  const approvalRequested = typeof approvalInput === "string"
    ? !["none", "auto", "automatic"].includes(approvalInput.toLowerCase())
    : Boolean(approvalInput && typeof approvalInput === "object" && (approvalInput.required === true || approvalInput.checkpoint === true));
  const riskRequiresApproval = APPROVAL_CHECKPOINT_RISKS.has(risk);
  const requiresApproval = approvalRequested || riskRequiresApproval;
  const approvalMode = typeof approvalInput === "string"
    ? cleanText(approvalInput, 32).toLowerCase()
    : cleanText(approvalInput?.mode || (requiresApproval ? "approval" : "auto"), 32).toLowerCase();
  const expectedAnchors = normalizeAnchors(input.expectedAnchors || input.expected || input.anchors || []);
  const step = {
    index,
    action,
    risk,
    params: redactParams(input.params || input.args || {}, { sensitive }),
    expectedAnchors,
    approval: {
      required: requiresApproval,
      checkpoint: requiresApproval,
      mode: approvalMode || (requiresApproval ? "approval" : "auto"),
      takeover: sensitive || risk === "restricted",
    },
  };
  const settleRaw = Number(input.settleMs ?? input.settle);
  if (Number.isFinite(settleRaw) && settleRaw >= 0) step.settleMs = Math.min(60000, Math.round(settleRaw));
  if (cleanText(input.description, 160)) step.description = cleanText(input.description, 160);
  return step;
}

function createWorkflowRecorder(options = {}) {
  const { name, surface, description, id, now = () => Date.now(), maxSteps, tags } = options;
  const safeName = cleanText(name, 120) || "recorded-workflow";
  const rawSurface = cleanText(surface, 24).toLowerCase();
  if (!SURFACES.has(rawSurface)) {
    throw new TypeError("workflow recorder requires surface 'browser' or 'computer'");
  }
  const effectiveMaxSteps = Number.isInteger(maxSteps) && maxSteps > 0 ? Math.min(maxSteps, MAX_WORKFLOW_STEPS) : MAX_WORKFLOW_STEPS;
  const startedAt = now();
  const workflowId = cleanText(id, 120) || `wf_${crypto.createHash("sha256").update(`${safeName}|${rawSurface}|${startedAt}|${Math.random()}`).digest("hex").slice(0, 16)}`;
  let steps = [];
  let state = "recording";
  let success = false;
  let failureReason = "";
  let finishedAt = null;
  let verification = null;
  let saveableDescriptor = null;

  function record(input) {
    if (state !== "recording") throw new Error("workflow recorder is not accepting steps");
    if (steps.length >= effectiveMaxSteps) throw new Error(`workflow step limit (${effectiveMaxSteps}) reached`);
    const step = normalizeStep(input, steps.length);
    steps.push(step);
    return step;
  }

  function markSuccess(info = {}) {
    if (state === "finished") throw new Error("workflow recorder is already finished");
    if (state === "failed") throw new Error("a failed workflow cannot be marked successful");
    success = true;
    state = "succeeded";
    if (info && typeof info === "object") {
      verification = {
        verified: info.verified === true,
        method: cleanText(info.method || info.verification || "state", 60) || "state",
        summary: cleanText(info.summary, 240),
      };
    } else {
      verification = { verified: false, method: "state", summary: "" };
    }
    return { state, success };
  }

  function markFailure(reason) {
    if (state === "finished") throw new Error("workflow recorder is already finished");
    if (state === "succeeded") throw new Error("a successful workflow cannot be marked failed");
    success = false;
    state = "failed";
    failureReason = cleanText(reason, 240) || "workflow failed";
    return { state, success };
  }

  function finish(result) {
    if (state === "finished") return { ok: success, descriptor: saveableDescriptor };
    if (result && typeof result === "object" && result.success === true && state === "recording") markSuccess(result);
    else if (result && typeof result === "object" && result.success === false && state === "recording") markFailure(result.reason);
    state = "finished";
    finishedAt = now();
    if (!success || state === "failed") {
      saveableDescriptor = null;
      return { ok: false, descriptor: null, reason: failureReason || "workflow was not marked successful" };
    }
    if (!steps.length) {
      saveableDescriptor = null;
      return { ok: false, descriptor: null, reason: "workflow has no recorded steps" };
    }
    const descriptor = {
      schemaVersion: WORKFLOW_SCHEMA_VERSION,
      id: workflowId,
      name: safeName,
      surface: rawSurface,
      description: cleanText(description, 400),
      createdAt: startedAt,
      finishedAt,
      successful: true,
      verified: Boolean(verification?.verified),
      verification,
      tags: Array.isArray(tags) ? tags.slice(0, 20).map((t) => cleanText(String(t), 40)).filter(Boolean) : [],
      steps: steps.map((s) => ({ ...s })),
    };
    saveableDescriptor = Object.freeze(descriptor);
    return { ok: true, descriptor: saveableDescriptor };
  }

  function getDescriptor() {
    return saveableDescriptor;
  }

  function serialize() {
    if (!saveableDescriptor) return null;
    return serializeWorkflow(saveableDescriptor);
  }

  function save(storage) {
    if (!storage || typeof storage.write !== "function") throw new Error("save requires a storage adapter with write(text)");
    if (!saveableDescriptor) {
      return { saved: false, reason: "workflow is not successful and cannot be saved" };
    }
    const text = serializeWorkflow(saveableDescriptor);
    storage.write(text);
    return { saved: true, descriptor: saveableDescriptor, json: text };
  }

  return {
    record,
    markSuccess,
    markFailure,
    finish,
    getDescriptor,
    serialize,
    save,
    get state() {
      return state;
    },
    get success() {
      return success;
    },
    get stepCount() {
      return steps.length;
    },
    get id() {
      return workflowId;
    },
  };
}

function validateWorkflowDescriptor(input) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, errors: ["descriptor must be an object"] };
  if (input.schemaVersion !== WORKFLOW_SCHEMA_VERSION) errors.push("unsupported schemaVersion");
  if (typeof input.id !== "string" || !cleanText(input.id, 120)) errors.push("id is required");
  if (typeof input.name !== "string" || !cleanText(input.name, 120)) errors.push("name is required");
  if (!SURFACES.has(input.surface)) errors.push("surface must be browser or computer");
  if (input.successful !== true) errors.push("only successful workflows can be serialized or loaded");
  if (!Array.isArray(input.steps) || !input.steps.length) errors.push("steps must be a non-empty array");
  else if (input.steps.length > MAX_WORKFLOW_STEPS) errors.push(`steps exceed maximum of ${MAX_WORKFLOW_STEPS}`);
  else {
    input.steps.forEach((step, index) => {
      if (!step || typeof step !== "object" || Array.isArray(step)) errors.push(`step ${index} must be an object`);
      else {
        if (typeof step.action !== "string" || !/^[a-z0-9_.:-]{1,64}$/.test(step.action)) errors.push(`step ${index} has invalid action`);
        if (!RISKS.has(step.risk)) errors.push(`step ${index} has invalid risk`);
        if (!step.params || typeof step.params !== "object" || Array.isArray(step.params)) errors.push(`step ${index} params must be an object`);
        if (!Array.isArray(step.expectedAnchors) || step.expectedAnchors.length > MAX_ANCHORS_PER_STEP) errors.push(`step ${index} expectedAnchors invalid`);
        if (!step.approval || typeof step.approval !== "object") errors.push(`step ${index} approval metadata missing`);
      }
    });
  }
  return { valid: errors.length === 0, errors };
}

function serializeWorkflow(descriptor) {
  const validation = validateWorkflowDescriptor(descriptor);
  if (!validation.valid) throw new Error(`invalid workflow descriptor: ${validation.errors.join("; ")}`);
  const json = `${stableStringify(descriptor, 2)}\n`;
  if (Buffer.byteLength(json, "utf8") > MAX_SERIALIZED_BYTES) throw new RangeError("workflow descriptor exceeds serialized size limit");
  return json;
}

function parseWorkflow(text) {
  if (typeof text !== "string") throw new TypeError("workflow JSON must be a string");
  if (Buffer.byteLength(text, "utf8") > MAX_SERIALIZED_BYTES) throw new RangeError("workflow JSON exceeds size limit");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`invalid workflow JSON: ${err.message}`);
  }
  const validation = validateWorkflowDescriptor(parsed);
  if (!validation.valid) throw new Error(`invalid workflow descriptor: ${validation.errors.join("; ")}`);
  return parsed;
}

function loadWorkflow(storage) {
  if (!storage || typeof storage.read !== "function") throw new Error("loadWorkflow requires a storage adapter with read()");
  const text = storage.read();
  if (text === null || text === undefined || text === "") return null;
  return parseWorkflow(String(text));
}

function yamlString(value, max = 240) {
  // JSON strings are valid YAML double-quoted scalars; strip control characters first.
  return JSON.stringify(cleanText(value, max));
}

// Turns a successful, redacted workflow descriptor into a reusable agent skill
// document (Markdown with YAML frontmatter). Replay is always re-observed, so
// the generated instructions require fresh observation before every step.
function renderWorkflowSkill(descriptor) {
  const validation = validateWorkflowDescriptor(descriptor);
  if (!validation.valid) throw new Error(`invalid workflow descriptor: ${validation.errors.join("; ")}`);
  const safeName = cleanText(descriptor.name, 80).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "recorded-workflow";
  const description = cleanText(descriptor.description, 400) || `Replay the recorded ${descriptor.surface} workflow "${cleanText(descriptor.name, 120)}" with fresh observation at every step.`;
  const tags = Array.isArray(descriptor.tags) ? descriptor.tags.slice(0, 20).map((tag) => cleanText(tag, 40)).filter(Boolean) : [];
  const lines = [
    "---",
    `name: ${yamlString(safeName, 80)}`,
    `description: ${yamlString(description, 400)}`,
    `workflowId: ${yamlString(descriptor.id, 120)}`,
    `surface: ${descriptor.surface}`,
    `verified: ${descriptor.verified === true ? "true" : "false"}`,
    ...(tags.length ? [`tags: [${tags.map((tag) => yamlString(tag, 40)).join(", ")}]`] : []),
    "---",
    "",
    `# ${cleanText(descriptor.name, 120)}`,
    "",
    description,
    "",
    "## Safety contract",
    "",
    "- Re-observe the page or application before every attempt; never replay coordinates or stale references blindly.",
    "- Re-evaluate workspace policy and approvals at execution time.",
    "- Stop and hand control to the user for login, MFA, CAPTCHA, password, payment, or other sensitive steps.",
    "- Verify the resulting state before declaring the workflow complete.",
    "",
    "## Recorded steps",
    "",
  ];
  descriptor.steps.forEach((step, index) => {
    const params = step.params && typeof step.params === "object" ? step.params : {};
    const target = cleanText(params.target || params.selector || params.ref || params.url || params.app || "", 200);
    const anchors = Array.isArray(step.expectedAnchors) && step.expectedAnchors.length
      ? step.expectedAnchors.map((anchor) => `${cleanText(anchor.kind || "state", 24)}=${cleanText(anchor.value ?? anchor.name ?? anchor.selector, 120)}`).join(", ")
      : "none";
    lines.push(`${index + 1}. **${step.action}** (risk: ${step.risk}${step.approval?.required ? ", approval required" : ""}${step.approval?.takeover ? ", user takeover" : ""})`);
    if (step.description) lines.push(`   - Intent: ${cleanText(step.description, 160)}`);
    if (target) lines.push(`   - Target: ${target}`);
    lines.push(`   - Observe first; expected anchors: ${anchors}`);
    const safeParams = JSON.stringify(step.params ?? {});
    lines.push(`   - Redacted parameters: \`${safeParams.replace(/`/g, "\\u0060")}\``);
  });
  lines.push(
    "",
    "## Replay",
    "",
    "Load the recorded workflow descriptor and replay it with the workflow replay engine. Every step must obtain a fresh observation, match the expected anchors, resolve the target in that observation, re-check policy/approval, and record a receipt.",
    "",
  );
  return lines.join("\n");
}

module.exports = {
  WORKFLOW_SCHEMA_VERSION,
  MAX_WORKFLOW_STEPS,
  MAX_SERIALIZED_BYTES,
  createWorkflowRecorder,
  validateWorkflowDescriptor,
  serializeWorkflow,
  parseWorkflow,
  loadWorkflow,
  normalizeStep,
  renderWorkflowSkill,
};
