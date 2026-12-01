"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const MEDIA_SCHEME = "claude-media";
const MAX_BYTES = 10 * 1024 * 1024;
// Transient handles point at an already-resolved file (a deliverable outside a
// session root). They are unguessable, signed, expiring and bounded so a long
// running window cannot accumulate them for ever.
const DEFAULT_HANDLE_TTL_MS = 10 * 60 * 1000;
const MAX_HANDLE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_HANDLES = 256;
const MIME_TYPES = new Map([[".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".gif", "image/gif"], [".webp", "image/webp"], [".bmp", "image/bmp"], [".avif", "image/avif"]]);

function signMediaPath(secret, sessionId, filePath) {
  return crypto.createHmac("sha256", secret).update(`${sessionId}\0${filePath}\0`).digest("base64url");
}

function mediaUrl(secret, sessionId, filePath) {
  const encoded = filePath.split("/").map(encodeURIComponent).join("/");
  return `${MEDIA_SCHEME}://s/${encodeURIComponent(sessionId)}/${encoded}?sig=${signMediaPath(secret, sessionId, filePath)}`;
}

function signMediaHandle(secret, id, expiresAt) {
  return crypto.createHmac("sha256", secret).update(`h\0${id}\0${expiresAt}\0`).digest("base64url");
}

function verifyMediaHandleSignature(secret, id, expiresAt, signature) {
  if (typeof signature !== "string" || !Number.isSafeInteger(expiresAt)) return false;
  return timingSafeEqual(signature, signMediaHandle(secret, id, expiresAt));
}

function mediaHandleUrl(secret, id, expiresAt) {
  return `${MEDIA_SCHEME}://h/${encodeURIComponent(id)}?exp=${expiresAt}&sig=${signMediaHandle(secret, id, expiresAt)}`;
}

function timingSafeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createMediaHandleStore({ secret, ttlMs = DEFAULT_HANDLE_TTL_MS, maxHandles = DEFAULT_MAX_HANDLES, now = Date.now } = {}) {
  if (!secret) throw new Error("Media handles require a secret.");
  const ttl = Number.isSafeInteger(ttlMs) && ttlMs > 0 ? Math.min(ttlMs, MAX_HANDLE_TTL_MS) : DEFAULT_HANDLE_TTL_MS;
  const limit = Number.isSafeInteger(maxHandles) && maxHandles > 0 ? maxHandles : DEFAULT_MAX_HANDLES;
  const entries = new Map();
  const prune = (time) => {
    for (const [id, entry] of entries) if (entry.expiresAt <= time) entries.delete(id);
  };
  return {
    create(filePath, { ttlMs: requestedTtl } = {}) {
      if (typeof filePath !== "string" || !filePath || !path.isAbsolute(filePath)) throw new Error("A media handle needs an absolute file path.");
      const time = now();
      prune(time);
      const lifetime = Number.isSafeInteger(requestedTtl) && requestedTtl > 0 ? Math.min(requestedTtl, MAX_HANDLE_TTL_MS) : ttl;
      while (entries.size >= limit) entries.delete(entries.keys().next().value);
      const id = crypto.randomBytes(24).toString("base64url");
      const expiresAt = time + lifetime;
      entries.set(id, { path: path.resolve(filePath), expiresAt });
      return { id, expiresAt, url: mediaHandleUrl(secret, id, expiresAt) };
    },
    resolve({ id, exp, sig } = {}) {
      if (typeof id !== "string" || !id) return null;
      const time = now();
      prune(time);
      const entry = entries.get(id);
      if (!entry || entry.expiresAt <= time) return null;
      if (!Number.isSafeInteger(exp) || exp !== entry.expiresAt) return null;
      if (!verifyMediaHandleSignature(secret, id, entry.expiresAt, sig)) return null;
      return { ...entry };
    },
    size: () => entries.size,
    clear: () => entries.clear(),
  };
}

function parseRange(value, size) {
  if (typeof value !== "string" || !Number.isSafeInteger(size) || size < 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || (match[1] === "" && match[2] === "")) return "unsatisfiable";
  if (match[1] === "") {
    const suffix = Number(match[2]);
    return Number.isSafeInteger(suffix) && suffix > 0 && size > 0 ? { start: Math.max(0, size - suffix), end: size - 1 } : "unsatisfiable";
  }
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start >= size) return "unsatisfiable";
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  return Number.isSafeInteger(end) && end >= start ? { start, end } : "unsatisfiable";
}

function verifyMediaSignature(secret, sessionId, filePath, signature) {
  return timingSafeEqual(signature, signMediaPath(secret, sessionId, filePath));
}

async function serveMediaFile(candidate, request, maxBytes) {
  const extension = path.extname(candidate).toLowerCase();
  const mime = MIME_TYPES.get(extension);
  if (!mime) return new Response(null, { status: 404 });
  let stat;
  try { stat = await fs.promises.stat(candidate); } catch { return new Response(null, { status: 404 }); }
  if (!stat.isFile() || stat.size > maxBytes) return new Response(null, { status: 404 });
  const range = parseRange(request.headers.get("range"), stat.size);
  const headers = new Headers({ "Content-Type": mime, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  if (range === "unsatisfiable") { headers.set("Content-Range", `bytes */${stat.size}`); return new Response(null, { status: 416, headers }); }
  const start = range?.start ?? 0;
  const end = range?.end ?? stat.size - 1;
  headers.set("Content-Length", String(Math.max(0, end - start + 1)));
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${stat.size}`);
  if (stat.size === 0) return new Response(null, { status: 200, headers });
  const stream = fs.createReadStream(candidate, { start, end });
  return new Response(Readable.toWeb(stream), { status: range ? 206 : 200, headers });
}

function createMediaHandler({ secret, resolveRoot, handles = null, maxBytes = MAX_BYTES } = {}) {
  if (!secret || typeof resolveRoot !== "function") throw new Error("Media handler requires a secret and root resolver.");
  return async function handle(request) {
    let url;
    try { url = new URL(request.url); } catch { return new Response(null, { status: 400 }); }
    if (url.hostname === "h") {
      if (!handles) return new Response(null, { status: 404 });
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      if (parts.length !== 1) return new Response(null, { status: 404 });
      const entry = handles.resolve({ id: parts[0], exp: Number(url.searchParams.get("exp")), sig: url.searchParams.get("sig") });
      return entry ? serveMediaFile(entry.path, request, maxBytes) : new Response(null, { status: 404 });
    }
    if (url.hostname !== "s") return new Response(null, { status: 404 });
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const sessionId = parts.shift();
    const relative = parts.join("/");
    const root = await resolveRoot(sessionId);
    if (!sessionId || !relative || !root || !verifyMediaSignature(secret, sessionId, relative, url.searchParams.get("sig"))) return new Response(null, { status: 404 });
    const candidate = path.resolve(root, relative);
    const contained = candidate === path.resolve(root) || candidate.startsWith(`${path.resolve(root)}${path.sep}`);
    if (!contained) return new Response(null, { status: 404 });
    return serveMediaFile(candidate, request, maxBytes);
  };
}

module.exports = {
  MEDIA_SCHEME, MAX_BYTES, MAX_HANDLE_TTL_MS, DEFAULT_HANDLE_TTL_MS, DEFAULT_MAX_HANDLES, MIME_TYPES,
  signMediaPath, mediaUrl, signMediaHandle, verifyMediaHandleSignature, mediaHandleUrl, parseRange,
  verifyMediaSignature, createMediaHandleStore, createMediaHandler,
};
