// Registers the Chrome bridge's native messaging host with a Chromium-family
// browser: a launcher script that runs native-host.cjs with an absolute
// runtime (Chrome starts hosts with a bare environment and only accepts
// absolute paths), and the host manifest naming it and the extensions allowed
// to start it.
//
// Windows: Chrome finds the manifest through the registry
// (HKCU\Software\Google\Chrome\NativeMessagingHosts\<name>, default value =
// the manifest's path), not a folder it scans, and runs a .cmd launcher
// (through cmd.exe). The observed registration targets for all nine browsers
// shipped by Claude 5.11492.5.0 are in browsers.cjs.
//
// The official compatibility host is opt-in: a caller that wants
// com.anthropic.claude_browser_extension must pass the extension IDs it
// authorizes. The installer never falls back to the shipped IDs silently, and
// it never replaces another product's registration without `force`.
//
//   node app/electron/browser/install.cjs              install for Google Chrome (this user)
//   node app/electron/browser/install.cjs --uninstall  remove it again
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { HOST_NAME, EXTENSION_ID } = require("./protocol.cjs");
const {
  OBSERVED_BROWSERS,
  OBSERVED_EXTENSION_IDS,
  assertExtensionId,
  assertHostName,
  selectBrowsers,
  validateHostManifest,
} = require("./browsers.cjs");
const { batchPath, batchValue, batchFile } = require("../batch-file.cjs");
const { DATA_DIR_NAME } = require("../app-identity.cjs");

const HOST_SCRIPT = path.join(__dirname, "native-host.cjs");

const appDataDir = (env = process.env) => path.join(env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), DATA_DIR_NAME);
/**
 * Google Chrome's per-user host folder. A Chrome started with --user-data-dir=X reads X/NativeMessagingHosts instead.
 * Windows: the folder the manifest is kept in (the registry points Chrome at it).
 */
function chromeManifestDir(platform = process.platform) {
  if (platform === "win32") return path.join(appDataDir(), "chrome-bridge");
  return path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts");
}
function defaultLauncherPath(platform = process.platform) {
  if (platform === "win32") return path.join(appDataDir(), "chrome-bridge", "native-host.cmd");
  return path.join(os.homedir(), "Library", "Application Support", DATA_DIR_NAME, "chrome-bridge", "native-host.sh");
}
const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
// A value in a .cmd line: double-quoted, with % doubled so cmd doesn't expand it. A non-ASCII path (the app unpacked
// under C:\Users\张三\…) goes through %LOCALAPPDATA%/%APPDATA%/%USERPROFILE% or chcp 65001: cmd.exe reads the file in the
// console code page, not UTF-8 (batch-file.cjs, docs/windows-bugs.md R10).
const cmdQuote = (value, env) => batchPath(value, env);
const OFFICIAL_HOST_NAME = "com.anthropic.claude_browser_extension";
// IDs shipped by Claude 5.11492.5.0 for the Chrome-family extension. The clone
// extension ID stays separate; the official host alias authorizes only IDs the
// caller passes explicitly.
const OFFICIAL_EXTENSION_IDS = Object.freeze(["fcoeoabgfenejglbffodgkkbkcdhcgfn", "dihbgbndebgnbjfmelmegjepbnkhlgni"]);
const REGISTRY_KEY = `HKCU\\${OBSERVED_BROWSERS[0].registryKey}\\${HOST_NAME}`;

function parseRegQuery(output) {
  if (typeof output !== "string") return null;
  const line = output.split(/\r?\n/).find((entry) => /\bREG_SZ\b/.test(entry));
  if (!line) return null;
  const at = line.indexOf("REG_SZ");
  const value = line.slice(at + "REG_SZ".length).trim();
  return value || null;
}

