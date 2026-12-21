// Regenerates the PWA icons from one vector glyph: node tools/make-icons.js
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/public');
const BG = '#0f1115';
const FG = '#6d8cff';

const glyph = (scale) => `
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)" stroke="${FG}" stroke-width="58" stroke-linecap="round" fill="none">
    <line x1="180" y1="132" x2="180" y2="380"/>
    <line x1="196" y1="262" x2="336" y2="132"/>
    <line x1="228" y1="246" x2="344" y2="380"/>
  </g>`;
// "any": rounded tile. "maskable": full bleed, glyph kept inside the central safe zone.
const tile = (rx, scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${rx}" fill="${BG}"/>${glyph(scale)}</svg>`;

await fs.mkdir(path.join(out, 'icons'), { recursive: true });
const png = (svg, size, file) => sharp(Buffer.from(svg)).resize(size, size).png({ compressionLevel: 9 }).toFile(path.join(out, 'icons', file));
await Promise.all([
  png(tile(96, 0.95), 192, 'icon-192.png'),
  png(tile(96, 0.95), 512, 'icon-512.png'),
  png(tile(0, 0.68), 512, 'maskable-512.png'),
  png(tile(0, 0.8), 180, 'apple-touch-icon.png'),
]);
await fs.writeFile(path.join(out, 'icons', 'icon.svg'), tile(96, 0.95));
console.log('icons written to', path.join(out, 'icons'));
