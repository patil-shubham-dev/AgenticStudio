// WCAG 2.2 visual accessibility helpers and the high-contrast palette used by
// the Browser/Computer activity center and related agentic surfaces.

export const WCAG_AA_NORMAL = 4.5;
export const WCAG_AA_LARGE = 3;
export const WCAG_AA_NON_TEXT = 3;

// High-contrast palette: explicit, non-gradient, opaque surfaces with ink pairs
// chosen for >= 7:1 (AAA) on primary text and >= 4.5:1 on secondary text.
export const HIGH_CONTRAST_PALETTE = Object.freeze({
  light: Object.freeze({
    background: "#ffffff",
    surface: "#ffffff",
    text: "#111111",
    textMuted: "#3d3d3d",
    border: "#111111",
    accent: "#0037a6",
    accentText: "#ffffff",
    success: "#005a2b",
    warning: "#7a3e00",
    danger: "#9c1111",
    focus: "#111111",
  }),
  dark: Object.freeze({
    background: "#000000",
    surface: "#000000",
    text: "#ffffff",
    textMuted: "#e0e0e0",
    border: "#ffffff",
    accent: "#9cc7ff",
    accentText: "#000000",
    success: "#7ee2a8",
    warning: "#ffd166",
    danger: "#ff9e9e",
    focus: "#ffffff",
  }),
});

export const HIGH_CONTRAST_CONTRAST_PAIRS = Object.freeze([
  ["text", "background"],
  ["textMuted", "background"],
  ["text", "surface"],
  ["textMuted", "surface"],
  ["accentText", "accent"],
  ["border", "background"],
  ["focus", "background"],
  ["success", "background"],
  ["warning", "background"],
  ["danger", "background"],
]);

export function normalizeHexColor(value) {
  if (typeof value !== "string") return null;
  let hex = value.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = hex.split("").map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
  return `#${hex.toLowerCase()}`;
}

export function hexToRgb(value) {
  const hex = normalizeHexColor(value);
  if (!hex) return null;
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function channelToLinear(channel) {
  const srgb = channel / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(value) {
  const rgb = typeof value === "object" && value ? value : hexToRgb(value);
  if (!rgb) return null;
  const r = channelToLinear(rgb.r);
  const g = channelToLinear(rgb.g);
  const b = channelToLinear(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground, background) {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  if (a === null || b === null) return null;
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

export function evaluateContrastPair(foreground, background, threshold = WCAG_AA_NORMAL) {
  const ratio = contrastRatio(foreground, background);
  if (ratio === null) return { valid: false, ratio: null, threshold, foreground, background, meets: false };
  return {
    valid: true,
    ratio: Math.round(ratio * 100) / 100,
    threshold,
    foreground,
    background,
    meets: ratio + 1e-9 >= threshold,
  };
}

export function auditHighContrastPalette(palette = HIGH_CONTRAST_PALETTE) {
  const results = [];
  for (const mode of ["light", "dark"]) {
    const colors = palette?.[mode];
    if (!colors) continue;
    for (const [fg, bg] of HIGH_CONTRAST_CONTRAST_PAIRS) {
      const check = evaluateContrastPair(colors[fg], colors[bg], WCAG_AA_NORMAL);
      results.push({ mode, foreground: fg, background: bg, ...check });
    }
  }
  const failures = results.filter((result) => !result.meets);
  return { ok: failures.length === 0, results, failures };
}

// Verifies the non-color cues required by WCAG 1.4.1/1.4.11 for activity states:
// every tone maps to both an icon glyph and a text label, not colour alone.
export const STATUS_CUES = Object.freeze({
  success: { glyph: "✓", label: "Completed" },
  danger: { glyph: "✕", label: "Failed" },
  warning: { glyph: "!", label: "Needs attention" },
  active: { glyph: "…", label: "Running" },
  neutral: { glyph: "•", label: "Done" },
  muted: { glyph: "–", label: "Cancelled" },
});

export function statusCue(tone) {
  return STATUS_CUES[tone] ?? STATUS_CUES.neutral;
}

export function focusableElements(root) {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  return [...root.querySelectorAll(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((element) => element.getClientRects?.().length !== 0 && element.tabIndex >= 0);
}
