"use strict";

// Unified Browser / Computer activity center.
// Normalizes, redacts, bounds and filters activity events from both surfaces so
// the renderer and audit/analytics consumers observe one consistent timeline.

const crypto = require("node:crypto");
const { redactValue, redactString, redactUrl } = require("./audit-export.cjs");

const ACTIVITY_SCHEMA_VERSION = 1;
const MAX_ACTIVITY_EVENTS = 500;
const MAX_STRING = 240;
const SURFACES = new Set(["browser", "computer", "workflow", "system"]);
const STATUSES = new Set(["running", "completed", "failed", "blocked", "waiting_user", "cancelled", "denied"]);
const APPROVALS = new Set(["none", "required", "granted", "denied", "takeover"]);

function cleanText(value, max = MAX_STRING) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function cleanNumber(value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

function normalizeSurface(value) {
  const raw = cleanText(value, 24).toLowerCase();
  if (SURFACES.has(raw)) return raw;
  if (raw === "preview") return "browser";
  if (raw === "cu" || raw === "windows") return "computer";
  return "system";
}

function normalizeStatus(value, fallback = "completed") {
  const raw = cleanText(value, 32).toLowerCase();
  if (STATUSES.has(raw)) return raw;
  if (raw === "ok" || raw === "success" || raw === "done" || raw === "allowed") return "completed";
  if (raw === "error" || raw === "failure" || raw === "refused" || raw === "aborted") return raw === "aborted" ? "cancelled" : "failed";
  if (raw === "waiting" || raw === "takeover" || raw === "user_control") return "waiting_user";
  if (raw === "pending" || raw === "retrying" || raw === "active") return "running";
  return fallback;
}

function normalizeApproval(value) {
  if (value && typeof value === "object") {
    if (value.takeover === true || value.mode === "takeover") return "takeover";
    if (value.granted === true) return "granted";
    if (value.granted === false && value.required === true) return "denied";
    if (value.required === true) return "required";
    return "none";
  }
  const raw = cleanText(value, 24).toLowerCase();
  if (APPROVALS.has(raw)) return raw;
  if (raw === "approved" || raw === "yes") return "granted";
  if (raw === "pending") return "required";
  return "none";
}

function normalizeKind(value) {
  const raw = cleanText(value, 48).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_");
  return raw.slice(0, 48) || "activity";
}

function normalizeActivityEvent(input, { now = () => Date.now(), index = 0 } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("activity event must be an object");
  }
  const safe = redactValue(input);
  const at = cleanNumber(safe.at ?? safe.time ?? safe.timestamp, { min: 0 }) ?? now();
  const rawId = safe.id ?? safe.eventId ?? safe.receiptId;
  const id = rawId !== undefined && cleanText(rawId, 120)
    ? cleanText(rawId, 120)
    : `act_${crypto.createHash("sha256").update(`${index}|${at}|${normalizeSurface(safe.surface)}|${normalizeKind(safe.kind || safe.action)}`).digest("hex").slice(0, 16)}`;
  const surface = normalizeSurface(safe.surface);
  const kind = normalizeKind(safe.kind || safe.action || safe.tool);
  const status = normalizeStatus(safe.status ?? safe.outcome, safe.running === true ? "running" : "completed");
  const risk = cleanText(safe.risk, 24).toLowerCase();
  const duration = cleanNumber(safe.durationMs ?? safe.duration, { min: 0, max: 24 * 60 * 60 * 1000 });
  const event = {
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    id,
    at,
    surface,
    kind,
    status,
    summary: redactString(cleanText(safe.summary ?? safe.label ?? safe.action ?? kind, 200), 200),
    ...(cleanText(safe.sessionId, 120) ? { sessionId: cleanText(safe.sessionId, 120) } : {}),
    ...(cleanText(safe.tabId, 120) ? { tabId: cleanText(safe.tabId, 120) } : {}),
    ...(cleanText(safe.workflowId, 120) ? { workflowId: cleanText(safe.workflowId, 120) } : {}),
    ...(Number.isInteger(safe.stepIndex) && safe.stepIndex >= 0 ? { stepIndex: safe.stepIndex } : {}),
    ...(cleanText(safe.target, 200) ? { target: redactString(cleanText(safe.target, 200), 200) } : {}),
    ...(cleanText(safe.url, 512) ? { url: redactUrl(cleanText(safe.url, 512)) } : {}),
    ...(cleanText(safe.app, 120) ? { app: cleanText(safe.app, 120) } : {}),
    ...(cleanText(safe.model, 120) ? { model: cleanText(safe.model, 120) } : {}),
    ...(risk ? { risk } : {}),
    approval: normalizeApproval(safe.approval),
    verified: safe.verified === true,
    ...(duration !== null ? { durationMs: Math.round(duration) } : {}),
    ...(cleanText(safe.screenshotId, 120) ? { screenshotId: cleanText(safe.screenshotId, 120) } : {}),
    ...(cleanText(safe.reason, 240) ? { reason: redactString(cleanText(safe.reason, 240), 240) } : {}),
    ...(safe.meta && typeof safe.meta === "object" && !Array.isArray(safe.meta) ? { meta: redactValue(safe.meta) } : {}),
  };
  return event;
}

