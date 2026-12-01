// Native-messaging registration targets observed in Claude Desktop 5.11492.5.0:
// AppxManifest.xml lines 33-41 exclude exactly these HKCU keys from MSIX
// virtualization, and the installed main bundle carries the same browser list.
// They are registry locations, not guesses, and every consumer of this module
// gets the same allowlist.
'use strict';
const path = require('node:path');

const OBSERVED_BROWSERS = Object.freeze([
  Object.freeze({ name: 'Chrome', registryKey: 'SOFTWARE\\Google\\Chrome\\NativeMessagingHosts' }),
  Object.freeze({ name: 'Brave', registryKey: 'SOFTWARE\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts' }),
  Object.freeze({ name: 'Edge', registryKey: 'SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts' }),
  Object.freeze({ name: 'Chromium', registryKey: 'SOFTWARE\\Chromium\\NativeMessagingHosts' }),
  Object.freeze({ name: 'Arc', registryKey: 'SOFTWARE\\ArcBrowser\\Arc\\NativeMessagingHosts' }),
  Object.freeze({ name: 'Vivaldi', registryKey: 'SOFTWARE\\Vivaldi\\NativeMessagingHosts' }),
  Object.freeze({ name: 'Opera', registryKey: 'SOFTWARE\\Opera Software\\Opera Stable\\NativeMessagingHosts' }),
  Object.freeze({ name: 'Island', registryKey: 'SOFTWARE\\Island\\Island\\NativeMessagingHosts' }),
  Object.freeze({ name: 'PrismaAccessBrowser', registryKey: 'SOFTWARE\\Palo Alto Networks\\PrismaAccessBrowser\\NativeMessagingHosts' }),
]);

// The installed build names three extension IDs. Two are the official
// Chrome-family IDs used by the shipped registration; the third is observed in
// the main bundle but is not authorized by this clone unless a caller asks for
// it explicitly.
const OBSERVED_EXTENSION_IDS = Object.freeze([
  'fcoeoabgfenejglbffodgkkbkcdhcgfn',
  'dihbgbndebgnbjfmelmegjepbnkhlgni',
  'dngcpimnedloihjnnfngkgjoidhnaolf',
]);

const HOST_NAME_PATTERN = /^[a-z0-9_.-]{3,128}$/;
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;
const ORIGIN_PATTERN = /^chrome-extension:\/\/([a-p]{32})\/$/;
const MANIFEST_KEYS = new Set(['name', 'description', 'path', 'type', 'allowed_origins']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertHostName(name) {
  if (typeof name !== 'string' || !HOST_NAME_PATTERN.test(name)) throw new Error(`Invalid Chrome host name: ${String(name)}`);
  return name;
}

function assertExtensionId(id) {
  if (typeof id !== 'string' || !EXTENSION_ID_PATTERN.test(id)) throw new Error(`Invalid Chrome extension ID: ${String(id)}`);
  return id;
}

/** A manifest origin must be exactly chrome-extension://<32 a-p chars>/; no wildcards or http origins. */
function assertAllowedOrigin(origin) {
  const match = typeof origin === 'string' ? ORIGIN_PATTERN.exec(origin) : null;
  if (!match) throw new Error(`Invalid Chrome extension origin: ${String(origin)}`);
  return match[1];
}

function assertAbsoluteManifestPath(value, platform = process.platform) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f]/.test(value)) throw new Error('A Chrome host manifest path must be a non-empty absolute path.');
  const absolute = platform === 'win32' ? path.win32.isAbsolute : path.isAbsolute;
  if (!absolute(value)) throw new Error(`A Chrome host manifest path must be absolute: ${value}`);
  return value;
}

/** Validates the exact Chrome native-messaging manifest shape this installer writes. */
function validateHostManifest(manifest, { platform = process.platform } = {}) {
  if (!isPlainObject(manifest)) throw new Error('A Chrome host manifest must be an object.');
  for (const key of Object.keys(manifest)) if (!MANIFEST_KEYS.has(key)) throw new Error(`A Chrome host manifest has an unknown field: ${key}`);
  assertHostName(manifest.name);
  if (typeof manifest.description !== 'string' || !manifest.description.trim() || manifest.description.length > 512) throw new Error('A Chrome host manifest needs a short description.');
  assertAbsoluteManifestPath(manifest.path, platform);
  if (manifest.type !== 'stdio') throw new Error('A Chrome host manifest type must be "stdio".');
  if (!Array.isArray(manifest.allowed_origins) || !manifest.allowed_origins.length) throw new Error('A Chrome host manifest needs allowed_origins.');
  if (manifest.allowed_origins.length > OBSERVED_EXTENSION_IDS.length + 1) throw new Error('A Chrome host manifest has too many allowed origins.');
  const ids = new Set();
  for (const origin of manifest.allowed_origins) {
    const id = assertAllowedOrigin(origin);
    if (ids.has(id)) throw new Error(`Duplicate Chrome extension origin: ${origin}`);
    ids.add(id);
  }
  return Object.freeze({
    name: manifest.name,
    description: manifest.description,
    path: manifest.path,
    type: 'stdio',
    allowed_origins: Object.freeze([...manifest.allowed_origins]),
  });
}

/** The observed browser entries, optionally filtered by exact name. */
function selectBrowsers(names = ['Chrome']) {
  if (!Array.isArray(names) || !names.length) throw new Error('At least one Chrome-family browser must be selected.');
  const selected = [];
  const seen = new Set();
  for (const name of names) {
    if (typeof name !== 'string') throw new Error(`Invalid browser name: ${String(name)}`);
    const browser = OBSERVED_BROWSERS.find((entry) => entry.name === name);
    if (!browser) throw new Error(`Unsupported Chrome-family browser: ${name}`);
    if (seen.has(name)) continue;
    seen.add(name);
    selected.push(browser);
  }
  return selected;
}

/** HKCU\SOFTWARE\<browser>\NativeMessagingHosts\<host name>. */
function registryKeyFor(browserName, hostName, { platform = 'win32' } = {}) {
  if (platform !== 'win32') throw new Error('Chrome native-messaging registry keys only exist on Windows.');
  const browser = selectBrowsers([browserName])[0];
  assertHostName(hostName);
  return `HKCU\\${browser.registryKey}\\${hostName}`;
}

/** The origins this process will serve, from OPENCLAUDE_ALLOWED_ORIGINS; default is the clone extension only. */
function allowedOriginsFromEnv(env = process.env, fallbackId) {
  const raw = env.OPENCLAUDE_ALLOWED_ORIGINS;
  const ids = [];
  if (typeof raw === 'string' && raw.trim()) {
    for (const origin of raw.split(',')) {
      const trimmed = origin.trim();
      if (!trimmed) continue;
      ids.push(assertAllowedOrigin(trimmed));
    }
  } else if (fallbackId) ids.push(assertExtensionId(fallbackId));
  if (!ids.length) throw new Error('No allowed Chrome extension origins are configured.');
  return Object.freeze([...new Set(ids.map((id) => `chrome-extension://${id}/`))]);
}

module.exports = {
  OBSERVED_BROWSERS,
  OBSERVED_EXTENSION_IDS,
  HOST_NAME_PATTERN,
  EXTENSION_ID_PATTERN,
  ORIGIN_PATTERN,
  isPlainObject,
  assertHostName,
  assertExtensionId,
  assertAllowedOrigin,
  validateHostManifest,
  selectBrowsers,
  registryKeyFor,
  allowedOriginsFromEnv,
};
