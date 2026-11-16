import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const iconSet = path.join(root, 'build', 'icon.iconset');
const files = [['icon_16x16.png', 16], ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64], ['icon_128x128.png', 128], ['icon_256x256.png', 256]];

test('app icon source generates the complete packaging icon set', () => {
  assert.ok(fs.existsSync(path.join(root, 'assets', 'openclaude-icon.svg')));
  execFileSync(process.execPath, [path.join(root, 'scripts', 'generate-icon.mjs')], { stdio: 'ignore' });
  for (const [name, size] of files) {
    const data = fs.readFileSync(path.join(iconSet, name));
    assert.deepEqual([...data.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(data.readUInt32BE(16), size);
    assert.equal(data.readUInt32BE(20), size);
  }
});
