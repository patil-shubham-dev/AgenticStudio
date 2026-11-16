import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'build', 'icon.iconset');
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(root, 'assets', 'openclaude-icon.svg'), path.join(root, 'build', 'icon.svg'));

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type);
  const body = Buffer.concat([name, data]);
  const header = Buffer.alloc(4); header.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([header, body, checksum]);
}
function png(width) {
  const scale = 4, size = width * scale, pixels = Buffer.alloc(size * size * 4);
  const put = (x, y, rgba) => { if (x < 0 || y < 0 || x >= size || y >= size) return; const at = (y * size + x) * 4; pixels.set(rgba, at); };
  const blend = (x, y, rgba, alpha = 1) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const at = (y * size + x) * 4, a = Math.max(0, Math.min(1, alpha));
    for (let i = 0; i < 3; i++) pixels[at + i] = Math.round(pixels[at + i] * (1 - a) + rgba[i] * a);
    pixels[at + 3] = 255;
  };
  const rounded = (x, y, w, h, r) => {
    const xx = x * scale, yy = y * scale, ww = w * scale, hh = h * scale, rr = r * scale;
    for (let py = yy; py < yy + hh; py++) for (let px = xx; px < xx + ww; px++) {
      const dx = Math.max(xx + rr - px, 0, px - (xx + ww - rr - 1));
      const dy = Math.max(yy + rr - py, 0, py - (yy + hh - rr - 1));
      const inside = (dx * dx + dy * dy <= rr * rr);
      if (inside) { const t = (px - xx) / ww * .55 + (py - yy) / hh * .45; put(px, py, [Math.round(36 - 19 * t), Math.round(33 - 17 * t), Math.round(31 - 16 * t), 255]); }
    }
  };
  rounded(0, 0, width, width, 224 * width / 1024);
  const center = width / 2, radius = width * .28, stroke = width * .09;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x / scale, py = y / scale, dx = px - center, dy = py - center, distance = Math.hypot(dx, dy);
    let angle = Math.atan2(dy, dx); if (angle < 0) angle += Math.PI * 2;
    const gap = angle > 5.05 || angle < .15;
    if (!gap && Math.abs(distance - radius) < stroke / 2) {
      const t = (px + py) / width / 2;
      blend(x, y, [243 - Math.round(74 * t), 160 - Math.round(84 * t), 132 - Math.round(78 * t)], 1);
    }
  }
  const diamond = width * .09;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x / scale, py = y / scale, dx = Math.abs(px - width * .374), dy = Math.abs(py - width * .45);
    if (dx + dy < diamond) blend(x, y, [245, 193, 173]);
    const sx = Math.abs(px - width * .691), sy = Math.abs(py - width * .274);
    if (sx + sy < width * .038 || (sx < width * .013 && sy < width * .08) || (sy < width * .013 && sx < width * .08)) blend(x, y, [255, 244, 237]);
  }
  const rows = []; for (let y = 0; y < size; y++) rows.push(Buffer.concat([Buffer.from([0]), pixels.subarray(y * size * 4, (y + 1) * size * 4)]));
  const raw = zlib.deflateSync(Buffer.concat(rows), { level: 9 });
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', raw), chunk('IEND', Buffer.alloc(0))]);
}

function renderSvg(size) {
  const svg = fs.readFileSync(path.join(root, 'assets', 'openclaude-icon.svg'), 'utf8');
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}

for (const [name, size] of [['icon_16x16.png', 16], ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64], ['icon_128x128.png', 128], ['icon_256x256.png', 256]])
  fs.writeFileSync(path.join(out, name), renderSvg(size));
console.log(`Generated OpenClaude icon set in ${out}`);
