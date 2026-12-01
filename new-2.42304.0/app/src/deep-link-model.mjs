import { sessionSurface } from "../electron/surface-policy.mjs";

// What a parsed claude:// link means to a renderer. The model is pure: the
// caller passes the sessions it currently lists and the metadata that carries
// each session's surface, so a cold-start link and a link while running take
// the same path.
//
// Cowork links carry encoded file/folder mounts, and the web/login shapes need
// the hosted account flow. This build keeps them explicitly unsupported rather
// than opening a Code session that cannot honour the link.
const UNSUPPORTED = new Map([
  ["new-cowork", "cowork"],
  ["shared-cowork-artifact", "cowork"],
  ["login", "login"],
  ["claude-web-route", "web"],
]);

function liveSession(sessions, id) {
  if (typeof id !== "string" || !id) return null;
  const row = sessions.find((session) => session?.id === id);
  return row && row.archived !== true ? row : null;
}

function latestCodeSession(sessions, metadata) {
  return sessions.find((session) => session?.id && session.archived !== true && sessionSurface(session.id, metadata) === "code") ?? null;
}

export function deepLinkIntent(link, { sessions = [], metadata = {}, needsInputSessionId = null } = {}) {
  if (!link || typeof link.kind !== "string") return { type: "none" };
  if (link.kind === "new-chat") return { type: "navigate", sessionId: null, surface: "chat" };
  if (link.kind === "new-code") return { type: "navigate", sessionId: null, surface: "code" };
  if (link.kind === "continue-code" || link.kind === "needs-input") {
    const requested = typeof link.query?.session === "string" && link.query.session && link.query.session !== "last" ? link.query.session : null;
    if (requested) {
      const row = liveSession(sessions, requested);
      if (!row) return { type: "navigate", sessionId: null, surface: "code", notice: "unknown-session" };
      return { type: "navigate", sessionId: row.id, surface: sessionSurface(row.id, metadata) };
    }
    if (link.kind === "needs-input" && liveSession(sessions, needsInputSessionId))
      return { type: "navigate", sessionId: needsInputSessionId, surface: sessionSurface(needsInputSessionId, metadata) };
    const last = latestCodeSession(sessions, metadata);
    return { type: "navigate", sessionId: last?.id ?? null, surface: "code" };
  }
  const reason = UNSUPPORTED.get(link.kind);
  return reason ? { type: "unsupported", reason } : { type: "unsupported", reason: "unknown" };
}

// The pending approval a `needs-input` link should open, mapped to the session
// that owns it (a /btw child approval belongs to its parent).
export function needsInputSession(approvals, ownerOf, sessions = []) {
  for (const approval of Array.isArray(approvals) ? approvals : []) {
    const owner = ownerOf?.(approval?.params?.threadId) ?? approval?.params?.threadId;
    if (sessions.some((session) => session?.id === owner && session.archived !== true)) return owner;
  }
  return null;
}
