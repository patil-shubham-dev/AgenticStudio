// The clay working mark's sprite sheets are fetched once, lazily (generated/working-line/activity-sprites.mjs). A
// transient failure — a dev server that is not serving /assets yet, a slow disk during startup — used to clear its
// loading promise and never try again, leaving the mark as a static dot for the rest of the session. These helpers
// give that load a bounded retry with backoff, and keep the fallback dot visibly alive while the sheets are missing.

/** Delays between attempts 1→2, 2→3 and 3→4; after the fourth failure the dot stays. */
export const SHEET_RETRY_DELAYS = Object.freeze([500, 1500, 4000]);

/**
 * Schedule the next sheet load after a failure. Returns the scheduler's handle, or null when nobody is mounted or the
 * attempts are spent (a warning is written in both terminal cases). `schedule` is injectable for tests.
 */
export function retrySheetLoad({ failures, hasSubscribers = true, load, warn = console.warn, schedule = setTimeout, error } = {}) {
  if (typeof load !== "function" || !Number.isInteger(failures) || failures < 1 || !hasSubscribers) return null;
  if (failures <= SHEET_RETRY_DELAYS.length) {
    const delay = SHEET_RETRY_DELAYS[failures - 1];
    warn(`[working mark] sprite sheets failed to load (attempt ${failures}); retrying in ${delay} ms`, error ?? "");
    return schedule(load, delay);
  }
  warn("[working mark] sprite sheets unavailable; the working mark keeps its animated dot.", error ?? "");
  return null;
}

export const DOT_STYLE_ID = "cds-working-dot-animation";
export const DOT_KEYFRAMES = "@keyframes cds-working-dot{0%,100%{opacity:.35;transform:scale(.9)}50%{opacity:1;transform:scale(1.1)}}";
export const DOT_ANIMATION = "cds-working-dot 1.4s ease-in-out infinite";

/** Add the fallback dot's keyframes once. A document without a head (SSR) is a no-op; returns whether it added them. */
export function ensureDotAnimation(doc = typeof document === "undefined" ? null : document) {
  if (!doc?.head || typeof doc.createElement !== "function") return false;
  if (typeof doc.getElementById === "function" && doc.getElementById(DOT_STYLE_ID)) return false;
  const style = doc.createElement("style");
  style.id = DOT_STYLE_ID;
  style.textContent = DOT_KEYFRAMES;
  doc.head.appendChild(style);
  return true;
}
