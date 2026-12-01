// Chrome native-messaging registration: the nine browser keys observed in Claude 5.11492.5.0, manifest shape,
// explicit official-host opt-in, and registry safety (an in-memory registry keeps every test off HKCU).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { installNativeHost, uninstallNativeHost, OFFICIAL_HOST_NAME } = require('../electron/browser/install.cjs');
const { HOST_NAME, EXTENSION_ID } = require('../electron/browser/protocol.cjs');
const {
  OBSERVED_BROWSERS,
  OBSERVED_EXTENSION_IDS,
  validateHostManifest,
  selectBrowsers,
  registryKeyFor,
  allowedOriginsFromEnv,
} = require('../electron/browser/browsers.cjs');

const ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
const browserNames = OBSERVED_BROWSERS.map((browser) => browser.name);

function memoryRegistry(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: (key) => values.get(key) ?? null,
    set: (key, value) => { values.set(key, value); },
    delete: (key) => { values.delete(key); },
  };
}

function tempDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

test('the observed browser list is the nine installed registration targets', () => {
  assert.deepEqual(selectBrowsers(browserNames).map((browser) => browser.name), browserNames);
  assert.deepEqual(selectBrowsers(['Chrome', 'Chrome']).map((browser) => browser.name), ['Chrome']);
  assert.throws(() => selectBrowsers([]), /At least one/);
  assert.throws(() => selectBrowsers(['Firefox']), /Unsupported/);
  assert.deepEqual(browserNames, ['Chrome', 'Brave', 'Edge', 'Chromium', 'Arc', 'Vivaldi', 'Opera', 'Island', 'PrismaAccessBrowser']);
  const expected = {
    Chrome: 'HKCU\\SOFTWARE\\Google\\Chrome\\NativeMessagingHosts',
    Brave: 'HKCU\\SOFTWARE\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts',
    Edge: 'HKCU\\SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts',
    Chromium: 'HKCU\\SOFTWARE\\Chromium\\NativeMessagingHosts',
    Arc: 'HKCU\\SOFTWARE\\ArcBrowser\\Arc\\NativeMessagingHosts',
    Vivaldi: 'HKCU\\SOFTWARE\\Vivaldi\\NativeMessagingHosts',
    Opera: 'HKCU\\SOFTWARE\\Opera Software\\Opera Stable\\NativeMessagingHosts',
    Island: 'HKCU\\SOFTWARE\\Island\\Island\\NativeMessagingHosts',
    PrismaAccessBrowser: 'HKCU\\SOFTWARE\\Palo Alto Networks\\PrismaAccessBrowser\\NativeMessagingHosts',
  };
  for (const [name, key] of Object.entries(expected)) assert.equal(registryKeyFor(name, HOST_NAME), `${key}\\${HOST_NAME}`, name);
  assert.throws(() => registryKeyFor('Chrome', 'bad name'), /Invalid Chrome host name/);
  assert.throws(() => registryKeyFor('Chrome', HOST_NAME, { platform: 'linux' }), /only exist on Windows/);
});

test('host manifests take exact chrome-extension origins and absolute stdio paths only', () => {
  const valid = { name: HOST_NAME, description: 'x', path: 'C:\\app\\native-host.cmd', type: 'stdio', allowed_origins: [ORIGIN] };
  assert.deepEqual(validateHostManifest(valid, { platform: 'win32' }).allowed_origins, [ORIGIN]);
  assert.throws(() => validateHostManifest({ ...valid, allowed_origins: ['chrome-extension://*/'] }, { platform: 'win32' }), /Invalid Chrome extension origin/);
  assert.throws(() => validateHostManifest({ ...valid, allowed_origins: ['https://example.com/'] }, { platform: 'win32' }), /Invalid Chrome extension origin/);
  assert.throws(() => validateHostManifest({ ...valid, allowed_origins: [ORIGIN, ORIGIN] }, { platform: 'win32' }), /Duplicate/);
  assert.throws(() => validateHostManifest({ ...valid, extra: true }, { platform: 'win32' }), /unknown field/);
  assert.throws(() => validateHostManifest({ ...valid, path: 'native-host.cmd' }, { platform: 'win32' }), /absolute/);
  assert.throws(() => validateHostManifest({ ...valid, type: 'socket' }, { platform: 'win32' }), /"stdio"/);
  assert.throws(() => validateHostManifest({ ...valid, description: ' ' }, { platform: 'win32' }), /short description/);
});

