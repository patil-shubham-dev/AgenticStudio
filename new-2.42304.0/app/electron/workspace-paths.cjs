"use strict";
// Workspace identity for the main process: which folders a session may run in, and whether two spellings name
// the same folder. Windows paths are case-insensitive, take "\" and "/" alike, and may carry a trailing separator
// (C:\Repo\, c:\repo and C:/Repo are one workspace); macOS and Linux keep exact-string behaviour.
//
// The renderer only ever names a folder it was shown: every accepted path is matched against a value main itself
// recorded (config.cwd, a recent row, an approved root, a session cwd). The stored spelling wins, so a case variant
// cannot create a second workspace identity. `resolveWorkspace` also follows the path with realpath before matching,
// because a link followed by ".." can leave the folder the lexical spelling suggests.
const fs = require("node:fs");
const path = require("node:path");
const { comparable } = require("./fs-paths.cjs");

const api = (platform) => (platform === "win32" ? path.win32 : path.posix);

/** The comparison key of an absolute path: resolved, and on Windows lower-cased; null for empty or relative input. */
function pathKey(value, { platform = process.platform } = {}) {
  if (typeof value !== "string" || !value || !api(platform).isAbsolute(value)) return null;
  return comparable(value, { platform });
}

/** True when a and b name the same folder (Windows: case-insensitively, either separator). */
function samePath(a, b, options = {}) {
  const left = pathKey(a, options);
  return left !== null && left === pathKey(b, options);
}

/** The stored value that matches `wanted`, or null: the caller's spelling never becomes the answer. */
function findKnownPath(values, wanted, options = {}) {
  const key = pathKey(wanted, options);
  if (key === null) return null;
  for (const value of values ?? []) if (pathKey(value, options) === key) return value;
  return null;
}

/** True when the path has a ".." component (either separator), which realpath must resolve before it is trusted. */
function containsParentSegment(value) {
  return typeof value === "string" && value.split(/[\\/]+/).includes("..");
}

/** Why a folder cannot be the workspace, or null when it can: absolute, a directory, readable and traversable. */
function workspaceProblem(dir, {
  platform = process.platform,
  realpath = fs.realpathSync,
  stat = fs.statSync,
  access = fs.accessSync,
  readFlags = fs.constants.R_OK | fs.constants.X_OK,
} = {}) {
  if (typeof dir !== "string" || !dir) return null;
  if (!api(platform).isAbsolute(dir)) return `The workspace folder is not an absolute path: ${dir}. Choose a folder to continue.`;
  try {
    const real = realpath(dir);
    if (!stat(real).isDirectory()) return `The workspace folder is not a directory: ${dir}. Choose a folder to continue.`;
    access(real, readFlags);
    return null;
  } catch (error) {
    return `The workspace folder is unavailable: ${dir} (${error?.code ?? error?.message ?? "unknown error"}). Choose a folder to continue.`;
  }
}

/**
 * The real path of `requested` when it is one of `knownValues` (matched case-insensitively on Windows), else throw.
 * An unknown path is "Unknown workspace directory."; a known path that is gone is reported with its own reason.
 * A ".." component or a missing textual match is resolved through realpath on both sides first, so a junction or
 * symlink before ".." cannot walk out of a known folder.
 */
function resolveWorkspace(requested, knownValues, {
  platform = process.platform,
  realpath = fs.realpathSync,
  stat = fs.statSync,
  access = fs.accessSync,
  readFlags = fs.constants.R_OK | fs.constants.X_OK,
} = {}) {
  if (pathKey(requested, { platform }) === null) throw new Error("Unknown workspace directory.");
  const options = { platform, realpath, stat, access, readFlags };
  const problem = workspaceProblem(requested, options);
  if (problem) throw new Error(problem);
  let real;
  try { real = realpath(requested); }
  catch (error) {
    // The folder can disappear between the check and the resolution; report the same user-facing reason.
    const gone = workspaceProblem(requested, options);
    if (gone) throw new Error(gone);
    throw new Error(`The workspace folder is unavailable: ${requested} (${error?.code ?? error?.message ?? "unknown error"}). Choose a folder to continue.`);
  }
  const known = Array.isArray(knownValues) || knownValues instanceof Set ? [...knownValues] : [];
  let matched = findKnownPath(known, requested, { platform }) !== null;
  if (!matched || containsParentSegment(requested)) {
    matched = false;
    for (const entry of known) {
      // An old session's folder may be gone; a missing entry cannot match, and must not hide a live one.
      if (pathKey(entry, { platform }) === null) continue;
      let entryReal;
      try { entryReal = realpath(entry); } catch { continue; }
      if (samePath(entryReal, real, { platform })) { matched = true; break; }
    }
  }
  if (!matched) throw new Error("Unknown workspace directory.");
  return real;
}

module.exports = { pathKey, samePath, findKnownPath, containsParentSegment, workspaceProblem, resolveWorkspace };
