"use strict";

// Redacted, deterministic audit export for Browser + Computer receipts/events.
// No secrets leave this module: values are deep-redacted, screenshots are reduced
// to metadata, and output JSON/CSV is byte-for-byte deterministic for the same input.

const crypto = require("node:crypto");

const SCHEMA_VERSION = 1;
const REDACTED = "[REDACTED]";
const MAX_RECORDS = 5000;
const MAX_DEPTH = 8;
const MAX_ITEMS = 200;
const MAX_KEYS = 80;
const MAX_STRING = 2000;
const SURFACES = new Set(["browser", "computer"]);
const OUTCOMES = new Set(["success", "failure", "blocked", "denied", "approved", "takeover", "pending", "unknown"]);
const SCREENSHOT_META_KEYS = new Set(["id", "width", "height", "mime", "mimeType", "bytes", "capturedAt", "scale", "displayId", "regionCount", "redactedRegions", "redactedRegionCount", "sensitiveRegionCount"]);

const SECRET_KEY_PATTERNS = [
  /password/i,
  /passwd/i,
  /passcode/i,
  /passphrase/i,
  /^otp$/i,
  /^totp$/i,
  /one[-_]?time/i,
  /secret/i,
  /^token$/i,
  /^tokens$/i,
  /access[-_]?token/i,
  /refresh[-_]?token/i,
  /id[-_]?token/i,
  /auth[-_]?token/i,
  /^authorization$/i,
  /^proxy[-_]?authorization$/i,
  /^auth$/i,
  /^bearer$/i,
  /api[-_]?key/i,
  /^x[-_]?api[-_]?key$/i,
  /^key$/i,
  /^apikey$/i,
  /cookie/i,
  /set[-_]?cookie/i,
  /credential/i,
  /private[-_]?key/i,
  /^clipboard/i,
  /clipboard/i,
  /^data[-_]?url$/i,
  /^base64$/i,
  /^image[-_]?(data|bytes|buffer)$/i,
  /^pixels?$/i,
  /^cvv$/i,
  /^cvc$/i,
  /^ssn$/i,
  /^card[-_]?number$/i,
  /^credit[-_]?card$/i,
  /^pin$/i,
];

const URL_SECRET_PARAM_RE = /^(access_token|refresh_token|id_token|token|auth|authorization|key|api_key|apikey|api-key|secret|client_secret|password|passwd|passcode|pwd|otp|code|sig|signature|session|sessionid|session_id|sid|jwt|bearer|cookie)$/i;

const INLINE_SECRET_PATTERNS = [
  { re: /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, replacement: `Bearer ${REDACTED}` },
  { re: /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi, replacement: `Basic ${REDACTED}` },
  { re: /\bsk-[A-Za-z0-9_-]{12,}/g, replacement: REDACTED },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g, replacement: REDACTED },
  { re: /\bAIza[0-9A-Za-z_-]{20,}/g, replacement: REDACTED },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replacement: REDACTED },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replacement: REDACTED },
  { re: /(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g, replacement: `${REDACTED} PRIVATE KEY` },
  { re: /\b(password|passcode|otp|api[_-]?key|token|secret)\s*[=:]\s*("[^"]*"|'[^']*'|[^\s&,;]+)/gi, replacement: `$1=${REDACTED}` },
];

function isSensitiveKey(key) {
  const k = String(key || "");
  if (SCREENSHOT_META_KEYS.has(k)) return false;
  if (/^token[-_]?(count|cost|budget|usage)$/i.test(k)) return false;
  if (/^(screenshot|screenshots)$/i.test(k)) return false;
  return SECRET_KEY_PATTERNS.some((re) => re.test(k));
}

function cleanText(value, max = MAX_STRING) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function redactUrl(raw) {
  const text = typeof raw === "string" ? raw.slice(0, 2048) : "";
  if (!text) return "";
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return redactString(text);
  }
  if (parsed.username || parsed.password) {
    parsed.username = parsed.username ? REDACTED : "";
    parsed.password = parsed.password ? REDACTED : "";
  }
  const params = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    params.push([k, URL_SECRET_PARAM_RE.test(k) ? REDACTED : redactString(String(v), 240)]);
  }
  parsed.search = "";
  const base = parsed.toString().replace(/\/$/, (m, offset, str) => (offset === str.length - 1 && parsed.pathname !== "/" && !parsed.search && !parsed.hash ? "" : m));
  const query = params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  const hash = parsed.hash && parsed.hash.length > 1 ? `#${redactString(parsed.hash.slice(1), 240)}` : "";
  return `${base}${query ? `?${query}` : ""}${hash}`;
}

function redactString(value, max = MAX_STRING) {
  let text = typeof value === "string" ? value.slice(0, max) : "";
  if (!text) return "";
  if (/^\s*data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,/i.test(text)) return REDACTED;
  // URL-embedded credentials and query secrets
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    try {
      return redactUrl(match);
    } catch {
      return REDACTED;
    }
  });
  for (const { re, replacement } of INLINE_SECRET_PATTERNS) {
    text = text.replace(re, replacement);
  }
  return text.slice(0, max);
}

