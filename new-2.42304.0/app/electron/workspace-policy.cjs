"use strict";

// Per-workspace Browser / Computer policy store.
// Pure policy evaluation + fail-closed defaults + atomic JSON persistence.
// Never stores secrets: sanitizer drops secret-looking keys and bounded strings only.

const POLICY_VERSION = 1;
const APPROVAL_LEVELS = Object.freeze(["readOnly", "standard", "strict"]);
const DECISIONS = Object.freeze(["allow", "approval", "takeover", "deny"]);
const MAX_WORKSPACES = 500;
const MAX_LIST = 200;
const MAX_STRING = 240;
const SECRET_KEY_RE = /(pass(word|phrase)?|secret|token|cookie|authorization|auth|api[-_]?key|otp|one[-_]?time|private[-_]?key|credential|session[-_]?id|bearer)/i;

const DEFAULT_POLICY = Object.freeze({
  version: POLICY_VERSION,
  approvalLevel: "standard",
  browser: Object.freeze({
    enabled: true,
    allowOrigins: Object.freeze([]),
    denyOrigins: Object.freeze([]),
    allowUploads: false,
    uploadDestinations: Object.freeze([]),
    allowClipboardRead: false,
    allowClipboardWrite: false,
    allowDownloads: false,
  }),
  computer: Object.freeze({
    enabled: true,
    allowApps: Object.freeze([]),
    denyApps: Object.freeze([]),
    allowClipboardWrite: false,
    allowFileSave: false,
    requireApprovalForLowRisk: false,
  }),
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanString(value, max = MAX_STRING) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function sanitizeWorkspaceId(value) {
  if (typeof value !== "string" && typeof value !== "number") return "default";
  const id = String(value).trim().slice(0, 120);
  if (!/^[A-Za-z0-9._:@/-]{1,120}$/.test(id)) return "default";
  return id;
}

function normalizeOrigin(value) {
  const raw = cleanString(value, 512).toLowerCase();
  if (!raw) return null;
  if (raw.startsWith("*.")) {
    const rest = raw.slice(2);
    if (!/^[a-z0-9.-]+$/.test(rest) || rest.startsWith(".") || rest.endsWith(".")) return null;
    return `*.${rest}`;
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  return parsed.origin.toLowerCase();
}

function originMatches(pattern, origin) {
  if (!pattern || !origin) return false;
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) {
    const base = pattern.slice(2);
    return origin === `https://${base}` || origin === `http://${base}` || origin.endsWith(`.${base}`) || origin.endsWith(`.${base}:443`) || origin.endsWith(`.${base}:80`);
  }
  return pattern === origin;
}

function originHostMatches(pattern, origin) {
  if (pattern.startsWith("*.")) {
    let host = "";
    try {
      host = new URL(origin).hostname.toLowerCase();
    } catch {
      return false;
    }
    const base = pattern.slice(2);
    return host === base || host.endsWith(`.${base}`);
  }
  return pattern === origin;
}

function normalizeAppId(value) {
  const raw = cleanString(value, 260);
  if (!raw) return "";
  const base = raw.split(/[\\/]/).pop() || raw;
  const lower = base.toLowerCase();
  if (!/^[a-z0-9._ -]{1,120}$/.test(lower)) return "";
  return lower;
}

function appMatches(pattern, appId) {
  if (!pattern || !appId) return false;
  if (pattern === "*") return true;
  return pattern === appId;
}

function sanitizeStringList(value, normalizer, max = MAX_LIST) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value.slice(0, max * 2)) {
    const normalized = normalizer(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= max) break;
  }
  return out;
}