test('allowed origins come from an explicit list or the clone extension, and fail closed', () => {
  const official = `chrome-extension://${OBSERVED_EXTENSION_IDS[0]}/`;
  assert.deepEqual(allowedOriginsFromEnv({}, EXTENSION_ID), [ORIGIN]);
  assert.deepEqual(allowedOriginsFromEnv({ OPENCLAUDE_ALLOWED_ORIGINS: ` ${official} , ${ORIGIN} ` }, EXTENSION_ID), [official, ORIGIN]);
  assert.deepEqual(allowedOriginsFromEnv({ OPENCLAUDE_ALLOWED_ORIGINS: `${official},${official}` }, EXTENSION_ID), [official]);
  assert.throws(() => allowedOriginsFromEnv({ OPENCLAUDE_ALLOWED_ORIGINS: 'chrome-extension://*/' }, EXTENSION_ID), /Invalid Chrome extension origin/);
  assert.throws(() => allowedOriginsFromEnv({}, null), /No allowed Chrome extension origins/);
});

test('installing for all nine browsers writes one manifest and nine registry values', { skip: process.platform !== 'win32' }, () => {
  const dir = tempDir('ocb-browsers-');
  try {
    const manifestDir = path.win32.join(dir, 'hosts');
    const launcherPath = path.win32.join(dir, 'native-host.cmd');
    const registry = memoryRegistry();
    const result = installNativeHost({ platform: 'win32', manifestDir, launcherPath, runtime: process.execPath, socketDir: path.win32.join(dir, 's'), registry, browsers: browserNames });
    assert.deepEqual(result.browsers, browserNames);
    assert.equal(result.registryKeys.length, 9);
    assert.equal(registry.values.size, 9);
    for (const entry of result.registryKeys) {
      assert.equal(entry.manifestPath, result.manifestPath);
      assert.equal(registry.get(entry.key), result.manifestPath, entry.key);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(manifestDir, `${HOST_NAME}.json`), 'utf8'));
    assert.deepEqual(manifest.allowed_origins, [ORIGIN]);
    const launcher = fs.readFileSync(launcherPath, 'utf8');
    assert.match(launcher, /setlocal/);
    assert.match(launcher, new RegExp(`OPENCLAUDE_ALLOWED_ORIGINS=chrome-extension://${EXTENSION_ID}/`));
    assert.match(launcher, /native-host\.cjs" %\*/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a foreign registration is refused without force and uninstall removes only ours', { skip: process.platform !== 'win32' }, () => {
  const dir = tempDir('ocb-force-');
  try {
    const manifestDir = path.win32.join(dir, 'hosts');
    const launcherPath = path.win32.join(dir, 'native-host.cmd');
    const chromeKey = registryKeyFor('Chrome', HOST_NAME);
    const braveKey = registryKeyFor('Brave', HOST_NAME);
    const foreign = 'C:\\other-product\\host.json';
    const registry = memoryRegistry({ [chromeKey]: foreign });
    const options = { platform: 'win32', manifestDir, launcherPath, runtime: process.execPath, registry, browsers: ['Chrome', 'Brave'] };
    assert.throws(() => installNativeHost(options), /already points at/);
    const result = installNativeHost({ ...options, force: true });
    assert.equal(registry.get(chromeKey), result.manifestPath);
    registry.set(braveKey, foreign);
    uninstallNativeHost({ platform: 'win32', manifestDir, launcherPath, registry, browsers: ['Chrome', 'Brave'] });
    assert.equal(registry.values.has(chromeKey), false, 'our registration is removed');
    assert.equal(registry.get(braveKey), foreign, "another product's registration is left alone");
    assert.equal(fs.existsSync(result.manifestPath), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the official host alias needs its extension IDs passed explicitly', { skip: process.platform !== 'win32' }, () => {
  const dir = tempDir('ocb-official-');
  try {
    const options = { platform: 'win32', manifestDir: path.win32.join(dir, 'hosts'), launcherPath: path.win32.join(dir, 'native-host.cmd'), runtime: process.execPath, registry: memoryRegistry() };
    assert.throws(() => installNativeHost({ ...options, hostNames: [OFFICIAL_HOST_NAME] }), /needs its allowed extension IDs passed explicitly/);
    assert.throws(() => installNativeHost({ ...options, officialExtensionIds: [OBSERVED_EXTENSION_IDS[0]] }), /belongs only with the official host/);
    const { manifests } = installNativeHost({ ...options, hostNames: [HOST_NAME, OFFICIAL_HOST_NAME], officialExtensionIds: [OBSERVED_EXTENSION_IDS[0]] });
    assert.deepEqual(manifests[0].allowed_origins, [ORIGIN]);
    assert.deepEqual(manifests[1].allowed_origins, [`chrome-extension://${OBSERVED_EXTENSION_IDS[0]}/`]);
    assert.match(manifests[1].description, /compatibility/);
    assert.equal(manifests[1].path, path.win32.join(dir, 'native-host.cmd'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
