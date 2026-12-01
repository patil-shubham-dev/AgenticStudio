import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { trustedCatalogPlan, installManifest, applyTrustedCatalog, uninstallTrustedCatalog } = require('../electron/office/trusted-catalog.cjs');

test('Office catalog creates a consent-bound Windows plan without credentials or registry side effects', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openclaude-office-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const manifest = { id: 'openclaude-test', xml: '<OfficeApp xmlns="http://schemas.microsoft.com/office/appforoffice/1.1" />' };
  const plan = trustedCatalogPlan({ manifest, platform: 'win32', root });
  assert.equal(plan.registry.key.includes('TrustedCatalogs'), true);
  assert.equal(plan.requiresUserConsent, true);
  assert.equal(plan.requiresMsal, true);
  const result = installManifest({ manifest, platform: 'win32', root });
  assert.equal(result.registryApplied, false);
  assert.equal(await fs.readFile(result.manifestPath, 'utf8'), manifest.xml);
  const commands = [], applied = applyTrustedCatalog({ plan: result, platform: 'win32', exec: command => commands.push(command) });
  assert.equal(applied.applied, true);
  assert.equal(commands.length, 3);
  assert.deepEqual(uninstallTrustedCatalog({ plan: result, platform: 'win32' }), { removed: false, registryApplied: false, reason: 'explicit_registry_executor_required' });
  const removed = uninstallTrustedCatalog({ plan: result, platform: 'win32', exec: command => commands.push(command) });
  assert.deepEqual(removed, { removed: true, registryApplied: true, reason: null });
  assert.equal(commands.at(-1)[0], 'delete');
  assert.match(commands.at(-1)[1], /TrustedCatalogs/);
  assert.equal(await fs.stat(result.manifestPath).then(() => true, () => false), false);
});
