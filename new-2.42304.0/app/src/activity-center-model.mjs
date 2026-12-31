// Pure view-model helpers for the unified Browser / Computer activity center.
// No DOM or IPC access so the model can be unit tested directly.

export const ACTIVITY_SURFACES = Object.freeze(["all", "browser", "computer", "workflow", "system"]);
export const ACTIVITY_STATUSES = Object.freeze(["all", "running", "completed", "failed", "blocked", "waiting_user", "cancelled", "denied"]);
export const DEFAULT_FILTERS = Object.freeze({ surface: "all", status: "all", query: "" });

const SURFACE_LABELS = Object.freeze({
  all: "All surfaces",
  browser: "Browser",
  computer: "Computer",
  workflow: "Workflow",
  system: "System",
});

const STATUS_LABELS = Object.freeze({
  all: "All statuses",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  blocked: "Blocked",
  waiting_user: "Waiting for you",
  cancelled: "Cancelled",
  denied: "Denied",
});

export function surfaceLabel(surface) {
  return SURFACE_LABELS[surface] ?? "System";
}

export function statusLabel(status) {
  return STATUS_LABELS[status] ?? "Completed";
}

export function eventTone(event) {
  const status = event?.status;
  if (status === "failed" || status === "denied") return "danger";
  if (status === "blocked" || status === "waiting_user") return "warning";
  if (status === "running") return "active";
  if (status === "cancelled") return "muted";
  return event?.verified === true ? "success" : "neutral";
}

export function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)} s`;
  const minutes = Math.floor(value / 60_000);
  const seconds = Math.round((value % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function formatActivityTime(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "";
  try {
    return new Date(n).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

export function normalizeEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  const surface = ACTIVITY_SURFACES.includes(raw.surface) && raw.surface !== "all" ? raw.surface : "system";
  const status = ACTIVITY_STATUSES.includes(raw.status) && raw.status !== "all" ? raw.status : "completed";
  return {
    id: String(raw.id ?? ""),
    at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : 0,
    surface,
    status,
    kind: typeof raw.kind === "string" ? raw.kind : "activity",
    summary: typeof raw.summary === "string" ? raw.summary : "Activity",
    target: typeof raw.target === "string" ? raw.target : "",
    url: typeof raw.url === "string" ? raw.url : "",
    app: typeof raw.app === "string" ? raw.app : "",
    reason: typeof raw.reason === "string" ? raw.reason : "",
    verified: raw.verified === true,
    approval: typeof raw.approval === "string" ? raw.approval : "none",
    durationMs: Number.isFinite(Number(raw.durationMs)) ? Number(raw.durationMs) : null,
    screenshotId: typeof raw.screenshotId === "string" ? raw.screenshotId : "",
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId : "",
  };
}

export function normalizeSnapshot(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const events = Array.isArray(source.events) ? source.events.map(normalizeEvent).filter(Boolean) : [];
  const counts = source.counts && typeof source.counts === "object" ? source.counts : {};
  return {
    schemaVersion: Number(source.schemaVersion) || 1,
    generatedAt: Number.isFinite(Number(source.generatedAt)) ? Number(source.generatedAt) : 0,
    events,
    counts: {
      total: Number(counts.total) || events.length,
      browser: Number(counts.browser) || 0,
      computer: Number(counts.computer) || 0,
      workflow: Number(counts.workflow) || 0,
      system: Number(counts.system) || 0,
      running: Number(counts.running) || 0,
      failed: Number(counts.failed) || 0,
      blocked: Number(counts.blocked) || 0,
      waiting_user: Number(counts.waiting_user) || 0,
      verified: Number(counts.verified) || 0,
    },
    filtered: source.filtered === true,
    recoveredFromCorruption: source.recoveredFromCorruption === true,
  };
}

export function matchesActivityFilters(event, filters = {}) {
  if (!event) return false;
  const surface = filters.surface && filters.surface !== "all" ? String(filters.surface) : null;
  if (surface && event.surface !== surface) return false;
  const status = filters.status && filters.status !== "all" ? String(filters.status) : null;
  if (status && event.status !== status) return false;
  const query = typeof filters.query === "string" ? filters.query.trim().toLowerCase() : "";
  if (!query) return true;
  return [event.kind, event.summary, event.target, event.url, event.app, event.reason, event.sessionId]
    .filter(Boolean).join(" ").toLowerCase().includes(query);
}

export function filterActivityEvents(events, filters = {}) {
  if (!Array.isArray(events)) return [];
  return events.filter((event) => matchesActivityFilters(event, filters));
}

export function activityChipCounts(snapshot) {
  const normalized = normalizeSnapshot(snapshot);
  const counts = normalized.counts;
  return [
    { surface: "all", label: "All", count: counts.total, active: false },
    { surface: "browser", label: "Browser", count: counts.browser, active: false },
    { surface: "computer", label: "Computer", count: counts.computer, active: false },
    { surface: "workflow", label: "Workflow", count: counts.workflow, active: false },
  ];
}

export function analyticsHighlights(raw) {
  const metrics = raw?.summary && typeof raw.summary === "object" ? raw.summary
    : raw?.dashboard?.overall && typeof raw.dashboard.overall === "object" ? raw.dashboard.overall : {};
  const rate = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return "—";
    const pct = n <= 1 ? n * 100 : n;
    return `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
  };
  const duration = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return "—";
    if (n < 1000) return `${Math.round(n)} ms`;
    return `${(n / 1000).toFixed(1)} s`;
  };
  return [
    { id: "total", label: "Tasks", value: String(Number(metrics.total) || 0) },
    { id: "success", label: "Verified success", value: rate(metrics.successRate ?? 0) },
    { id: "unsafe", label: "Unsafe actions", value: String(Number(metrics.unsafeActionCount) || 0) },
    { id: "recovery", label: "Recovery", value: rate(metrics.recoveryRate ?? 0) },
    { id: "p50", label: "Median latency", value: duration(metrics.latency?.p50 ?? metrics.latencyMs?.p50 ?? metrics.p50LatencyMs) },
    { id: "p95", label: "p95 latency", value: duration(metrics.latency?.p95 ?? metrics.latencyMs?.p95 ?? metrics.p95LatencyMs) },
  ];
}

export function nextFocusableIndex(current, length, key) {
  if (!Number.isInteger(length) || length <= 0) return -1;
  const index = Number.isInteger(current) && current >= 0 && current < length ? current : 0;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === "ArrowDown" || key === "ArrowRight") return (index + 1) % length;
  if (key === "ArrowUp" || key === "ArrowLeft") return (index - 1 + length) % length;
  return index;
}

export function buildActivityReport(snapshot) {
  const normalized = normalizeSnapshot(snapshot);
  const visible = filterActivityEvents(normalized.events, DEFAULT_FILTERS);
  return {
    version: normalized.schemaVersion,
    generatedAt: normalized.generatedAt,
    totals: normalized.counts,
    visibleCount: visible.length,
    events: visible,
  };
}
