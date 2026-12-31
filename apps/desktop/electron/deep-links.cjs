"use strict";

// claude:// links the installed app documents: Claude web routes, Code starts,
// Cowork tasks and the login callback. agentic-studio:// is the same router under
// the app's own name, so links written for either brand keep working. Parsing is
// allowlisted: an unknown scheme, host, or route is refused rather than treated
// as a web navigation.
const DEEP_LINK_SCHEMES = Object.freeze(["claude", "agentic-studio"]);
const DEEP_LINK_PROTOCOLS = new Set(DEEP_LINK_SCHEMES.map((scheme) => `${scheme}:`));
const SUPPORTED_HOSTS = new Set(["claude.ai", "claude.com"]);
const SUPPORTED_PATHS = new Set([
  "/new", "/code/new", "/code/continue", "/code/needs-input", "/cowork/new", "/cowork/shared-artifact",
]);
// The installed app's cold-start queue is bounded; a mail client or a hostile
// page can otherwise keep firing claude:// URLs at a hidden window.
const DEFAULT_MAX_PENDING = 20;

function isDeepLink(value) {
  if (typeof value !== "string") return false;
  const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value.trim());
  return Boolean(match) && DEEP_LINK_PROTOCOLS.has(`${match[1].toLowerCase()}:`);
}

function normalizePathname(pathname) {
  if (typeof pathname !== "string" || !pathname) return "/";
  const collapsed = pathname.replace(/\/{2,}/g, "/");
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, "") || "/" : "/";
}

function parseDeepLink(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!DEEP_LINK_PROTOCOLS.has(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  const pathname = normalizePathname(SUPPORTED_HOSTS.has(host) ? url.pathname : `/${host}${url.pathname}`);
  const kind = host === "login" ? "login"
    : pathname === "/new" && SUPPORTED_HOSTS.has(host) ? "new-chat"
    : SUPPORTED_HOSTS.has(host) && pathname !== "/" ? "claude-web-route"
    : pathname === "/code/new" ? "new-code"
      : pathname === "/code/continue" ? "continue-code"
        : pathname === "/code/needs-input" ? "needs-input"
          : pathname === "/cowork/new" ? "new-cowork"
            : pathname === "/cowork/shared-artifact" ? "shared-cowork-artifact" : null;
  if (!kind || (!SUPPORTED_PATHS.has(pathname) && kind !== "claude-web-route" && kind !== "login")) return null;
  return { kind, url: url.href, host, pathname, query: Object.fromEntries(url.searchParams.entries()) };
}

// A deep link is wrapped, never spread into the event: a link query named
// "kind" used to overwrite the event's own kind and made the link disappear.
function deepLinkEvent(link) {
  return { kind: "deep-link", link: { ...link } };
}

// NSUserActivity's browsing activity carries the URL in `webpageURL`; Electron
// has exposed it on `userInfo` in some versions and on `details` in others.
function continueActivityUrl(userInfo, details) {
  const candidates = [details?.webpageURL, details?.webpageUrl, userInfo?.webpageURL, userInfo?.webpageUrl];
  for (const candidate of candidates) {
    if (isDeepLink(candidate)) return candidate;
  }
  return null;
}

// Registration is a packaged-app action: in development Electron's executable
// is not Agentic Studio, so claiming these schemes would point the OS at the
// wrong program. A managed disable applies to the packaged build; the
// environment switch is an explicit local kill switch for both.
function deepLinkRegistrationPolicy({ isPackaged = false, env = {}, config = {} } = {}) {
  if (env?.OPENCLAUDE_DISABLE_DEEP_LINKS === "1") return { allowed: false, reason: "environment" };
  if (config?.disableDeepLinkRegistration === true && isPackaged) return { allowed: false, reason: "managed" };
  if (!isPackaged) return { allowed: false, reason: "unpackaged" };
  return { allowed: true, reason: null };
}

function createDeepLinkRouter({ ready = () => false, deliver = () => {}, disabled = () => false, maxPending = DEFAULT_MAX_PENDING } = {}) {
  const pending = [];
  const limit = Number.isSafeInteger(maxPending) && maxPending > 0 ? maxPending : DEFAULT_MAX_PENDING;
  const flush = () => {
    if (!ready() || disabled()) return;
    while (pending.length) deliver(pending.shift());
  };
  const accept = (value) => {
    if (disabled()) return null;
    const parsed = parseDeepLink(value);
    if (!parsed) return null;
    if (ready()) deliver(parsed);
    else {
      if (pending.length >= limit) pending.shift();
      pending.push(parsed);
    }
    return parsed;
  };
  return { accept, flush, pending: () => pending.map((item) => ({ ...item })) };
}

module.exports = {
  DEFAULT_MAX_PENDING, DEEP_LINK_SCHEMES, isDeepLink, parseDeepLink, deepLinkEvent, continueActivityUrl,
  deepLinkRegistrationPolicy, createDeepLinkRouter,
};