function redactScreenshot(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    // Raw data URLs / base64 blobs are never retained; only an opaque marker.
    return { redacted: true, contentType: value.startsWith("data:") ? cleanText(value.slice(0, value.indexOf(",") > 0 ? value.indexOf(",") : 40), 60) : undefined };
  }
  if (typeof value !== "object" || Array.isArray(value)) return { redacted: true };
  const meta = {};
  if (typeof value.id === "string" || typeof value.id === "number") meta.id = cleanText(String(value.id), 120);
  for (const key of ["width", "height", "bytes", "scale", "displayId"]) {
    if (typeof value[key] === "number" && Number.isFinite(value[key]) && value[key] >= 0) meta[key] = value[key];
  }
  for (const key of ["mime", "mimeType", "capturedAt"]) {
    if (typeof value[key] === "string") meta[key] = redactString(cleanText(value[key], 80), 80);
  }
  // Never retain image bytes, data URLs, buffers, or pixel regions.
  const regions = Array.isArray(value.regions) ? value.regions : Array.isArray(value.sensitiveRegions) ? value.sensitiveRegions : [];
  let regionCount = 0;
  let sensitiveRegionCount = 0;
  for (const region of regions.slice(0, 500)) {
    if (!region || typeof region !== "object") continue;
    regionCount += 1;
    if (region.sensitive === true) sensitiveRegionCount += 1;
  }
  if (value.regions !== undefined || value.sensitiveRegions !== undefined) {
    meta.regionCount = regionCount;
    meta.redactedRegions = true;
    meta.redactedRegionCount = regionCount;
    meta.sensitiveRegionCount = sensitiveRegionCount;
  }
  meta.redacted = true;
  return meta;
}

function redactValue(value, options = {}, depth = 0, seen = new WeakSet()) {
  const maxDepth = options.maxDepth ?? MAX_DEPTH;
  const maxItems = options.maxItems ?? MAX_ITEMS;
  if (value === null || value === undefined) return null;
  const type = typeof value;
  if (type === "boolean") return value;
  if (type === "number") return Number.isFinite(value) ? value : null;
  if (type === "bigint") return null;
  if (type === "string") return redactString(value, options.maxString ?? MAX_STRING);
  if (type === "function" || type === "symbol") return null;
  if (depth >= maxDepth) return REDACTED;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return REDACTED;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, maxItems).map((item) => redactValue(item, options, depth + 1, seen));
  }
  const out = {};
  const keys = Object.keys(value).slice(0, options.maxKeys ?? MAX_KEYS);
  for (const key of keys) {
    const lower = key.toLowerCase();
    if (lower === "__proto__" || lower === "constructor" || lower === "prototype") continue;
    if (lower === "screenshot" || lower === "screenshots") {
      out[key] = Array.isArray(value[key]) ? value[key].slice(0, 8).map(redactScreenshot) : redactScreenshot(value[key]);
      continue;
    }
    if (isSensitiveKey(key)) {
      out[key] = REDACTED;
      continue;
    }
    out[key] = redactValue(value[key], options, depth + 1, seen);
  }
  seen.delete(value);
  return out;
}

function stableStringify(value, indent) {
  const seen = new WeakSet();
  function normalize(val, depth) {
    if (val === null || val === undefined) return null;
    if (typeof val !== "object") return typeof val === "number" && !Number.isFinite(val) ? null : val;
    if (seen.has(val)) return "[Circular]";
    seen.add(val);
    if (Array.isArray(val)) {
      const arr = val.map((v) => normalize(v, depth + 1));
      seen.delete(val);
      return arr;
    }
    const sorted = {};
    for (const key of Object.keys(val).sort()) {
      sorted[key] = normalize(val[key], depth + 1);
    }
    seen.delete(val);
    return sorted;
  }
  return JSON.stringify(normalize(value, 0), null, indent);
}

function normalizeOutcome(value, raw) {
  const v = cleanText(String(value || ""), 40).toLowerCase();
  if (OUTCOMES.has(v)) return v;
  if (raw?.ok === true || raw?.success === true || raw?.verified === true) return "success";
  if (raw?.ok === false || raw?.success === false || raw?.error || raw?.failureReason) return "failure";
  if (raw?.blocked === true) return "blocked";
  if (raw?.takenOver === true || raw?.takeover === true) return "takeover";
  if (raw?.approval === "denied" || raw?.approval === "rejected") return "denied";
  if (raw?.approval === "approved") return "approved";
  return "unknown";
}

function hashId(parts) {
  return `evt_${crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16)}`;
}

function validTime(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  return null;
}

