"use strict";

// Cost-aware model routing. Pure function over a caller-supplied catalog.
// No network calls, no ambient state. Fails closed when no model satisfies
// quality, capability, sensitivity, and budget constraints.

const QUALITY_RANK = Object.freeze({ basic: 1, low: 1, medium: 2, standard: 2, high: 3, frontier: 4, max: 4 });
const SENSITIVITY_RANK = Object.freeze({ public: 0, internal: 1, confidential: 2, sensitive: 2, restricted: 3 });
const CAPABILITY_FLAGS = Object.freeze(["tools", "vision", "browser", "computer"]);
const MAX_TOKENS = 10000000;
const DEFAULT_MAX_CANDIDATES = 500;

function cleanString(value, max = 160) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

function qualityRank(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  const key = cleanString(value, 32).toLowerCase();
  return QUALITY_RANK[key] ?? null;
}

function sensitivityRank(value, fallback = null) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.min(3, Math.floor(value));
  const key = cleanString(value, 32).toLowerCase();
  return SENSITIVITY_RANK[key] ?? fallback;
}

function readTokenCost(model, direction) {
  const perTokenKeys = direction === "input"
    ? ["inputCostPerToken", "inputPerToken", "promptCostPerToken", "inputTokenCost"]
    : ["outputCostPerToken", "outputPerToken", "completionCostPerToken", "outputTokenCost"];
  const perMillionKeys = direction === "input"
    ? ["inputCostPerMillion", "inputCostPer1M", "promptCostPerMillion"]
    : ["outputCostPerMillion", "outputCostPer1M", "completionCostPerMillion"];
  for (const key of perTokenKeys) {
    if (model[key] !== undefined) {
      const n = Number(model[key]);
      return Number.isFinite(n) && n >= 0 ? n : null;
    }
  }
  for (const key of perMillionKeys) {
    if (model[key] !== undefined) {
      const n = Number(model[key]);
      return Number.isFinite(n) && n >= 0 ? n / 1000000 : null;
    }
  }
  // Generic nested shape: { pricing: { inputPerToken, outputPerToken } }
  if (model.pricing && typeof model.pricing === "object") {
    return readTokenCost(model.pricing, direction);
  }
  return null;
}

function normalizeModel(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { valid: false, reason: "model entry must be an object" };
  const id = cleanString(raw.id || raw.modelId || raw.name, 160);
  if (!id) return { valid: false, id: "", reason: "model id is required" };
  const inputCostPerToken = readTokenCost(raw, "input");
  const outputCostPerToken = readTokenCost(raw, "output");
  if (inputCostPerToken === null || outputCostPerToken === null) {
    return { valid: false, id, reason: "model must declare non-negative inputCostPerToken and outputCostPerToken" };
  }
  const quality = qualityRank(raw.qualityTier ?? raw.quality ?? raw.tier);
  if (quality === null) return { valid: false, id, reason: "model must declare a valid quality tier" };

  const capabilitySource = raw.capabilities;
  const capabilities = new Set();
  if (Array.isArray(capabilitySource)) {
    for (const cap of capabilitySource.slice(0, 64)) {
      const c = cleanString(cap, 40).toLowerCase();
      if (c) capabilities.add(c);
    }
  } else if (capabilitySource && typeof capabilitySource === "object") {
    for (const [k, v] of Object.entries(capabilitySource)) {
      if (v === true) capabilities.add(cleanString(k, 40).toLowerCase());
    }
  }
  // Direct boolean aliases: requiresVision model fields like `vision: true`
  for (const cap of [...CAPABILITY_FLAGS, "longContext", "json", "structuredOutput", "streaming"]) {
    if (raw[cap] === true) capabilities.add(cap.toLowerCase());
  }
  if (raw.supportsVision === true) capabilities.add("vision");
  if (raw.supportsTools === true) capabilities.add("tools");
  if (raw.supportsBrowser === true) capabilities.add("browser");
  if (raw.supportsComputer === true) capabilities.add("computer");

  const maxSensitivity = sensitivityRank(raw.maxSensitivity ?? raw.sensitivity ?? raw.maxDataSensitivity, 0);
  const maxInputTokens = Number.isFinite(Number(raw.maxInputTokens)) && Number(raw.maxInputTokens) > 0 ? Number(raw.maxInputTokens) : null;
  const maxOutputTokens = Number.isFinite(Number(raw.maxOutputTokens)) && Number(raw.maxOutputTokens) > 0 ? Number(raw.maxOutputTokens) : null;
  const availability = raw.available === false || raw.enabled === false || raw.deprecated === true ? false : true;
  return {
    valid: true,
    model: {
      id,
      inputCostPerToken,
      outputCostPerToken,
      qualityTier: quality,
      capabilityList: [...capabilities].sort(),
      capabilities,
      maxSensitivity,
      maxInputTokens,
      maxOutputTokens,
      available: availability,
    },
  };
}

