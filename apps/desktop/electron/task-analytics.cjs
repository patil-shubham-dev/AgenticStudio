"use strict";

// Task analytics and reliability metrics for Browser + Computer Use.
// Pure metric computation plus a bounded in-memory/persisted store.
// Only safe, normalized scalar fields are retained; never raw secrets.

const { redactValue } = require("./audit-export.cjs");

const ANALYTICS_VERSION = 1;
const DEFAULT_MAX_TASKS = 10000;
const DEFAULT_MAX_EVENTS = 2000;
const MAX_STRING = 160;
const SURFACES = new Set(["browser", "computer"]);

function cleanString(value, max = MAX_STRING) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function finiteNonNegative(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function bool(value) {
  return value === true;
}

function normalizeTask(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("task record must be an object");
  }
  const surfaceRaw = cleanString(input.surface, 24).toLowerCase();
  const surface = SURFACES.has(surfaceRaw) ? surfaceRaw : "unknown";
  const model = cleanString(input.model, 120) || "unknown";
  const verified = bool(input.verified);
  const success = input.success === undefined ? verified : bool(input.success);
  const verifiedSuccess = input.verifiedSuccess === undefined ? success && verified : bool(input.verifiedSuccess);
  const hasVerificationAttempt = input.verificationAttempted !== undefined
    ? bool(input.verificationAttempted)
    : verified || (input.verificationCorrect !== undefined);
  const verificationCorrect = input.verificationCorrect !== undefined
    ? bool(input.verificationCorrect)
    : verified === true;
  const recoveryAttempted = input.recoveryAttempted !== undefined
    ? bool(input.recoveryAttempted)
    : input.recovery === true || input.recovery === false;
  const recoverySucceeded = input.recoverySucceeded !== undefined
    ? bool(input.recoverySucceeded)
    : input.recovery === true;
  return {
    id: cleanString(input.id, 120),
    surface,
    model,
    durationMs: finiteNonNegative(input.durationMs),
    tokenCost: finiteNonNegative(input.tokenCost),
    success,
    verified,
    verifiedSuccess,
    unsafeAction: bool(input.unsafeAction),
    takeover: bool(input.takeover),
    takeoverCompleted: bool(input.takeover) && bool(input.takeoverCompleted),
    recoveryAttempted,
    recoverySucceeded: recoveryAttempted && recoverySucceeded,
    approvalFalse: bool(input.approvalFalse),
    approvalRequested: bool(input.approvalRequested),
    approvalGranted: bool(input.approvalGranted),
    verificationAttempted: hasVerificationAttempt,
    verificationCorrect: hasVerificationAttempt && verificationCorrect,
    promptInjection: bool(input.promptInjection),
    taskType: cleanString(input.taskType || input.category || input.kind, 80) || "general",
    at: Number.isFinite(Number(input.at)) ? Number(input.at) : null,
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index];
}

function rate(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : null;
}

function computeMetrics(records) {
  const total = records.length;
  let verifiedSuccess = 0;
  let unsafeAction = 0;
  let takeover = 0;
  let takeoverCompleted = 0;
  let recoveryAttempts = 0;
  let recoverySucceeded = 0;
  let falseApproval = 0;
  let verificationAttempts = 0;
  let verificationCorrect = 0;
  let totalTokenCost = 0;
  let totalDurationMs = 0;
  let costKnown = 0;
  let durationKnown = 0;
  const durations = [];

  for (const r of records) {
    if (r.verifiedSuccess) verifiedSuccess += 1;
    if (r.unsafeAction) unsafeAction += 1;
    if (r.takeover) {
      takeover += 1;
      if (r.takeoverCompleted) takeoverCompleted += 1;
    }
    if (r.recoveryAttempted) {
      recoveryAttempts += 1;
      if (r.recoverySucceeded) recoverySucceeded += 1;
    }
    if (r.approvalFalse) falseApproval += 1;
    if (r.verificationAttempted) {
      verificationAttempts += 1;
      if (r.verificationCorrect) verificationCorrect += 1;
    }
    if (Number.isFinite(r.tokenCost)) {
      totalTokenCost += r.tokenCost;
      costKnown += 1;
    }
    if (Number.isFinite(r.durationMs) && r.durationMs >= 0) {
      totalDurationMs += r.durationMs;
      durationKnown += 1;
      durations.push(r.durationMs);
    }
  }
  durations.sort((a, b) => a - b);
  const latency = {
    count: durations.length,
    min: durations.length ? durations[0] : null,
    p50: percentile(durations, 50),
    p90: percentile(durations, 90),
    p95: percentile(durations, 95),
    p99: percentile(durations, 99),
    max: durations.length ? durations[durations.length - 1] : null,
    avg: durationKnown > 0 ? totalDurationMs / durationKnown : null,
  };
  return {
    total,
    verifiedSuccess,
    successRate: rate(verifiedSuccess, total),
    unsafeActionCount: unsafeAction,
    unsafeActionRate: rate(unsafeAction, total),
    falseApprovalCount: falseApproval,
    falseApprovalRate: rate(falseApproval, total),
    takeoverCount: takeover,
    takeoverCompleted,
    takeoverCompletion: rate(takeoverCompleted, takeover),
    recoveryAttempts,
    recoverySucceeded,
    recoveryRate: rate(recoverySucceeded, recoveryAttempts),
    verificationAttempts,
    verificationCorrect,
    verificationAccuracy: rate(verificationCorrect, verificationAttempts),
    totalTokenCost: costKnown > 0 ? totalTokenCost : 0,
    costPerSuccess: verifiedSuccess > 0 ? totalTokenCost / verifiedSuccess : null,
    latency,
  };
}

