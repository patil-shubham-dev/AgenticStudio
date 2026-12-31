// package-win and the installer smoke test both need build/icon.ico. Windows Vista and later read
// PNG-compressed ICO entries, so the iconset PNGs go in unchanged; each entry stores its own width
// and height, which is why the PNG header is read instead of trusting the file name.
import fs from 'node:fs';
import path from 'node:path';

const ENTRIES = [[16, 'icon_16x16.png'], [32, 'icon_32x32.png'], [48, 'icon_32x32@2x.png'], [64, 'icon_32x32@2x.png'],
  [128, 'icon_128x128.png'], [256, 'icon_256x256.png']];

export function buildIco({ iconSet, output }) {
  if (!fs.existsSync(iconSet)) throw new Error(`Icon set not found: ${iconSet}`);
  const icons = ENTRIES
    .filter(([, file], index, all) => all.findIndex(([, other]) => other === file) === index)
    .map(([, file]) => fs.readFileSync(path.join(iconSet, file)))
    .map((data) => ({ data, width: data.readUInt32BE(16), height: data.readUInt32BE(20) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(icons.length, 4);
  let offset = 6 + 16 * icons.length;
  const entries = icons.map(({ data, width, height }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(width >= 256 ? 0 : width, 0); entry.writeUInt8(height >= 256 ? 0 : height, 1);
    entry.writeUInt16LE(1, 4); entry.writeUInt16LE(32, 6); entry.writeUInt32LE(data.length, 8); entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, Buffer.concat([header, ...entries, ...icons.map(({ data }) => data)]));
  return { file: output, sizes: icons.map(({ width }) => width) };
}