function normalizeProfile(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, errors: ["task profile must be an object"] };
  }
  const errors = [];
  const complexityRaw = raw.complexityTier ?? raw.complexity ?? raw.qualityTier ?? raw.minQualityTier;
  let requiredQuality = qualityRank(complexityRaw);
  if (complexityRaw === undefined || complexityRaw === null || complexityRaw === "") requiredQuality = 2;
  if (requiredQuality === null) errors.push("complexityTier must be basic/low/medium/standard/high/frontier or a number");

  const inputRaw = raw.estimatedInputTokens ?? raw.inputTokens ?? 0;
  const outputRaw = raw.estimatedOutputTokens ?? raw.outputTokens ?? 0;
  const estimatedInputTokens = Number(inputRaw);
  const estimatedOutputTokens = Number(outputRaw);
  if (!Number.isFinite(estimatedInputTokens) || estimatedInputTokens < 0 || estimatedInputTokens > MAX_TOKENS) errors.push("estimatedInputTokens must be a finite token count within bounds");
  if (!Number.isFinite(estimatedOutputTokens) || estimatedOutputTokens < 0 || estimatedOutputTokens > MAX_TOKENS) errors.push("estimatedOutputTokens must be a finite token count within bounds");

  const sensitivityRaw = raw.sensitivity ?? "internal";
  const sensitivity = sensitivityRank(sensitivityRaw, null);
  if (sensitivity === null) errors.push("sensitivity must be public/internal/confidential/restricted");

  let budgetUsd = null;
  const budgetRaw = raw.budgetUsd ?? raw.budget;
  if (budgetRaw !== undefined && budgetRaw !== null) {
    budgetUsd = Number(budgetRaw);
    if (!Number.isFinite(budgetUsd) || budgetUsd < 0) errors.push("budget must be a non-negative USD amount");
  }

  const requiredCapabilities = new Set();
  for (const [flag, cap] of [["requiresTools", "tools"], ["requiresVision", "vision"], ["requiresBrowser", "browser"], ["requiresComputer", "computer"]]) {
    if (raw[flag] === true) requiredCapabilities.add(cap);
  }
  if (raw.requiresTools === true || raw.tools === true) requiredCapabilities.add("tools");
  if (raw.requiresVision === true || raw.vision === true) requiredCapabilities.add("vision");
  if (raw.requiresBrowser === true || raw.browser === true) requiredCapabilities.add("browser");
  if (raw.requiresComputer === true || raw.computer === true) requiredCapabilities.add("computer");
  if (Array.isArray(raw.requires) || Array.isArray(raw.requiredCapabilities)) {
    for (const cap of (raw.requires || raw.requiredCapabilities).slice(0, 32)) {
      const c = cleanString(cap, 40).toLowerCase();
      if (c) requiredCapabilities.add(c);
    }
  }
  for (const cap of raw.requires || []) {
    const c = cleanString(cap, 40).toLowerCase();
    if (c === "tools" || c === "vision" || c === "browser" || c === "computer") requiredCapabilities.add(c);
  }

  const allowModels = Array.isArray(raw.allowModels) ? raw.allowModels.map((m) => cleanString(m, 160)).filter(Boolean) : null;
  const denyModels = new Set(Array.isArray(raw.denyModels) ? raw.denyModels.map((m) => cleanString(m, 160)).filter(Boolean) : []);

  if (errors.length) return { valid: false, errors };
  return {
    valid: true,
    profile: {
      complexityTier: requiredQuality,
      estimatedInputTokens,
      estimatedOutputTokens,
      sensitivity,
      budgetUsd,
      requiredCapabilities: [...requiredCapabilities].sort(),
      allowModels: allowModels && allowModels.length ? new Set(allowModels) : null,
      denyModels,
    },
  };
}

function estimateCost(model, profile) {
  const input = profile.estimatedInputTokens * model.inputCostPerToken;
  const output = profile.estimatedOutputTokens * model.outputCostPerToken;
  const total = input + output;
  return Number.isFinite(total) && total >= 0 ? Math.round(total * 1e10) / 1e10 : null;
}

function roundUsd(n) {
  return Math.round(n * 1e6) / 1e6;
}

