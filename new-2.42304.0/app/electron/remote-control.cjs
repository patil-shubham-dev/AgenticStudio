"use strict";

// Remote Windows control: opt-in pairing, bearer-token authentication, policy
// evaluation, one-time approval for consequential actions and redacted audit.
// Fail closed: disabled by default, unauthenticated requests never reach a
// handler, and approval tokens are target-bound and single use.
//
// Transport-agnostic controller plus a small node:http handler. Callers decide
// where the HTTP handler is bound; the default in this app is loopback only.

const crypto = require("node:crypto");
const { redactValue, redactString } = require("./audit-export.cjs");

const REMOTE_SCHEMA_VERSION = 1;
const PAIRING_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;
const DEFAULT_APPROVAL_TTL_MS = 2 * 60 * 1000;
const MAX_DEVICES = 50;
const MAX_PENDING_PAIRINGS = 10;
const MAX_AUDIT = 300;
const MAX_BODY_BYTES = 64 * 1024;
const SAFE_ACTION_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;

function nowMs(now) {
  return Number(now());
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left), "utf8");
  const b = Buffer.from(String(right), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function normalizePairingCode(value) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 32);
}

function cleanText(value, max = 160) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function stableValue(value, depth = 0) {
  if (depth > 6) return "[depth]";
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => stableValue(item, depth + 1));
  const out = {};
  for (const key of Object.keys(value).sort().slice(0, 200)) out[key] = stableValue(value[key], depth + 1);
  return out;
}

function fingerprintOf(action, params) {
  return sha256(JSON.stringify(stableValue({ action, params: params ?? {} })));
}

