"use strict";

const CHARS_PER_TOKEN = 4;
const DEFAULT_TOOL_LIMIT = 32000;

const estimateTokens = (value) => {
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  return text ? Math.ceil(text.length / CHARS_PER_TOKEN) : 0;
};

const normalized = (value) => String(value ?? "").replace(/\r\n?/g, "\n").trim();

/** Stable prompt sections: remove exact duplicates while preserving priority order. */
function compileSections(sections, { maxChars = Infinity } = {}) {
  const seen = new Set();
  const kept = [];
  let chars = 0;
  let truncated = false;
  for (const section of Array.isArray(sections) ? sections : []) {
    const text = normalized(section?.text);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const prefix = kept.length ? "\n\n" : "";
    const room = Math.max(0, Number.isFinite(maxChars) ? maxChars - chars - prefix.length : Infinity);
    if (room <= 0) { truncated = true; break; }
    const clipped = text.length > room ? text.slice(0, room).trimEnd() : text;
    kept.push({ ...section, text: clipped, chars: clipped.length });
    chars += prefix.length + clipped.length;
    if (clipped.length < text.length) { truncated = true; break; }
  }
  return { sections: kept, text: kept.map((section) => section.text).join("\n\n"), chars, estimatedTokens: Math.ceil(chars / CHARS_PER_TOKEN), truncated };
}

/** Keep the useful beginning and ending of very large line-oriented output. */
function compactToolText(value, { maxChars = DEFAULT_TOOL_LIMIT } = {}) {
  const text = typeof value === "string" ? value : String(value ?? "");
  if (text.length <= maxChars) return { text, compacted: false, originalChars: text.length, chars: text.length };
  const lines = text.split("\n");
  const headChars = Math.floor(maxChars * 0.58);
  const tailChars = Math.floor(maxChars * 0.34);
  let head = text.slice(0, headChars);
  let tail = text.slice(-tailChars);
  const headBreak = head.lastIndexOf("\n");
  const tailBreak = tail.indexOf("\n");
  if (headBreak > headChars * 0.6) head = head.slice(0, headBreak);
  if (tailBreak > 0 && tailBreak < tail.length * 0.4) tail = tail.slice(tailBreak + 1);
  const omitted = Math.max(0, lines.length - head.split("\n").length - tail.split("\n").length);
  const marker = `\n\n[tool output compacted: ${omitted} line(s) omitted; request a narrower range for exact details]\n\n`;
  const compacted = `${head}${marker}${tail}`;
  return { text: compacted, compacted: true, originalChars: text.length, chars: compacted.length, omittedLines: omitted };
}

module.exports = { CHARS_PER_TOKEN, DEFAULT_TOOL_LIMIT, estimateTokens, compileSections, compactToolText };
