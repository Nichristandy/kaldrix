import zlib from 'node:zlib';
import sharp from 'sharp';
import yazl from 'yazl';

/** A solid-colour image whose width encodes `id`, so page order can be asserted from metadata. */
export async function image(format, width, height = width + 50, { orientation } = {}) {
  let img = sharp({ create: { width, height, channels: 3, background: { r: width % 256, g: 80, b: 160 } } });
  if (orientation) img = img.withMetadata({ orientation });
  return img[format]().toBuffer();
}

/** Build a ZIP in memory. entries: [name, Buffer, { mode }?] */
export function makeZip(entries) {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const [name, data, opts] of entries) zip.addBuffer(data, name, opts);
    zip.end();
    const chunks = [];
    zip.outputStream.on('data', (c) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
}

/** yazl refuses "../" names, so build with a same-length placeholder and patch the bytes. */
export function patchName(zipBuf, from, to) {
  if (from.length !== to.length) throw new Error('same length required');
  const out = Buffer.from(zipBuf);
  let i = 0;
  while ((i = out.indexOf(from, i)) !== -1) { out.write(to, i, 'latin1'); i += from.length; }
  return out;
}

/** Mark every entry as encrypted (general purpose flag bit 0). */
export function markEncrypted(zipBuf) {
  const out = Buffer.from(zipBuf);
  for (let i = 0; i < out.length - 4; i++) {
    if (out.readUInt32LE(i) === 0x04034b50) out[i + 6] |= 1;
    if (out.readUInt32LE(i) === 0x02014b50) out[i + 8] |= 1;
  }
  return out;
}

/** Minimal RAR 4.x archive using the "store" method (no compression). */
export function makeRar4(entries) {
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
  const withCrc = (body) => Buffer.concat([u16(zlib.crc32(body) & 0xffff), body]);
  const parts = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])];
  parts.push(withCrc(Buffer.concat([Buffer.from([0x73]), u16(0), u16(13), u16(0), u32(0)]))); // main header
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = Buffer.concat([
      Buffer.from([0x74]), u16(0x8000), u16(32 + nameBuf.length),
      u32(data.length), u32(data.length), Buffer.from([2]), u32(zlib.crc32(data)), u32(0x5a21_0000),
      Buffer.from([20, 0x30]), u16(nameBuf.length), u32(0x20), nameBuf,
    ]);
    parts.push(withCrc(body), data);
  }
  parts.push(Buffer.from([0xc4, 0x3d, 0x7b, 0x00, 0x40, 0x07, 0x00])); // end of archive
  return Buffer.concat(parts);
}

/** A valid single-page PDF (with a correct xref table). */
export function makePdf(pages = 1) {
  const objs = [];
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  for (let i = 0; i < pages; i++) objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>');
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
