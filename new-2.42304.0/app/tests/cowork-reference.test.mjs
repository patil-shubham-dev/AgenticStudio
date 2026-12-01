import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspectCoworkReference, inspectWindowsCoworkReference } from '../electron/cowork-runtime/reference.mjs';

test('reference discovery is metadata-only, follows rootfs links and never adopts session disks', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cowork-reference-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const entries = ['vm-bundle/vmlinuz', 'vm-bundle/initrd-micro', 'root.img', 'guest-claude',
    'claude-unpacked/node_modules/@ant/claude-swift/js/index.js',
    'claude-unpacked/node_modules/@ant/claude-swift/build/Release/swift_addon.node'];
  for (const name of entries) {
    const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, name.endsWith('index.js') ? 'throw Error("must not load native code during inspection");' : 'fixture');
  }
  let linked = false;
  try {
    await fs.symlink('../root.img', path.join(root, 'vm-bundle/rootfs.img'));
    await fs.symlink('/missing/private/session.img', path.join(root, 'vm-bundle/sessiondata.img'));
    linked = true;
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    await fs.copyFile(path.join(root, 'root.img'), path.join(root, 'vm-bundle/rootfs.img'));
  }
  const result = await inspectCoworkReference({ root, platform: 'darwin', arch: 'arm64' });
  assert.equal(result.assetsAvailable, true);
  assert.equal(result.assets.rootfs.linked, linked);
  assert.equal(result.readyToRun, false);
  assert.equal(Object.hasOwn(result.assets, 'sessiondata'), false);
  assert.deepEqual(result.missing, []);
  await fs.unlink(path.join(root, 'root.img'));
  assert.deepEqual((await inspectCoworkReference({ root })).missing, linked ? ['rootfs'] : []);
  assert.equal((await inspectCoworkReference({ root, platform: 'linux', arch: 'arm64' })).supported, false);
});

test('Windows Cowork discovery recognizes the service and VHDX without claiming runtime support', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cowork-win-reference-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'cowork-svc.exe'), 'fixture');
  await fs.writeFile(path.join(root, 'smol-bin.x64.vhdx'), 'fixture');
  const result = await inspectWindowsCoworkReference({ root, platform: 'win32', arch: 'x64' });
  assert.equal(result.assetsAvailable, true);
  assert.equal(result.readyToRun, false);
  assert.deepEqual(result.missing, []);
});
