// E81: Show › Side chats (upstream shared-11 lf / uf), the switch that lists /btw children as rows again on the Code
// sidebar and the Code Sessions page instead of only in their parent's side-chat strip.
//
// Upstream 3.6556.2 keeps it on the Sessions section's view (`show.sideChats`, source-sidebar-sections-adapters
// writeSideChatRows). This tree's generated sections slice is the 2.42304.0 one, whose view shape and change detection
// have no such field, so the flag lives under the official fallback key the same code reads when no section scope is
// active ("code-session-list:side-chats-v1", shared-11 `_n`). It is a per-window UI preference, as the official flag is.
const STORAGE_KEY = "code-session-list:side-chats-v1";

// The in-memory answer for a renderer without localStorage (SSR, tests) or when storage throws.
let remembered = false;
const listeners = new Set();

const storageOf = () => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};

// The stored flag: only an explicit "true" turns it on, as the official boolean flag does.
export function readSideChatRows(storage = storageOf()) {
  try {
    if (typeof storage?.getItem !== "function") return remembered;
    return storage.getItem(STORAGE_KEY) === "true";
  } catch {
    return remembered;
  }
}

// shared-11 uf: write the flag, tell the mounted hosts. Returns the value written.
export function writeSideChatRows(shown, storage = storageOf()) {
  const next = shown === true;
  remembered = next;
  try { storage?.setItem?.(STORAGE_KEY, String(next)); } catch { /* the in-memory value still applies */ }
  for (const listener of listeners) listener();
  return next;
}

export function subscribeSideChatRows(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const sideChatRowsStorageKey = STORAGE_KEY;