function routeModel(profileInput, catalogInput, options = {}) {
  const rationale = [];
  const profileResult = normalizeProfile(profileInput);
  if (!profileResult.valid) {
    return {
      ok: false,
      selected: null,
      modelId: null,
      estimatedCostUsd: null,
      rationale: ["invalid task profile", ...profileResult.errors],
      rejected: [],
      eligibleCount: 0,
    };
  }
  const profile = profileResult.profile;
  if (!Array.isArray(catalogInput)) {
    return {
      ok: false,
      selected: null,
      modelId: null,
      estimatedCostUsd: null,
      rationale: ["model catalog must be an array"],
      rejected: [],
      eligibleCount: 0,
    };
  }
  const maxCandidates = Number.isInteger(options.maxCandidates) && options.maxCandidates > 0 ? Math.min(options.maxCandidates, 5000) : DEFAULT_MAX_CANDIDATES;
  if (catalogInput.length > maxCandidates) {
    return {
      ok: false,
      selected: null,
      modelId: null,
      estimatedCostUsd: null,
      rationale: [`model catalog exceeds maximum candidate bound of ${maxCandidates}`],
      rejected: [],
      eligibleCount: 0,
    };
  }

  const rejected = [];
  const eligible = [];
  const seen = new Set();
  for (const raw of catalogInput) {
    const normalized = normalizeModel(raw);
    if (!normalized.valid) {
      rejected.push({ modelId: normalized.id || "(invalid)", reason: normalized.reason });
      continue;
    }
    const model = normalized.model;
    if (seen.has(model.id)) {
      rejected.push({ modelId: model.id, reason: "duplicate model id" });
      continue;
    }
    seen.add(model.id);
    if (!model.available) {
      rejected.push({ modelId: model.id, reason: "model is unavailable" });
      continue;
    }
    if (profile.allowModels && !profile.allowModels.has(model.id)) {
      rejected.push({ modelId: model.id, reason: "model is not in the allowed model list" });
      continue;
    }
    if (profile.denyModels.has(model.id)) {
      rejected.push({ modelId: model.id, reason: "model is denied for this task" });
      continue;
    }
    if (model.qualityTier < profile.complexityTier) {
      rejected.push({ modelId: model.id, reason: `quality tier below required tier (${model.qualityTier} < ${profile.complexityTier})` });
      continue;
    }
    const missingCaps = profile.requiredCapabilities.filter((cap) => !model.capabilities.has(cap));
    if (missingCaps.length) {
      rejected.push({ modelId: model.id, reason: `missing required capabilities: ${missingCaps.join(", ")}` });
      continue;
    }
    if (model.maxSensitivity < profile.sensitivity) {
      rejected.push({ modelId: model.id, reason: `model sensitivity ceiling (${model.maxSensitivity}) below task sensitivity (${profile.sensitivity})` });
      continue;
    }
    if (model.maxInputTokens !== null && profile.estimatedInputTokens > model.maxInputTokens) {
      rejected.push({ modelId: model.id, reason: `estimated input tokens exceed model limit (${model.maxInputTokens})` });
      continue;
    }
    if (model.maxOutputTokens !== null && profile.estimatedOutputTokens > model.maxOutputTokens) {
      rejected.push({ modelId: model.id, reason: `estimated output tokens exceed model limit (${model.maxOutputTokens})` });
      continue;
    }
    const cost = estimateCost(model, profile);
    if (cost === null) {
      rejected.push({ modelId: model.id, reason: "cost estimate is not finite" });
      continue;
    }
    if (profile.budgetUsd !== null && cost > profile.budgetUsd + 1e-12) {
      rejected.push({ modelId: model.id, reason: `estimated cost $${roundUsd(cost)} exceeds budget $${roundUsd(profile.budgetUsd)}` });
      continue;
    }
    eligible.push({ model, cost });
  }

  if (!eligible.length) {
    rationale.push("no model satisfies quality, capability, sensitivity, and budget constraints; failing closed");
    for (const r of rejected.slice(0, 50)) rationale.push(`${r.modelId}: ${r.reason}`);
    return {
      ok: false,
      selected: null,
      modelId: null,
      estimatedCostUsd: null,
      rationale,
      rejected,
      eligibleCount: 0,
    };
  }

  eligible.sort((a, b) => {
    if (a.cost !== b.cost) return a.cost - b.cost;
    if (a.model.qualityTier !== b.model.qualityTier) return b.model.qualityTier - a.model.qualityTier;
    return a.model.id.localeCompare(b.model.id);
  });
  const best = eligible[0];
  rationale.push(`selected cheapest eligible model ${best.model.id} at estimated $${roundUsd(best.cost)}`);
  rationale.push(`task requires quality>=${profile.complexityTier}, sensitivity<=${profile.sensitivity}, capabilities=[${profile.requiredCapabilities.join(",") || "none"}]${profile.budgetUsd !== null ? `, budget=$${roundUsd(profile.budgetUsd)}` : ""}`);
  if (profile.budgetUsd !== null) rationale.push(`selected cost is within budget ($${roundUsd(best.cost)} <= $${roundUsd(profile.budgetUsd)})`);
  rationale.push(`${eligible.length} of ${catalogInput.length} catalog entries eligible`);

  return {
    ok: true,
    selected: {
      id: best.model.id,
      inputCostPerToken: best.model.inputCostPerToken,
      outputCostPerToken: best.model.outputCostPerToken,
      qualityTier: best.model.qualityTier,
      capabilities: [...best.model.capabilityList],
      maxSensitivity: best.model.maxSensitivity,
    },
    modelId: best.model.id,
    estimatedCostUsd: roundUsd(best.cost),
    estimatedCostExact: best.cost,
    rationale,
    rejected,
    eligibleCount: eligible.length,
    eligible: eligible.map((e) => ({ modelId: e.model.id, estimatedCostUsd: roundUsd(e.cost) })),
  };
}

module.exports = {
  QUALITY_RANK,
  SENSITIVITY_RANK,
  normalizeModel,
  normalizeProfile,
  estimateCost,
  routeModel,
  selectModel: routeModel,
};