function normalizeAuditRecord(input, index = 0) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("audit record must be an object");
  }
  const rawSurface = cleanText(String(input.surface || ""), 24).toLowerCase();
  const surface = SURFACES.has(rawSurface) ? rawSurface : "unknown";
  const time = validTime(input.time ?? input.timestamp ?? input.at ?? input.createdAt) || validTime(input.startedAt) || null;
  const action = cleanText(String(input.action || input.type || input.tool || "unknown"), 120) || "unknown";
  const outcome = normalizeOutcome(input.outcome ?? input.status ?? input.result, input);
  const rawId = input.id ?? input.receiptId ?? input.eventId;
  const id = rawId !== undefined && rawId !== null && cleanText(String(rawId), 120)
    ? cleanText(String(rawId), 120)
    : hashId([String(index), time || "", surface, action, outcome]);
  const riskRaw = cleanText(String(input.risk || input.riskLevel || ""), 24).toLowerCase();
  const risk = ["readonly", "low", "medium", "high", "restricted"].includes(riskRaw) ? riskRaw : "unknown";
  const approvalRaw = cleanText(String(input.approval || (typeof input.approvalMode === "string" ? input.approvalMode : "") || ""), 32).toLowerCase();
  const verified = input.verified === true || input.verification === "verified" || input.verification?.status === "verified";
  const durationValue = Number(input.durationMs ?? input.duration ?? input.elapsedMs);
  const durationMs = Number.isFinite(durationValue) && durationValue >= 0 ? Math.round(durationValue) : null;

  const detailInput = {};
  for (const key of ["target", "targetLabel", "selector", "url", "origin", "app", "windowTitle", "reason", "reasonCode", "error", "failureReason", "model", "sessionId", "tabId", "verification", "blocked", "verificationState", "beforeUrl", "afterUrl"]) {
    if (input[key] !== undefined) detailInput[key] = input[key];
  }
  const detail = redactValue(detailInput);

  const record = {
    id,
    time,
    surface,
    action,
    outcome,
    risk,
    approval: approvalRaw ? redactString(approvalRaw, 32) : null,
    verified,
    durationMs,
    target: detail.target !== undefined ? detail.target : detail.targetLabel !== undefined ? detail.targetLabel : null,
    detail,
  };
  if (input.screenshot !== undefined) {
    record.screenshot = redactScreenshot(input.screenshot);
  } else if (input.screenshotId !== undefined) {
    record.screenshot = { id: redactString(String(input.screenshotId), 120), redacted: true };
  }
  return Object.freeze(record);
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  let text = typeof value === "object" ? stableStringify(value) : String(value);
  text = text.replace(/[\r\n]+/g, " ");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

const CSV_COLUMNS = ["id", "time", "surface", "action", "outcome", "risk", "approval", "verified", "durationMs", "target", "screenshotId", "reasonCode", "detail"];

function recordsToCsv(records) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const r of records) {
    const row = [
      r.id,
      r.time,
      r.surface,
      r.action,
      r.outcome,
      r.risk,
      r.approval,
      r.verified ? "true" : "false",
      r.durationMs,
      r.target,
      r.screenshot?.id ?? "",
      r.detail?.reasonCode ?? "",
      r.detail,
    ];
    lines.push(row.map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function buildAuditExport(input, options = {}) {
  if (!Array.isArray(input)) throw new TypeError("buildAuditExport expects an array of receipts/events");
  const maxRecords = Number.isInteger(options.maxRecords) && options.maxRecords > 0 ? Math.min(options.maxRecords, 50000) : MAX_RECORDS;
  if (input.length > maxRecords) {
    throw new RangeError(`audit export exceeds maximum of ${maxRecords} records`);
  }
  const records = input.map((item, index) => normalizeAuditRecord(item, index));
  const metadata = Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    recordCount: records.length,
    redacted: true,
    screenshotsRedacted: true,
    generatedAt: options.generatedAt ? validTime(options.generatedAt) : null,
    truncated: false,
  });
  const payload = { metadata, records };
  const json = `${stableStringify(payload, 2)}\n`;
  const csv = recordsToCsv(records);
  return Object.freeze({ json, csv, records, metadata });
}

function createAuditExporter(defaults = {}) {
  const base = {
    maxRecords: defaults.maxRecords,
    generatedAt: defaults.generatedAt,
  };
  function build(records, options = {}) {
    return buildAuditExport(records, { ...base, ...options });
  }
  function toJson(records, options = {}) {
    return build(records, options).json;
  }
  function toCsv(records, options = {}) {
    return build(records, options).csv;
  }
  return Object.freeze({ build, toJson, toCsv, redactValue, normalizeRecord: normalizeAuditRecord });
}

module.exports = {
  SCHEMA_VERSION,
  REDACTED,
  CSV_COLUMNS,
  MAX_RECORDS,
  redactValue,
  redactString,
  redactUrl,
  redactScreenshot,
  redactSecrets: redactValue,
  isSensitiveKey,
  normalizeAuditRecord,
  stableStringify,
  buildAuditExport,
  createAuditExporter,
};
