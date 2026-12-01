import fs from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';

// The single source of truth for the app icon. Windows packaging turns this
// iconset into build/icon.ico; macOS packaging reads build/icon.icns.
const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'build', 'icon.iconset');
const source = path.join(root, 'assets', 'openclaude-icon.svg');
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(source, path.join(root, 'build', 'icon.svg'));

function renderSvg(size) {
  const svg = fs.readFileSync(source, 'utf8');
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}

for (const [name, size] of [['icon_16x16.png', 16], ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64], ['icon_128x128.png', 128], ['icon_256x256.png', 256]])
  fs.writeFileSync(path.join(out, name), renderSvg(size));
console.log(`Generated Agentic Studio icon set in ${out}`);
