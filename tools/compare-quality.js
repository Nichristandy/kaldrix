#!/usr/bin/env node
/**
 * Compare WebP settings on real comic pages (docs/02 section 6: "compare lossy and
 * lossless on representative pages"). Extract a few manga and colour pages from
 * your own archives into a folder, then:
 *
 *   node tools/compare-quality.js <folder-or-image...> [--qualities 80,85,88,90,92]
 *
 * Reports bytes and PSNR (higher is closer to the source; ~40 dB+ is usually
 * hard to tell apart) for each quality plus lossless. PSNR is a rough guide:
 * always look at a few outputs yourself.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const args = process.argv.slice(2);
const qIndex = args.indexOf('--qualities');
const qualities = qIndex >= 0 ? args.splice(qIndex, 2)[1].split(',').map(Number) : [80, 85, 88, 90, 92];
const EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.tif', '.tiff']);

const files = args.flatMap((a) =>
  fs.statSync(a).isDirectory()
    ? fs.readdirSync(a).filter((f) => EXT.has(path.extname(f).toLowerCase())).sort().map((f) => path.join(a, f))
    : [a]);
if (!files.length) {
  console.error('Usage: node tools/compare-quality.js <folder-or-image...> [--qualities 80,85,88,90,92]');
  process.exit(1);
}

const rgb = async (input) => sharp(input).rotate().flatten({ background: '#fff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });

function psnr(a, b) {
  if (a.info.width !== b.info.width || a.info.height !== b.info.height) return NaN;
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) { const d = a.data[i] - b.data[i]; sum += d * d; }
  const mse = sum / a.data.length;
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
}
const kb = (n) => (n / 1024).toFixed(0).padStart(6);
const totals = new Map();

for (const file of files) {
  const source = fs.statSync(file).size;
  const ref = await rgb(file);
  const m = await sharp(file).metadata();
  console.log(`\n${path.basename(file)}  ${m.width}x${m.height} ${m.format}  source ${kb(source)} KB`);
  const variants = [...qualities.map((q) => [`q${q}`, { quality: q }]), ['lossless', { lossless: true }]];
  for (const [label, opts] of variants) {
    const out = await sharp(file).rotate().webp({ ...opts, effort: 4 }).toBuffer();
    const score = psnr(ref, await rgb(out));
    const t = totals.get(label) ?? { bytes: 0, source: 0, psnr: [] };
    t.bytes += out.length; t.source += source; t.psnr.push(score); totals.set(label, t);
    console.log(`  ${label.padEnd(9)} ${kb(out.length)} KB  ${(out.length / source * 100).toFixed(0).padStart(4)}% of source  PSNR ${Number.isFinite(score) ? score.toFixed(1) : '∞'} dB`);
  }
}
console.log('\nTotals over', files.length, 'page(s):');
for (const [label, t] of totals) {
  const finite = t.psnr.filter(Number.isFinite);
  const min = finite.length ? Math.min(...finite).toFixed(1) : '∞';
  console.log(`  ${label.padEnd(9)} ${kb(t.bytes)} KB  ${(t.bytes / t.source * 100).toFixed(0).padStart(4)}% of source  worst-page PSNR ${min} dB`);
}
