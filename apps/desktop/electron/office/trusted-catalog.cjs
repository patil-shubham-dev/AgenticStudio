'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DATA_DIR_NAME } = require('../app-identity.cjs');

// Office's trusted-catalog registry entry keeps the pre-rename name: changing it would
// leave the old catalog behind and register a duplicate pointing at the same folder.
const DEFAULT_CATALOG = 'OpenClaude Desktop';
const WINDOWS_CATALOG_KEY = 'HKCU\\Software\\Microsoft\\Office\\16.0\\WEF\\TrustedCatalogs';

function catalogDirectory({ env = process.env, platform = process.platform, root = null } = {}) {
  if (root) return path.resolve(root);
  if (platform !== 'win32') return path.join(os.homedir(), 'Library', 'Application Support', DATA_DIR_NAME, 'office-catalog');
  return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), DATA_DIR_NAME, 'office-catalog');
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new TypeError('Office add-in manifest must be an object.');
  const id = typeof manifest.id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(manifest.id) ? manifest.id : null;
  if (!id) throw new Error('Office add-in manifest needs a safe id.');
  const xml = typeof manifest.xml === 'string' ? manifest.xml : '';
  if (!xml.trim() || xml.length > 2 * 1024 * 1024) throw new Error('Office add-in manifest XML is missing or too large.');
  return { id, xml };
}

function trustedCatalogPlan({ manifest, env = process.env, platform = process.platform, root = null, catalogName = DEFAULT_CATALOG } = {}) {
  const entry = validateManifest(manifest), directory = catalogDirectory({ env, platform, root });
  return {
    platform, catalogName, directory, manifestPath: path.join(directory, `${entry.id}.xml`),
    registry: platform === 'win32' ? { key: `${WINDOWS_CATALOG_KEY}\\${catalogName}`, values: { Id: catalogName, Url: `file://${directory.replace(/\\/g, '/')}`, Flags: 1 } } : null,
    requiresUserConsent: true,
    requiresMsal: true,
    entry,
  };
}

function installManifest({ manifest, env = process.env, platform = process.platform, root = null, catalogName } = {}) {
  const plan = trustedCatalogPlan({ manifest, env, platform, root, catalogName });
  fs.mkdirSync(plan.directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(plan.manifestPath, plan.entry.xml, { encoding: 'utf8', mode: 0o600 });
  return { ...plan, installed: true, registryApplied: false };
}

function applyTrustedCatalog({ plan, platform = process.platform, exec = null } = {}) {
  if (!plan?.registry || platform !== 'win32') return { applied: false, reason: 'registry_not_applicable' };
  if (typeof exec !== 'function') return { applied: false, reason: 'explicit_registry_executor_required' };
  const { key, values } = plan.registry;
  exec(['add', key, '/v', 'Id', '/t', 'REG_SZ', '/d', values.Id, '/f']);
  exec(['add', key, '/v', 'Url', '/t', 'REG_SZ', '/d', values.Url, '/f']);
  exec(['add', key, '/v', 'Flags', '/t', 'REG_DWORD', '/d', String(values.Flags), '/f']);
  return { applied: true, key };
}

// Rollback is explicit and best-effort: the registry key is only deleted through
// the caller's executor, and the manifest is removed only after a plan exists.
function uninstallTrustedCatalog({ plan, platform = process.platform, exec = null, removeManifest = true } = {}) {
  if (!plan?.manifestPath) throw new Error('An Office catalog plan is required for rollback.');
  let registryApplied = false, reason = null;
  if (plan.registry && platform === 'win32') {
    if (typeof exec !== 'function') return { removed: false, registryApplied: false, reason: 'explicit_registry_executor_required' };
    exec(['delete', plan.registry.key, '/f']);
    registryApplied = true;
  } else {
    reason = 'registry_not_applicable';
  }
  if (removeManifest) {
    try { fs.unlinkSync(plan.manifestPath); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return { removed: true, registryApplied, reason };
}

module.exports = { DEFAULT_CATALOG, WINDOWS_CATALOG_KEY, catalogDirectory, validateManifest, trustedCatalogPlan, installManifest, applyTrustedCatalog, uninstallTrustedCatalog };