function sanitizeOriginList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value.slice(0, MAX_LIST * 2)) {
    if (item === "*") {
      if (!seen.has("*")) {
        seen.add("*");
        out.push("*");
      }
      continue;
    }
    const normalized = normalizeOrigin(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

function sanitizeAppList(value) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(value)) return out;
  for (const item of value.slice(0, MAX_LIST * 2)) {
    if (item === "*") {
      if (!seen.has("*")) {
        seen.add("*");
        out.push("*");
      }
      continue;
    }
    const normalized = normalizeAppId(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

function sanitizeUploadDestinations(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value.slice(0, MAX_LIST * 2)) {
    let dest = "";
    if (isPlainObject(item)) {
      dest = cleanString(item.directory || item.path || item.destination, 512);
    } else {
      dest = cleanString(item, 512);
    }
    if (!dest || dest.includes("\u0000")) continue;
    dest = dest.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
    if (dest.length > 512 || seen.has(dest)) continue;
    seen.add(dest);
    out.push(dest);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

function validatePolicyInput(policy) {
  const errors = [];
  if (!isPlainObject(policy)) return { valid: false, errors: ["policy must be an object"] };
  if (policy.approvalLevel !== undefined && !APPROVAL_LEVELS.includes(policy.approvalLevel)) {
    errors.push("approvalLevel must be readOnly, standard, or strict");
  }
  if (policy.browser !== undefined && !isPlainObject(policy.browser)) errors.push("browser must be an object");
  if (policy.computer !== undefined && !isPlainObject(policy.computer)) errors.push("computer must be an object");
  if (isPlainObject(policy.browser)) {
    for (const key of ["allowOrigins", "denyOrigins"]) {
      if (policy.browser[key] !== undefined) {
        if (!Array.isArray(policy.browser[key])) errors.push(`browser.${key} must be an array`);
        else if (policy.browser[key].some((o) => o !== "*" && !normalizeOrigin(o))) errors.push(`browser.${key} contains an invalid origin`);
      }
    }
    if (policy.browser.uploadDestinations !== undefined && !Array.isArray(policy.browser.uploadDestinations)) {
      errors.push("browser.uploadDestinations must be an array");
    }
    for (const key of ["enabled", "allowUploads", "allowClipboardRead", "allowClipboardWrite", "allowDownloads"]) {
      if (policy.browser[key] !== undefined && typeof policy.browser[key] !== "boolean") errors.push(`browser.${key} must be boolean`);
    }
  }
  if (isPlainObject(policy.computer)) {
    for (const key of ["allowApps", "denyApps"]) {
      if (policy.computer[key] !== undefined) {
        if (!Array.isArray(policy.computer[key])) errors.push(`computer.${key} must be an array`);
        else if (policy.computer[key].some((a) => a !== "*" && !normalizeAppId(a))) errors.push(`computer.${key} contains an invalid app id`);
      }
    }
    for (const key of ["enabled", "allowClipboardWrite", "allowFileSave", "requireApprovalForLowRisk"]) {
      if (policy.computer[key] !== undefined && typeof policy.computer[key] !== "boolean") errors.push(`computer.${key} must be boolean`);
    }
  }
  return { valid: errors.length === 0, errors };
}

function sanitizeBrowser(input, base) {
  const out = {
    enabled: base.enabled,
    allowOrigins: [...base.allowOrigins],
    denyOrigins: [...base.denyOrigins],
    allowUploads: base.allowUploads,
    uploadDestinations: [...base.uploadDestinations],
    allowClipboardRead: base.allowClipboardRead,
    allowClipboardWrite: base.allowClipboardWrite,
    allowDownloads: base.allowDownloads,
  };
  if (!isPlainObject(input)) return out;
  if (typeof input.enabled === "boolean") out.enabled = input.enabled;
  for (const key of ["allowUploads", "allowClipboardRead", "allowClipboardWrite", "allowDownloads"]) {
    if (typeof input[key] === "boolean") out[key] = input[key];
  }
  if (input.allowOrigins !== undefined) out.allowOrigins = Array.isArray(input.allowOrigins) ? sanitizeOriginList(input.allowOrigins) : [];
  if (input.denyOrigins !== undefined) out.denyOrigins = Array.isArray(input.denyOrigins) ? sanitizeOriginList(input.denyOrigins) : [];
  if (input.uploadDestinations !== undefined) out.uploadDestinations = sanitizeUploadDestinations(input.uploadDestinations);
  return out;
}

function sanitizeComputer(input, base) {
  const out = {
    enabled: base.enabled,
    allowApps: [...base.allowApps],
    denyApps: [...base.denyApps],
    allowClipboardWrite: base.allowClipboardWrite,
    allowFileSave: base.allowFileSave,
    requireApprovalForLowRisk: base.requireApprovalForLowRisk,
  };
  if (!isPlainObject(input)) return out;
  if (typeof input.enabled === "boolean") out.enabled = input.enabled;
  for (const key of ["allowClipboardWrite", "allowFileSave", "requireApprovalForLowRisk"]) {
    if (typeof input[key] === "boolean") out[key] = input[key];
  }
  if (input.allowApps !== undefined) out.allowApps = Array.isArray(input.allowApps) ? sanitizeAppList(input.allowApps) : [];
  if (input.denyApps !== undefined) out.denyApps = Array.isArray(input.denyApps) ? sanitizeAppList(input.denyApps) : [];
  return out;
}

function sanitizePolicy(input, base = DEFAULT_POLICY) {
  const safeBase = {
    approvalLevel: APPROVAL_LEVELS.includes(base?.approvalLevel) ? base.approvalLevel : DEFAULT_POLICY.approvalLevel,
    browser: sanitizeBrowser(base?.browser, DEFAULT_POLICY.browser),
    computer: sanitizeComputer(base?.computer, DEFAULT_POLICY.computer),
  };
  if (!isPlainObject(input)) {
    return { version: POLICY_VERSION, ...safeBase, browser: coerceFrozen(safeBase.browser), computer: coerceFrozen(safeBase.computer) };
  }
  const approvalLevel = APPROVAL_LEVELS.includes(input.approvalLevel) ? input.approvalLevel : safeBase.approvalLevel;
  return {
    version: POLICY_VERSION,
    approvalLevel,
    browser: sanitizeBrowser(input.browser, safeBase.browser),
    computer: sanitizeComputer(input.computer, safeBase.computer),
  };
}

function coerceFrozen(obj) {
  // deep clone so sanitizePolicy never returns references into shared defaults
  return JSON.parse(JSON.stringify(obj));
}

function defaultPolicy() {
  return sanitizePolicy(null);
}

function isValidUploadDestination(destination, allowList) {
  const dest = cleanString(destination, 512).replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  if (!dest.startsWith("/") && !/^[A-Za-z]:\//.test(dest)) return false;
  if (dest.split("/").includes("..")) return false;
  if (!allowList.length) return false;
  return allowList.some((entry) => dest === entry || dest.startsWith(`${entry}/`));
}

function riskFromAction(action) {
  const risk = cleanString(action.risk, 32);
  if (["readOnly", "low", "medium", "high", "restricted"].includes(risk)) return risk;
  // Infer from action kind when risk not supplied; fail closed to high for unknown mutations.
  const type = cleanString(action.type || action.action, 64).toLowerCase();
  if (!type) return "high";
  if (/^(read|inspect|screenshot|list|observe|snapshot|get|verify|wait|find)/.test(type)) return "readOnly";
  if (/^(hover|scroll|move|wheel|focus)/.test(type)) return "low";
  if (/^(navigate|type|type_text|press|click|open|select|drag|fill|menu|tab|launch)/.test(type)) return "medium";
  if (/^(send|submit|publish|delete|remove|purchase|buy|pay|upload|download|save|permission|share|invite|install|uninstall|execute|run|eval)/.test(type)) return "high";
  return "high";
}

function denied(reason, code) {
  return { decision: "deny", reason, code, requiresApproval: false, requiresTakeover: false };
}

function isSensitiveAction(action) {
  if (!isPlainObject(action)) return false;
  if (action.sensitive === true || action.restricted === true || action.secureField === true || action.takeoverRequired === true) return true;
  if (action.risk === "restricted") return true;
  const target = `${cleanString(action.targetLabel || action.label || action.selector || "", 240)}`;
  return /\b(password|passcode|passkey|otp|one[- ]time code|captcha|2fa|mfa|security prompt|permission dialog)\b/i.test(target);
}

function evaluatePolicy(policyInput, actionInput) {
  const policy = sanitizePolicy(policyInput);
  const action = isPlainObject(actionInput) ? actionInput : {};
  if (!isPlainObject(actionInput)) return denied("action must be an object", "invalid_action");
  const surface = cleanString(action.surface, 32).toLowerCase();
  const type = cleanString(action.type || action.action, 64).toLowerCase();

  if (surface !== "browser" && surface !== "computer") return denied("unknown surface", "invalid_surface");
  if (!type) return denied("missing action type", "invalid_action");

  if (surface === "browser" && !policy.browser.enabled) return denied("Browser Use is disabled for this workspace", "browser_disabled");
  if (surface === "computer" && !policy.computer.enabled) return denied("Computer Use is disabled for this workspace", "computer_disabled");

  const risk = riskFromAction(action);

  if (surface === "browser") {
    let origin = null;
    if (action.origin || action.url) {
      origin = normalizeOrigin(action.origin || action.url);
      if (!origin) return denied("invalid or unsupported browser origin", "invalid_origin");
      for (const pattern of policy.browser.denyOrigins) {
        if (originMatches(pattern, origin) || originHostMatches(pattern, origin)) return denied(`origin ${origin} is on the workspace denylist`, "origin_denied");
      }
      if (policy.browser.allowOrigins.length && !policy.browser.allowOrigins.some((p) => originHostMatches(p, origin))) {
        return denied(`origin ${origin} is not on the workspace allowlist`, "origin_not_allowed");
      }
    } else if (type === "navigate" || /^(click|type|fill|press|eval|upload|download|open_tab)/.test(type)) {
      return denied("browser action requires a known origin", "origin_missing");
    }

    if (type === "eval" || type === "evaluate" || action.developerMode === true) {
      if (policy.approvalLevel === "readOnly" || action.developerMode !== true) return denied("Developer Mode / arbitrary JavaScript requires explicit approval and is disabled", "eval_denied");
      return { decision: "approval", reason: "Developer Mode JavaScript requires approval", code: "eval_approval", requiresApproval: true, requiresTakeover: false, surface, risk, origin };
    }

    if (type === "upload" || action.upload === true) {
      if (!policy.browser.allowUploads) return denied("uploads are disabled for this workspace", "upload_disabled");
      const destination = action.destination || action.uploadDestination || action.path;
      if (!destination) return denied("upload requires an explicit destination", "upload_destination_missing");
      if (!isValidUploadDestination(destination, policy.browser.uploadDestinations)) {
        return denied("upload destination is not allowlisted for this workspace", "upload_destination_denied");
      }
    }
    if (type === "download" || action.download === true) {
      if (!policy.browser.allowDownloads) return denied("downloads are disabled for this workspace", "download_disabled");
    }
    if (action.clipboard === true || type === "clipboard_read" || type === "paste") {
      if (!policy.browser.allowClipboardRead) return denied("clipboard read/paste is disabled for this workspace", "clipboard_read_disabled");
    }
    if (action.clipboardWrite === true) {
      if (!policy.browser.allowClipboardWrite) return denied("clipboard write is disabled for this workspace", "clipboard_write_disabled");
    }
  }

  if (surface === "computer") {
    const appId = normalizeAppId(action.app || action.executable || action.appId || action.processName || "");
    const needsApp = !["list_windows", "screenshot", "inspect", "observe", "read"].includes(type);
    if (appId) {
      for (const pattern of policy.computer.denyApps) {
        if (appMatches(pattern, appId)) return denied(`application ${appId} is on the workspace denylist`, "app_denied");
      }
      if (policy.computer.allowApps.length && !policy.computer.allowApps.some((p) => appMatches(p, appId))) {
        return denied(`application ${appId} is not on the workspace allowlist`, "app_not_allowed");
      }
    } else if (needsApp || policy.computer.allowApps.length) {
      return denied("computer action requires an explicit application identity", "app_missing");
    }
    if (action.clipboardWrite === true || type === "clipboard_write" || type === "paste") {
      if (!policy.computer.allowClipboardWrite) return denied("clipboard write is disabled for this workspace", "clipboard_write_disabled");
    }
  }

  // Restricted / sensitive fields always require user takeover, never agent entry.
  if (isSensitiveAction(action) || risk === "restricted") {
    return { decision: "takeover", reason: "sensitive or restricted action requires user takeover", code: "restricted_takeover", requiresApproval: false, requiresTakeover: true, surface, risk: "restricted", origin: surface === "browser" ? normalizeOrigin(action.origin || action.url) : undefined };
  }

  if (policy.approvalLevel === "readOnly") {
    if (risk === "readOnly") return { decision: "allow", reason: "read-only action allowed in readOnly approval mode", code: "readonly_allowed", requiresApproval: false, requiresTakeover: false, surface, risk };
    return denied("approval level readOnly blocks mutating actions", "readonly_blocked");
  }

  if (risk === "high") {
    return { decision: "approval", reason: "high-risk action requires approval immediately before execution", code: "high_risk_approval", requiresApproval: true, requiresTakeover: false, surface, risk };
  }
  if (risk === "medium") {
    if (policy.approvalLevel === "strict") {
      return { decision: "approval", reason: "strict approval mode requires approval for medium-risk actions", code: "strict_medium_approval", requiresApproval: true, requiresTakeover: false, surface, risk };
    }
    return { decision: "approval", reason: "policy-controlled action requires approval", code: "medium_risk_approval", requiresApproval: true, requiresTakeover: false, surface, risk };
  }
  if (risk === "low") {
    if (policy.approvalLevel === "strict" || (surface === "computer" && policy.computer.requireApprovalForLowRisk)) {
      return { decision: "approval", reason: "workspace policy requires approval for low-risk actions", code: "low_risk_approval", requiresApproval: true, requiresTakeover: false, surface, risk };
    }
    return { decision: "allow", reason: "low-risk action allowed", code: "low_risk_allowed", requiresApproval: false, requiresTakeover: false, surface, risk };
  }
  return { decision: "allow", reason: "read-only action allowed", code: "readonly_allowed", requiresApproval: false, requiresTakeover: false, surface, risk };
}

function createFileStorage({ fs, path, filePath, backupSuffix = ".corrupt" } = {}) {
  if (!fs || !path || !filePath) throw new Error("createFileStorage requires { fs, path, filePath }");
  return {
    read() {
      try {
        return fs.readFileSync(filePath, "utf8");
      } catch (err) {
        if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return null;
        throw err;
      }
    },
    write(text) {
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
      try {
        fs.renameSync(tmp, filePath);
      } catch (err) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore cleanup failure
        }
        throw err;
      }
    },
    quarantineCorrupt(text, now = Date.now()) {
      try {
        if (typeof text === "string") fs.writeFileSync(`${filePath}${backupSuffix}.${now}`, text, { encoding: "utf8", mode: 0o600 });
      } catch {
        // best effort only
      }
    },
  };
}

function createWorkspacePolicyStore(options = {}) {
  const { fs, path, filePath, storage, now = () => Date.now() } = options;
  let adapter = storage;
  if (!adapter && fs && path && filePath) adapter = createFileStorage({ fs, path, filePath });
  if (!adapter && (filePath || fs || path)) {
    throw new Error("WorkspacePolicyStore: provide either an injected fs/path/filePath or a storage adapter");
  }
  if (adapter && (typeof adapter.read !== "function" || typeof adapter.write !== "function")) {
    throw new Error("WorkspacePolicyStore: storage adapter must provide read() and write(text)");
  }

  let state = {
    version: POLICY_VERSION,
    policy: defaultPolicy(),
    workspaces: {},
    updatedAt: null,
  };
  let recoveredFromCorruption = false;
  let lastError = null;

  function sanitizeState(input) {
    const base = defaultPolicy();
    if (!isPlainObject(input)) return { state: { version: POLICY_VERSION, policy: base, workspaces: {}, updatedAt: null }, valid: false };
    const policy = sanitizePolicy(input.policy, base);
    const workspaces = {};
    if (isPlainObject(input.workspaces)) {
      let count = 0;
      for (const [rawId, rawPolicy] of Object.entries(input.workspaces)) {
        if (count >= MAX_WORKSPACES) break;
        const id = sanitizeWorkspaceId(rawId);
        if (!id || id === "default" || !isPlainObject(rawPolicy)) continue;
        workspaces[id] = sanitizePolicy(rawPolicy, policy);
        count += 1;
      }
    }
    return { state: { version: POLICY_VERSION, policy, workspaces, updatedAt: Number.isFinite(input.updatedAt) ? input.updatedAt : null }, valid: true };
  }

  function load() {
    if (!adapter) return getSnapshot();
    let text = null;
    try {
      text = adapter.read();
    } catch (err) {
      lastError = `read failed: ${err?.message || err}`;
      recoveredFromCorruption = true;
      state = { version: POLICY_VERSION, policy: defaultPolicy(), workspaces: {}, updatedAt: null };
      return getSnapshot();
    }
    if (text === null || text === undefined || text === "") return getSnapshot();
    let parsed;
    try {
      parsed = JSON.parse(String(text));
    } catch {
      lastError = "corrupt policy file: invalid JSON";
      recoveredFromCorruption = true;
      if (typeof adapter.quarantineCorrupt === "function") {
        try {
          adapter.quarantineCorrupt(String(text), now());
        } catch {
          // ignore
        }
      }
      state = { version: POLICY_VERSION, policy: defaultPolicy(), workspaces: {}, updatedAt: null };
      return getSnapshot();
    }
    const { state: clean, valid } = sanitizeState(parsed);
    if (!valid) {
      lastError = "corrupt policy file: invalid structure";
      recoveredFromCorruption = true;
    }
    state = clean;
    return getSnapshot();
  }

  function persist(next) {
    state = next;
    if (!adapter) return;
    try {
      adapter.write(JSON.stringify(state, null, 2));
    } catch (err) {
      lastError = `persist failed: ${err?.message || err}`;
      throw err;
    }
  }

  function getSnapshot() {
    return {
      ...state,
      recoveredFromCorruption,
      lastError,
    };
  }

  function getPolicy(workspaceId) {
    const id = sanitizeWorkspaceId(workspaceId);
    if (id === "default" || !state.workspaces[id]) return sanitizePolicy(state.policy);
    return sanitizePolicy(state.workspaces[id], state.policy);
  }

  function setDefaultPolicy(input) {
    const validation = validatePolicyInput(input);
    if (!validation.valid) return { ok: false, errors: validation.errors };
    const next = {
      version: POLICY_VERSION,
      policy: sanitizePolicy(input, state.policy),
      workspaces: { ...state.workspaces },
      updatedAt: now(),
    };
    persist(next);
    recoveredFromCorruption = false;
    lastError = null;
    return { ok: true, policy: sanitizePolicy(next.policy), snapshot: getSnapshot() };
  }

  function setWorkspacePolicy(workspaceId, input) {
    const id = sanitizeWorkspaceId(workspaceId);
    if (!id || id === "default") return { ok: false, errors: ["workspaceId must be a non-default identifier"] };
    if (input === null) {
      const workspaces = { ...state.workspaces };
      delete workspaces[id];
      persist({ ...state, workspaces, updatedAt: now() });
      recoveredFromCorruption = false;
      lastError = null;
      return { ok: true, removed: true, snapshot: getSnapshot() };
    }
    const validation = validatePolicyInput(input);
    if (!validation.valid) return { ok: false, errors: validation.errors };
    if (!state.workspaces[id] && Object.keys(state.workspaces).length >= MAX_WORKSPACES) {
      return { ok: false, errors: ["workspace policy limit reached"] };
    }
    const merged = sanitizePolicy(input, state.policy);
    const workspaces = { ...state.workspaces, [id]: merged };
    persist({ ...state, workspaces, updatedAt: now() });
    recoveredFromCorruption = false;
    lastError = null;
    return { ok: true, policy: sanitizePolicy(merged, state.policy), snapshot: getSnapshot() };
  }

  function removeWorkspacePolicy(workspaceId) {
    return setWorkspacePolicy(workspaceId, null);
  }

  function evaluate(workspaceIdOrAction, maybeAction) {
    let workspaceId = "default";
    let action = workspaceIdOrAction;
    if (maybeAction !== undefined || (isPlainObject(workspaceIdOrAction) && workspaceIdOrAction.workspaceId && !workspaceIdOrAction.surface)) {
      workspaceId = isPlainObject(workspaceIdOrAction) ? workspaceIdOrAction.workspaceId : workspaceIdOrAction;
      action = maybeAction;
    } else if (isPlainObject(workspaceIdOrAction) && typeof workspaceIdOrAction.workspaceId === "string") {
      workspaceId = workspaceIdOrAction.workspaceId;
    }
    const policy = getPolicy(workspaceId);
    const result = evaluatePolicy(policy, action);
    return { ...result, workspaceId: sanitizeWorkspaceId(workspaceId), approvalLevel: policy.approvalLevel };
  }

  if (adapter) load();

  return {
    load,
    getSnapshot,
    getPolicy,
    setDefaultPolicy,
    setWorkspacePolicy,
    removeWorkspacePolicy,
    evaluate,
    get recoveredFromCorruption() {
      return recoveredFromCorruption;
    },
    get lastError() {
      return lastError;
    },
  };
}

module.exports = {
  POLICY_VERSION,
  APPROVAL_LEVELS,
  DECISIONS,
  DEFAULT_POLICY,
  defaultPolicy,
  sanitizePolicy,
  validatePolicyInput,
  sanitizeWorkspaceId,
  normalizeOrigin,
  normalizeAppId,
  evaluatePolicy,
  createFileStorage,
  createWorkspacePolicyStore,
};