const defaultRegistry = Object.freeze({
  get(key) {
    try {
      return parseRegQuery(execFileSync("reg", ["query", key, "/ve"], { windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    } catch {
      return null;
    }
  },
  set(key, value) { execFileSync("reg", ["add", key, "/ve", "/t", "REG_SZ", "/d", value, "/f"], { windowsHide: true, stdio: "ignore" }); },
  delete(key) { execFileSync("reg", ["delete", key, "/f"], { windowsHide: true, stdio: "ignore" }); },
});

/** Accepts the safe object form (get/set/delete) or the legacy command-sink function used by older tests. */
function registryAdapter(registry) {
  if (typeof registry === "function") {
    return {
      legacy: true,
      get() { return undefined; },
      set(key, value) { registry(["add", key, "/ve", "/t", "REG_SZ", "/d", value, "/f"]); },
      delete(key) { registry(["delete", key, "/f"]); },
    };
  }
  if (!registry || typeof registry.get !== "function" || typeof registry.set !== "function" || typeof registry.delete !== "function") {
    throw new Error("A Windows registry adapter needs get, set, and delete functions.");
  }
  return registry;
}

function browserRegistryKey(browserName, hostName) {
  const browser = selectBrowsers([browserName])[0];
  assertHostName(hostName);
  return `HKCU\\${browser.registryKey}\\${hostName}`;
}

function manifestDirFor(name, manifestDir, allowedOrigins, launcherPath, platform) {
  return validateHostManifest({
    name,
    description: name === OFFICIAL_HOST_NAME ? "Claude browser extension compatibility host" : "Agentic Studio Chrome bridge",
    path: launcherPath,
    type: "stdio",
    allowed_origins: allowedOrigins,
  }, { platform });
}

/**
 * @param {object} [options]
 * @param {string} [options.manifestDir]  where Chrome looks for host manifests (default: Google Chrome's)
 * @param {string} [options.launcherPath] the launcher script to write (absolute)
 * @param {string} [options.runtime]      the node to run the host with (default: this process; Electron runs as node)
 * @param {string} [options.socketDir]    bake OPENCLAUDE_CHROME_BRIDGE_DIR into the launcher (the P0 check's own folder)
 * @param {string[]} [options.extensionIds]       origins allowed to start the clone host
 * @param {string[]} [options.hostNames]          host names to register
 * @param {string[]} [options.officialExtensionIds] required when hostNames includes the official host
 * @param {string[]} [options.browsers]           observed Chrome-family browsers to register for (Windows)
 * @param {object|Function} [options.registry]    registry adapter; a function keeps the legacy command-sink behavior
 * @param {boolean} [options.force]               replace a registration that points at another product's manifest
 */
function installNativeHost({
  platform = process.platform,
  manifestDir = chromeManifestDir(platform),
  launcherPath = defaultLauncherPath(platform),
  runtime = process.execPath,
  socketDir = null,
  extensionIds = [EXTENSION_ID],
  hostNames = [HOST_NAME],
  officialExtensionIds = null,
  browsers = ["Chrome"],
  registry = defaultRegistry,
  env = process.env,
  hostScript = HOST_SCRIPT,
  force = false,
} = {}) {
  const windows = platform === "win32";
  const absolute = windows ? path.win32.isAbsolute : path.isAbsolute;
  if (!absolute(launcherPath) || !absolute(runtime) || !absolute(manifestDir)) throw new Error("Chrome needs absolute paths for its native host.");
  if (!Array.isArray(hostNames) || !hostNames.length) throw new Error("At least one Chrome host name is required.");
  if (new Set(hostNames).size !== hostNames.length) throw new Error("Chrome host names must be unique.");
  for (const name of hostNames) assertHostName(name);
  if (!Array.isArray(extensionIds) || !extensionIds.length) throw new Error("At least one Chrome extension ID is required.");
  const cloneIds = [...new Set(extensionIds.map(assertExtensionId))];
  const official = hostNames.includes(OFFICIAL_HOST_NAME);
  if (official && (!Array.isArray(officialExtensionIds) || !officialExtensionIds.length)) {
    throw new Error("The official host needs its allowed extension IDs passed explicitly.");
  }
  if (!official && officialExtensionIds !== null && officialExtensionIds !== undefined) {
    throw new Error("officialExtensionIds belongs only with the official host name.");
  }
  const officialIds = official ? [...new Set(officialExtensionIds.map(assertExtensionId))] : [];
  const idsFor = (name) => name === OFFICIAL_HOST_NAME ? officialIds : cloneIds;
  const originsFor = (name) => idsFor(name).map((id) => `chrome-extension://${id}/`);
  const allOrigins = [...new Set(hostNames.flatMap(originsFor))];

  const electron = process.versions.electron && runtime === process.execPath;
  let lines;
  if (windows) {
    // Chrome runs it as `cmd /c <launcher> chrome-extension://…/ --parent-window=…`; setlocal keeps the variables to it.
    lines = ["@echo off", "setlocal"];
    if (electron) lines.push("set ELECTRON_RUN_AS_NODE=1");
    if (socketDir) lines.push(`set "OPENCLAUDE_CHROME_BRIDGE_DIR=${batchValue(socketDir, env)}"`);
    lines.push(`set "OPENCLAUDE_ALLOWED_ORIGINS=${batchValue(allOrigins.join(","), env)}"`);
    lines.push(`${cmdQuote(runtime, env)} ${cmdQuote(hostScript, env)} %*`);
  } else {
    lines = ["#!/bin/sh"];
    if (electron) lines.push("export ELECTRON_RUN_AS_NODE=1");
    if (socketDir) lines.push(`export OPENCLAUDE_CHROME_BRIDGE_DIR=${quote(socketDir)}`);
    lines.push(`export OPENCLAUDE_ALLOWED_ORIGINS=${quote(allOrigins.join(","))}`);
    lines.push(`exec ${quote(runtime)} ${quote(hostScript)} "$@"`, "");
  }
  fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
  fs.writeFileSync(launcherPath, windows ? batchFile(lines) : lines.join("\n"), { mode: 0o755 });
  try { fs.chmodSync(launcherPath, 0o755); } catch {}
  const manifests = hostNames.map((name) => manifestDirFor(name, manifestDir, originsFor(name), launcherPath, platform));
  fs.mkdirSync(manifestDir, { recursive: true });
  const manifestPaths = manifests.map((manifest) => path.join(manifestDir, `${manifest.name}.json`));
  manifests.forEach((manifest, index) => fs.writeFileSync(manifestPaths[index], JSON.stringify(manifest, null, 2) + "\n"));
  let registryKeys = [];
  if (windows) {
    const adapter = registryAdapter(registry);
    const selected = selectBrowsers(browsers);
    registryKeys = manifests.flatMap((manifest, index) => selected.map((browser) => ({
      browser: browser.name,
      key: browserRegistryKey(browser.name, manifest.name),
      manifestPath: manifestPaths[index],
    })));
    for (const entry of registryKeys) {
      const existing = adapter.get(entry.key);
      if (existing && existing !== entry.manifestPath && !force) {
        throw new Error(`${entry.key} already points at ${existing}; pass force to replace it.`);
      }
      adapter.set(entry.key, entry.manifestPath);
    }
  }
  return {
    manifestPath: manifestPaths[0],
    manifest: manifests[0],
    manifests,
    manifestPaths,
    launcherPath,
    allowedOrigins: Object.freeze(allOrigins),
    ...(windows ? { registryKey: registryKeys[0]?.key ?? REGISTRY_KEY, registryKeys, browsers: selectBrowsers(browsers).map((browser) => browser.name) } : {}),
  };
}

function uninstallNativeHost({
  platform = process.platform,
  manifestDir = chromeManifestDir(platform),
  launcherPath = defaultLauncherPath(platform),
  hostNames = [HOST_NAME],
  browsers = ["Chrome"],
  registry = defaultRegistry,
} = {}) {
  if (!Array.isArray(hostNames) || !hostNames.length) throw new Error("At least one Chrome host name is required.");
  for (const name of hostNames) assertHostName(name);
  for (const file of [...hostNames.map((name) => path.join(manifestDir, `${name}.json`)), launcherPath]) { try { fs.unlinkSync(file); } catch {} }
  if (platform === "win32") {
    const adapter = registryAdapter(registry);
    const selected = selectBrowsers(browsers);
    for (const name of hostNames) {
      const manifestPath = path.join(manifestDir, `${name}.json`);
      for (const browser of selected) {
        const key = browserRegistryKey(browser.name, name);
        try {
          const existing = adapter.get(key);
          // Never remove another product's registration, including the official package's own host.
          if (adapter.legacy || existing === manifestPath) adapter.delete(key);
        } catch {}
      }
    }
  }
}

module.exports = {
  installNativeHost,
  uninstallNativeHost,
  chromeManifestDir,
  defaultLauncherPath,
  browserRegistryKey,
  validateHostManifest,
  HOST_SCRIPT,
  HOST_NAME,
  OFFICIAL_HOST_NAME,
  OFFICIAL_EXTENSION_IDS,
  OBSERVED_EXTENSION_IDS,
  OBSERVED_BROWSERS,
  REGISTRY_KEY,
  registryKeyFor: (name) => browserRegistryKey("Chrome", name),
};

if (require.main === module) {
  if (process.argv.includes("--uninstall")) {
    uninstallNativeHost();
    console.log(`Removed ${HOST_NAME} from ${chromeManifestDir()}.`);
  } else {
    const { manifestPath, launcherPath } = installNativeHost();
    console.log(`Installed ${HOST_NAME}:\n  manifest  ${manifestPath}\n  launcher  ${launcherPath}\n  extension chrome-extension://${EXTENSION_ID}/`);
  }
}
