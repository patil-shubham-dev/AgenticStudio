'use strict';

// The Windows executable -> bundle-id mapping, read from the same identity.json that build-win.mjs compiles into the
// native driver. Tests and host-side diagnostic code use this; the native driver is the enforcement point.
const identity = require('../../native/computer-use/win32/identity.json');

const unknownPrefix = typeof identity.unknownPrefix === 'string' && identity.unknownPrefix ? identity.unknownPrefix : 'win32.';

/** The lower-case base name of a Windows path ("C:\\...\\Chrome.EXE" -> "chrome.exe"). */
function executableName(path) {
  const text = String(path ?? '');
  const base = text.slice(Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/')) + 1);
  return base.toLowerCase();
}

/** The granted-app id for an executable name, or the derived win32.<name> form; null when nothing is left to name. */
function bundleIdForExecutable(name) {
  const base = executableName(name);
  if (!base) return null;
  const known = identity.executables?.[base];
  if (typeof known === 'string') return known;
  const stem = base.endsWith('.exe') ? base.slice(0, -4) : base;
  const derived = unknownPrefix + stem
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return derived.length > unknownPrefix.length ? derived : null;
}

module.exports = { bundleIdForExecutable, executableName, identity, unknownPrefix };