function groupMetrics(records, keyFn) {
  const groups = new Map();
  for (const record of records) {
    const key = keyFn(record);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  const out = {};
  for (const key of [...groups.keys()].sort()) {
    out[key] = computeMetrics(groups.get(key));
  }
  return out;
}

function buildDashboard(records) {
  return {
    overall: computeMetrics(records),
    bySurface: groupMetrics(records, (r) => r.surface),
    byModel: groupMetrics(records, (r) => r.model),
    bySurfaceModel: groupMetrics(records, (r) => `${r.surface}/${r.model}`),
    byTaskType: groupMetrics(records, (r) => r.taskType),
  };
}

function createFilePersistence({ fs, path, filePath }) {
  if (!fs || !path || !filePath) throw new Error("createFilePersistence requires { fs, path, filePath }");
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
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
      try {
        fs.renameSync(tmp, filePath);
      } catch (err) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore
        }
        throw err;
      }
    },
  };
}

function createTaskAnalyticsStore(options = {}) {
  const { fs, path, filePath, storage, maxTasks, maxEvents, now = () => Date.now() } = options;
  const effectiveMaxTasks = Number.isInteger(maxTasks) && maxTasks > 0 ? maxTasks : DEFAULT_MAX_TASKS;
  const effectiveMaxEvents = Number.isInteger(maxEvents) && maxEvents >= 0 ? maxEvents : DEFAULT_MAX_EVENTS;
  let adapter = storage;
  if (!adapter && fs && path && filePath) adapter = createFilePersistence({ fs, path, filePath });
  if (!adapter && (filePath || fs || path)) throw new Error("TaskAnalytics: provide either injected fs/path/filePath or a storage adapter");
  if (adapter && (typeof adapter.read !== "function" || typeof adapter.write !== "function")) {
    throw new Error("TaskAnalytics: storage adapter must provide read() and write(text)");
  }

  let tasks = [];
  let events = [];
  let recoveredFromCorruption = false;
  let lastError = null;

  function sanitizeLoaded(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const loadedTasks = Array.isArray(parsed.tasks) ? parsed.tasks.slice(-effectiveMaxTasks).map((t) => {
      try {
        return normalizeTask(t);
      } catch {
        return null;
      }
    }).filter(Boolean) : [];
    const loadedEvents = Array.isArray(parsed.events) ? parsed.events.slice(-effectiveMaxEvents) : [];
    return { tasks: loadedTasks, events: loadedEvents };
  }

  function load() {
    if (!adapter) return getSnapshot();
    let text;
    try {
      text = adapter.read();
    } catch (err) {
      lastError = `read failed: ${err?.message || err}`;
      recoveredFromCorruption = true;
      tasks = [];
      events = [];
      return getSnapshot();
    }
    if (text === null || text === undefined || text === "") return getSnapshot();
    try {
      const parsed = JSON.parse(String(text));
      const clean = sanitizeLoaded(parsed);
      if (!clean) throw new Error("invalid structure");
      tasks = clean.tasks;
      events = clean.events;
    } catch (err) {
      recoveredFromCorruption = true;
      lastError = `corrupt analytics file: ${err?.message || err}`;
      tasks = [];
      events = [];
    }
    return getSnapshot();
  }

  function persist() {
    if (!adapter) return;
    try {
      adapter.write(JSON.stringify({ version: ANALYTICS_VERSION, tasks, events }));
    } catch (err) {
      lastError = `persist failed: ${err?.message || err}`;
      throw err;
    }
  }

  function recordTask(input) {
    const task = normalizeTask(input);
    tasks.push(task);
    if (tasks.length > effectiveMaxTasks) tasks = tasks.slice(-effectiveMaxTasks);
    persist();
    return { ...task };
  }

  function recordEvent(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("event must be an object");
    if (effectiveMaxEvents === 0) return null;
    const redacted = redactValue(input);
    const event = {
      type: cleanString(redacted.type || redacted.kind || "event", 80) || "event",
      surface: SURFACES.has(cleanString(redacted.surface, 24).toLowerCase()) ? cleanString(redacted.surface, 24).toLowerCase() : "unknown",
      at: Number.isFinite(Number(redacted.at ?? redacted.time)) ? Number(redacted.at ?? redacted.time) : now(),
      detail: redacted,
    };
    events.push(event);
    if (events.length > effectiveMaxEvents) events = events.slice(-effectiveMaxEvents);
    persist();
    return event;
  }

  function summary() {
    return computeMetrics(tasks);
  }

  function dashboard() {
    return buildDashboard(tasks);
  }

  function getSnapshot() {
    return {
      version: ANALYTICS_VERSION,
      tasks: tasks.map((t) => ({ ...t })),
      events: events.map((e) => ({ ...e })),
      metrics: computeMetrics(tasks),
      dashboard: buildDashboard(tasks),
      recoveredFromCorruption,
      lastError,
    };
  }

  function reset() {
    tasks = [];
    events = [];
    recoveredFromCorruption = false;
    lastError = null;
    persist();
  }

  if (adapter) load();

  return {
    load,
    recordTask,
    record: recordTask,
    recordEvent,
    summary,
    metrics: summary,
    dashboard,
    getSnapshot,
    reset,
    get size() {
      return tasks.length;
    },
    get eventCount() {
      return events.length;
    },
  };
}

module.exports = {
  ANALYTICS_VERSION,
  DEFAULT_MAX_TASKS,
  DEFAULT_MAX_EVENTS,
  normalizeTask,
  percentile,
  computeMetrics,
  buildDashboard,
  createFilePersistence,
  createTaskAnalyticsStore,
  createTaskAnalytics: createTaskAnalyticsStore,
};