function generatePairingCode() {
  let code = "";
  for (let i = 0; i < 8; i += 1) code += PAIRING_CODE_ALPHABET[crypto.randomInt(0, PAIRING_CODE_ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function createRemoteControl(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const policyStore = options.policyStore ?? null;
  const pairingTtlMs = Number.isFinite(options.pairingTtlMs) && options.pairingTtlMs >= 1000 ? options.pairingTtlMs : DEFAULT_PAIRING_TTL_MS;
  const approvalTtlMs = Number.isFinite(options.approvalTtlMs) && options.approvalTtlMs >= 1000 ? options.approvalTtlMs : DEFAULT_APPROVAL_TTL_MS;
  let enabled = options.enabled === true;
  let devices = [];
  let pairings = [];
  let approvals = new Map();
  let audit = [];
  const handlers = new Map();

  function auditRecord(entry) {
    const safe = redactValue({
      id: crypto.randomUUID(),
      at: nowMs(now),
      ...entry,
    });
    audit.push(safe);
    if (audit.length > MAX_AUDIT) audit = audit.slice(-MAX_AUDIT);
    return safe;
  }

  function prune() {
    const t = nowMs(now);
    pairings = pairings.filter((pairing) => pairing.expiresAt > t);
    for (const [token, record] of approvals) if (record.expiresAt <= t) approvals.delete(token);
  }

  function publicDevice(device) {
    return {
      id: device.id,
      name: device.name,
      pairedAt: device.pairedAt,
      lastSeenAt: device.lastSeenAt ?? null,
      platform: device.platform ?? null,
    };
  }

  function setEnabled(value) {
    enabled = value === true;
    if (!enabled) {
      pairings = [];
      approvals.clear();
    }
    auditRecord({ action: "remote.enabled", ok: true, detail: { enabled } });
    return enabled;
  }

  function isEnabled() {
    return enabled;
  }

  function requestPairing({ label = "Remote device", sessionId = null, ttlMs } = {}) {
    prune();
    if (!enabled) return { ok: false, code: "remote_disabled", message: "Remote control is turned off." };
    if (pairings.length >= MAX_PENDING_PAIRINGS) return { ok: false, code: "too_many_pairings", message: "Too many pending pairing codes. Wait for one to expire." };
    const code = generatePairingCode();
    const createdAt = nowMs(now);
    const ttl = Number.isFinite(ttlMs) && ttlMs >= 1000 ? Math.min(ttlMs, 60 * 60 * 1000) : pairingTtlMs;
    const pairing = {
      id: crypto.randomUUID(),
      codeHash: sha256(normalizePairingCode(code)),
      label: cleanText(label, 120) || "Remote device",
      sessionId: cleanText(sessionId, 120) || null,
      createdAt,
      expiresAt: createdAt + ttl,
    };
    pairings.push(pairing);
    auditRecord({ action: "remote.pairing_created", ok: true, detail: { pairingId: pairing.id, label: pairing.label } });
    return { ok: true, pairingId: pairing.id, code, expiresAt: pairing.expiresAt, label: pairing.label };
  }

  function completePairing({ code, deviceName = "Remote device", platform = null } = {}) {
    prune();
    if (!enabled) return { ok: false, code: "remote_disabled", message: "Remote control is turned off." };
    const normalized = normalizePairingCode(code);
    if (!normalized) return { ok: false, code: "invalid_code", message: "Enter the pairing code shown on the Windows computer." };
    const codeHash = sha256(normalized);
    const index = pairings.findIndex((pairing) => safeEqual(pairing.codeHash, codeHash));
    if (index === -1) {
      auditRecord({ action: "remote.pairing_failed", ok: false, code: "invalid_code" });
      return { ok: false, code: "invalid_code", message: "That pairing code is invalid or expired." };
    }
    if (devices.length >= MAX_DEVICES) {
      auditRecord({ action: "remote.pairing_failed", ok: false, code: "device_limit" });
      return { ok: false, code: "device_limit", message: "Device limit reached. Remove an old device first." };
    }
    const pairing = pairings[index];
    pairings.splice(index, 1);
    const token = crypto.randomBytes(32).toString("base64url");
    const device = {
      id: crypto.randomUUID(),
      name: cleanText(deviceName, 120) || pairing.label || "Remote device",
      platform: cleanText(platform, 60) || null,
      pairedAt: nowMs(now),
      lastSeenAt: null,
      tokenHash: sha256(token),
      sessionId: pairing.sessionId,
    };
    devices.push(device);
    auditRecord({ action: "remote.pairing_completed", ok: true, detail: { deviceId: device.id, name: device.name } });
    return { ok: true, device: publicDevice(device), token };
  }

  function authenticate({ token } = {}) {
    prune();
    if (!enabled) return null;
    if (typeof token !== "string" || token.length < 20) return null;
    const tokenHash = sha256(token);
    const device = devices.find((candidate) => safeEqual(candidate.tokenHash, tokenHash));
    if (!device) return null;
    device.lastSeenAt = nowMs(now);
    return device;
  }

  function revokeDevice({ deviceId, token } = {}) {
    let removed = null;
    if (typeof deviceId === "string" && deviceId) {
      removed = devices.find((device) => device.id === deviceId) ?? null;
      if (removed) devices = devices.filter((device) => device.id !== deviceId);
    } else if (typeof token === "string" && token) {
      const hash = sha256(token);
      removed = devices.find((device) => safeEqual(device.tokenHash, hash)) ?? null;
      if (removed) devices = devices.filter((device) => device.id !== removed.id);
    }
    prune();
    auditRecord({ action: "remote.device_revoked", ok: Boolean(removed), detail: removed ? { deviceId: removed.id } : {} });
    return Boolean(removed);
  }

  function registerHandler(action, handler, meta = {}) {
    if (typeof action !== "string" || !SAFE_ACTION_RE.test(action)) throw new TypeError("invalid remote action name");
    if (typeof handler !== "function") throw new TypeError("remote handler must be a function");
    const risk = ["readOnly", "low", "medium", "high"].includes(meta.risk) ? meta.risk : "medium";
    handlers.set(action, {
      handler,
      risk,
      requiresApproval: meta.requiresApproval === true || risk === "medium" || risk === "high",
      policyAction: typeof meta.policyAction === "function" ? meta.policyAction : null,
      description: cleanText(meta.description, 160),
    });
    return () => handlers.delete(action);
  }

  function listHandlers() {
    return [...handlers.entries()].map(([action, meta]) => ({
      action,
      risk: meta.risk,
      requiresApproval: meta.requiresApproval,
      description: meta.description,
    }));
  }

  function issueApproval(deviceId, action, fingerprint) {
    approvals.clear();
    const token = crypto.randomUUID();
    approvals.set(token, { deviceId, action, fingerprint, expiresAt: nowMs(now) + approvalTtlMs });
    return token;
  }

  async function invoke(request = {}) {
    prune();
    if (!enabled) return { ok: false, status: 403, code: "remote_disabled", message: "Remote control is turned off." };
    const device = authenticate({ token: request.token });
    if (!device) {
      auditRecord({ action: cleanText(request.action, 64) || "unknown", ok: false, code: "unauthorized" });
      return { ok: false, status: 401, code: "unauthorized", message: "Pair this device and use its bearer token." };
    }
    const action = cleanText(request.action, 64);
    const handlerMeta = handlers.get(action);
    if (!handlerMeta) {
      auditRecord({ action, ok: false, code: "action_not_allowed", detail: { deviceId: device.id } });
      return { ok: false, status: 403, code: "action_not_allowed", message: "That action is not available for remote control." };
    }
    const params = request.params && typeof request.params === "object" && !Array.isArray(request.params) ? request.params : {};
    let requiresApproval = handlerMeta.requiresApproval;
    if (policyStore) {
      const policyAction = handlerMeta.policyAction ? handlerMeta.policyAction(params) : { surface: "computer", type: action, risk: handlerMeta.risk, app: params.app || "remote-control" };
      const evaluation = policyStore.evaluate("default", policyAction);
      if (evaluation.decision === "deny" || evaluation.decision === "takeover") {
        auditRecord({ action, ok: false, code: evaluation.code, detail: { deviceId: device.id, reason: evaluation.reason } });
        return { ok: false, status: 403, code: evaluation.code, message: evaluation.reason };
      }
      if (evaluation.decision === "approval") requiresApproval = true;
    }
    const fingerprint = fingerprintOf(action, params);
    if (requiresApproval) {
      const approvalToken = typeof request.approvalToken === "string" ? request.approvalToken : null;
      const record = approvalToken ? approvals.get(approvalToken) : null;
      if (!record || record.expiresAt <= nowMs(now) || record.deviceId !== device.id || record.action !== action || record.fingerprint !== fingerprint) {
        const nextToken = issueApproval(device.id, action, fingerprint);
        auditRecord({ action, ok: false, code: "approval_required", detail: { deviceId: device.id } });
        return {
          ok: false,
          status: 428,
          code: "approval_required",
          message: "Confirm this action on the Windows computer before it runs.",
          approvalToken: nextToken,
          action,
          risk: handlerMeta.risk,
        };
      }
      approvals.delete(approvalToken);
    }
    try {
      const result = await handlerMeta.handler(params, { device: publicDevice(device), action, risk: handlerMeta.risk });
      auditRecord({ action, ok: true, detail: { deviceId: device.id, risk: handlerMeta.risk } });
      return { ok: true, status: 200, result };
    } catch (error) {
      const message = redactString(cleanText(error?.message || error || "Remote action failed.", 200), 200);
      auditRecord({ action, ok: false, code: "handler_error", detail: { deviceId: device.id, reason: message } });
      return { ok: false, status: 500, code: "handler_error", message };
    }
  }

  function listDevices() {
    return devices.map(publicDevice);
  }

  function snapshot() {
    prune();
    return {
      schemaVersion: REMOTE_SCHEMA_VERSION,
      enabled,
      pairings: pairings.map((pairing) => ({ id: pairing.id, label: pairing.label, createdAt: pairing.createdAt, expiresAt: pairing.expiresAt })),
      devices: listDevices(),
      handlers: listHandlers(),
      audit: audit.slice(-50).map((entry) => ({ ...entry })),
    };
  }

  return {
    setEnabled,
    isEnabled,
    requestPairing,
    completePairing,
    authenticate,
    revokeDevice,
    registerHandler,
    listHandlers,
    invoke,
    listDevices,
    snapshot,
    get audit() { return audit.map((entry) => ({ ...entry })); },
  };
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("Request body too large."), { code: "body_too_large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(Object.assign(new Error("Request body must be JSON."), { code: "invalid_json" })); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

// Minimal node:http handler for the remote control plane.
// Routes: GET /health, POST /pair {code, deviceName}, POST /invoke {action, params, approvalToken?}.
function createRemoteHttpHandler({ control, maxFailuresPerMinute = 20, now = () => Date.now() } = {}) {
  if (!control) throw new Error("createRemoteHttpHandler requires a control instance");
  const failures = new Map();

  function rateLimited(address) {
    const t = now();
    const entry = failures.get(address);
    if (!entry || t - entry.since > 60_000) {
      failures.set(address, { since: t, count: 0 });
      return false;
    }
    return entry.count >= maxFailuresPerMinute;
  }
  function noteFailure(address) {
    const t = now();
    const entry = failures.get(address);
    if (!entry || t - entry.since > 60_000) failures.set(address, { since: t, count: 1 });
    else entry.count += 1;
  }

  return async function handle(req, res) {
    const address = req.socket?.remoteAddress || "unknown";
    try {
      if (req.method === "GET" && req.url === "/health") {
        return sendJson(res, 200, { ok: true, enabled: control.isEnabled(), schemaVersion: REMOTE_SCHEMA_VERSION });
      }
      if (req.method !== "POST" || (req.url !== "/pair" && req.url !== "/invoke")) {
        return sendJson(res, 404, { ok: false, code: "not_found", message: "Unknown route." });
      }
      if (rateLimited(address)) {
        return sendJson(res, 429, { ok: false, code: "rate_limited", message: "Too many failed attempts. Try again later." });
      }
      let body;
      try { body = await readJsonBody(req); }
      catch (error) { noteFailure(address); return sendJson(res, 400, { ok: false, code: error.code || "bad_request", message: error.message }); }
      if (req.url === "/pair") {
        const result = control.completePairing({ code: body.code, deviceName: body.deviceName, platform: body.platform });
        if (!result.ok) { noteFailure(address); return sendJson(res, result.code === "remote_disabled" ? 403 : 400, result); }
        return sendJson(res, 200, result);
      }
      const header = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
      const token = /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, "").trim() : "";
      const result = await control.invoke({ token, action: body.action, params: body.params, approvalToken: body.approvalToken });
      if (!result.ok) noteFailure(address);
      const { status, ...payload } = result;
      return sendJson(res, status || (result.ok ? 200 : 400), payload);
    } catch (error) {
      return sendJson(res, 500, { ok: false, code: "internal_error", message: "Remote control request failed." });
    }
  };
}

module.exports = {
  REMOTE_SCHEMA_VERSION,
  DEFAULT_PAIRING_TTL_MS,
  DEFAULT_APPROVAL_TTL_MS,
  MAX_BODY_BYTES,
  normalizePairingCode,
  createRemoteControl,
  createRemoteHttpHandler,
  readJsonBody,
};