function previewReceiptToActivity(sessionId, receipt, tabId) {
  if (!receipt || typeof receipt !== "object") return null;
  return {
    id: receipt.id,
    at: receipt.at,
    surface: "browser",
    kind: receipt.kind || receipt.action || "activity",
    status: receipt.failed === true ? "failed" : receipt.blocked === true ? "blocked" : receipt.status === "waiting_user" ? "waiting_user" : "completed",
    summary: receipt.summary || receipt.label || receipt.kind || "Browser action",
    sessionId,
    ...(tabId ? { tabId } : {}),
    target: receipt.target ?? undefined,
    url: receipt.afterUrl ?? receipt.url,
    risk: receipt.risk ?? undefined,
    approval: receipt.approval ?? (receipt.approved === true ? "granted" : receipt.requiresApproval === true ? "required" : "none"),
    verified: receipt.verified === true,
    durationMs: receipt.durationMs,
    screenshotId: receipt.screenshotId,
    reason: receipt.reason,
    meta: receipt.synthetic === true ? { synthetic: true } : undefined,
  };
}

function activityEventsFromPreviewState(sessionId, state) {
  const events = [];
  if (!state || typeof state !== "object") return events;
  const tabId = state.activeTabId || state.page?.tabId || undefined;
  const receipts = Array.isArray(state.actionReceipts) ? state.actionReceipts : [];
  for (const receipt of receipts.slice(-100)) {
    const event = previewReceiptToActivity(sessionId, receipt, tabId);
    if (event) events.push(event);
  }
  const takeover = state.takeover;
  if (takeover && typeof takeover === "object" && takeover.id) {
    events.push({
      id: `takeover:${takeover.id}`,
      at: takeover.createdAt || takeover.at || Date.now(),
      surface: "browser",
      kind: "takeover",
      status: normalizeStatus(takeover.status === "waiting_user" ? "waiting_user" : takeover.status === "user_control" ? "waiting_user" : takeover.status === "cancelled" ? "cancelled" : takeover.status === "expired" ? "cancelled" : "completed"),
      summary: takeover.automatic === true ? "Automatic browser takeover" : "Browser takeover requested",
      sessionId,
      ...(tabId ? { tabId } : {}),
      url: takeover.url,
      approval: "takeover",
      reason: takeover.reason,
    });
  }
  return events;
}

function matchesFilters(event, filters = {}) {
  const surface = filters.surface && filters.surface !== "all" ? String(filters.surface).toLowerCase() : null;
  if (surface && event.surface !== surface) return false;
  const status = filters.status && filters.status !== "all" ? String(filters.status).toLowerCase() : null;
  if (status && event.status !== status) return false;
  if (filters.sessionId && event.sessionId !== String(filters.sessionId)) return false;
  if (filters.kind && event.kind !== String(filters.kind).toLowerCase()) return false;
  const query = cleanText(filters.query, 120).toLowerCase();
  if (query) {
    const haystack = [event.kind, event.summary, event.target, event.url, event.app, event.reason, event.sessionId]
      .filter(Boolean).join(" ").toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  return true;
}

function countBy(events) {
  const counts = { total: events.length, browser: 0, computer: 0, workflow: 0, system: 0, running: 0, failed: 0, blocked: 0, waiting_user: 0, verified: 0 };
  for (const event of events) {
    if (event.surface in counts) counts[event.surface] += 1;
    if (event.status in counts) counts[event.status] += 1;
    if (event.verified === true) counts.verified += 1;
  }
  return counts;
}

function createActivityCenterStore(options = {}) {
  const maxEvents = Number.isInteger(options.maxEvents) && options.maxEvents > 0
    ? Math.min(options.maxEvents, 5000)
    : MAX_ACTIVITY_EVENTS;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const listeners = new Set();
  let events = [];
  let sequence = 0;

  function emit() {
    for (const listener of listeners) {
      try { listener(snapshot()); } catch { /* listener failures must not break recording */ }
    }
  }

  function record(input) {
    const event = normalizeActivityEvent(input, { now, index: sequence++ });
    // Replace an existing event id (live status update) instead of duplicating rows.
    const existing = events.findIndex((item) => item.id === event.id);
    if (existing !== -1) events[existing] = event;
    else events.push(event);
    if (events.length > maxEvents) events = events.slice(-maxEvents);
    emit();
    return { ...event };
  }

  function recordMany(list) {
    if (!Array.isArray(list)) return [];
    const added = [];
    for (const input of list.slice(0, maxEvents)) {
      try { added.push(record(input)); } catch { /* skip malformed entries */ }
    }
    return added;
  }

  function list(filters = {}) {
    const limit = Number.isInteger(filters.limit) && filters.limit >= 0 ? Math.min(filters.limit, maxEvents) : maxEvents;
    return events
      .filter((event) => matchesFilters(event, filters))
      .slice()
      .sort((a, b) => (b.at - a.at) || (b.id.localeCompare(a.id)))
      .slice(0, limit)
      .map((event) => ({ ...event }));
  }

  function snapshot(filters = {}) {
    const countEvents = events;
    return {
      schemaVersion: ACTIVITY_SCHEMA_VERSION,
      generatedAt: now(),
      counts: countBy(countEvents),
      events: list(filters),
      filtered: Boolean(
        (filters.surface && filters.surface !== "all") || (filters.status && filters.status !== "all") ||
        filters.sessionId || filters.kind || (typeof filters.query === "string" && filters.query.trim())
      ),
      recoveredFromCorruption: false,
    };
  }

  function clear() {
    events = [];
    emit();
    return true;
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    record,
    recordMany,
    list,
    snapshot,
    clear,
    subscribe,
    get size() { return events.length; },
  };
}

module.exports = {
  ACTIVITY_SCHEMA_VERSION,
  MAX_ACTIVITY_EVENTS,
  normalizeActivityEvent,
  previewReceiptToActivity,
  activityEventsFromPreviewState,
  matchesFilters,
  createActivityCenterStore,
};
