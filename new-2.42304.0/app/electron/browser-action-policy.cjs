"use strict";

const RULES = [
  { code: "delete", pattern: /\b(delete|remove|erase|revoke|destroy|discard|cancel subscription|unsubscribe|deactivate|close account|wipe)\b/i },
  { code: "send", pattern: /\b(send|submit|post|publish|share|invite|reply|message|email|comment|upload|transfer|confirm order)\b/i },
  { code: "purchase", pattern: /\b(buy|purchase|checkout|order|pay|subscribe|upgrade|donate)\b/i },
  { code: "security", pattern: /\b(password|passkey|mfa|two[- ]factor|security|api key|token|permission|authorize|connect account|grant access|allow access|change role|one[- ]time code|otp|passcode|verify identity)\b/i },
];

const MAX_LABEL = 240;
const clean = (value) => String(value == null ? "" : value).replace(/\s+/g, " ").trim();

// Only the path/host of a URL or form action enters classification; query strings and fragments never do.
function safeUrlText(value) {
  const text = clean(value);
  if (!text) return "";
  try {
    const parsed = new URL(text, "http://local.invalid");
    return `${parsed.hostname === "local.invalid" ? "" : parsed.hostname} ${parsed.pathname}`.replace(/\s+/g, " ").trim().slice(0, 240);
  } catch {
    return text.split(/[?#]/)[0].slice(0, 240);
  }
}

function addText(parts, value) {
  if (value == null) return;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    const text = clean(value);
    if (text) parts.push(text.slice(0, 240));
  }
}

function classifyBrowserAction(target, context = {}) {
  const ctx = context && typeof context === "object" ? context : {};
  const targetText = typeof target === "string" ? clean(target) : "";
  const parts = [];
  let primaryLabel = "";
  if (targetText) {
    parts.push(targetText);
    primaryLabel = targetText;
  } else if (target && typeof target === "object") {
    for (const key of ["label", "text", "name", "placeholder", "title", "ariaLabel", "id", "type", "tag", "role", "autocomplete"]) {
      addText(parts, target[key]);
      if (!primaryLabel && typeof target[key] === "string" && clean(target[key])) primaryLabel = clean(target[key]);
    }
    if (Array.isArray(target.labels)) addText(parts, target.labels.join(" "));
  } else if (target != null) {
    addText(parts, target);
  }

  for (const key of ["label", "text", "name", "id", "placeholder", "type", "autocomplete", "tag", "role", "formText", "title"]) addText(parts, ctx[key]);
  const actionText = safeUrlText(ctx.formAction);
  if (actionText) parts.push(actionText);
  if (ctx.formMethod) addText(parts, String(ctx.formMethod).toLowerCase());

  const dialog = ctx.dialog;
  if (dialog === true) parts.push("dialog");
  else if (typeof dialog === "string") addText(parts, dialog);
  else if (dialog && typeof dialog === "object") {
    for (const key of ["role", "label", "text"]) addText(parts, dialog[key]);
    if (Array.isArray(dialog.buttons)) addText(parts, dialog.buttons.slice(0, 12).join(" "));
  }
  addText(parts, ctx.dialogRole);
  addText(parts, ctx.dialogLabel);
  addText(parts, ctx.dialogText);

  const urlText = safeUrlText(ctx.url || ctx.pageUrl);
  if (urlText) parts.push(urlText);

  const text = parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 800);
  const labelText = (primaryLabel || clean(ctx.label || ctx.name || ctx.formText) || text).slice(0, MAX_LABEL);
  const rule = RULES.find(({ pattern }) => pattern.test(text));
  if (rule) return { code: rule.code, label: labelText || "browser control" };
  // A form POST without a matching keyword is still a state-changing submission; GET search forms stay automatic.
  if (ctx.formSubmission === true && /post/i.test(String(ctx.formMethod || ""))) {
    return { code: "send", label: labelText || "form submission" };
  }
  return null;
}

module.exports = { classifyBrowserAction };
