import test from 'node:test';
import assert from 'node:assert/strict';
import { provisionWindowsCowork } from '../electron/cowork-runtime/provision.mjs';

const HASH = 'c'.repeat(64);
const inspect = async () => ({ assetsAvailable: true, assets: { disk: { realPath: 'C:\\cowork.vhdx' } }, root: 'C:\\ref' });

test('Windows Cowork provisioning requires explicit guest SDK delivery metadata', async () => {
  await assert.rejects(() => provisionWindowsCowork({ inspect, sdkStorageSubpath: '', sdkVersion: '' }), /SDK/);
  const result = await provisionWindowsCowork({ inspect, sdkStorageSubpath: 'sdk/1.2.3', sdkVersion: '1.2.3', hashFile: async () => HASH });
  assert.deepEqual(result, {
    bundle: 'C:\\cowork.vhdx',
    sdkStorageSubpath: 'sdk/1.2.3',
    sdkVersion: '1.2.3',
    referenceRoot: 'C:\\ref',
    diskSha256: HASH,
    staging: ['reference-verified', 'disk-hashed', 'sdk-contract-verified'],
  });
});

test('Windows Cowork provisioning rejects SDK path traversal and malformed versions', async () => {
  for (const sdkStorageSubpath of ['../sdk', '/sdk', 'sdk//1', 'sdk\\1', './sdk', 'sdk/../1']) {
    await assert.rejects(
      () => provisionWindowsCowork({ inspect, sdkStorageSubpath, sdkVersion: '1.2.3', hashFile: async () => HASH }),
      /clean relative POSIX path/,
    );
  }
  for (const sdkVersion of ['', '1', '1.2.3;rm', '../1.2.3']) {
    await assert.rejects(
      () => provisionWindowsCowork({ inspect, sdkStorageSubpath: 'sdk/1.2.3', sdkVersion, hashFile: async () => HASH }),
      /SDK version|SDK/,
    );
  }
});

test('Windows Cowork provisioning fails when the disk cannot be hashed', async () => {
  await assert.rejects(
    () => provisionWindowsCowork({ inspect, sdkStorageSubpath: 'sdk/1.2.3', sdkVersion: '1.2.3', hashFile: async () => 'not-a-hash' }),
    /checksum/,
  );
});
