import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { ProcessingError } from '../errors.js';
import { planPages, rawName } from '../safety.js';

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

const openZip = (file) =>
  new Promise((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true, autoClose: false, decodeStrings: true, validateEntrySizes: true }, (err, zip) =>
      err ? reject(err) : resolve(zip)),
  );

const readEntries = (zip) =>
  new Promise((resolve, reject) => {
    const list = [];
    zip.on('entry', (entry) => { list.push(entry); zip.readEntry(); });
    zip.on('end', () => resolve(list));
    zip.on('error', reject);
    zip.readEntry();
  });

const openStream = (zip, entry) =>
  new Promise((resolve, reject) => zip.openReadStream(entry, (err, stream) => (err ? reject(err) : resolve(stream))));

function mapError(err) {
  if (err instanceof ProcessingError) return err;
  // yauzl itself refuses traversal/absolute/backslash names while reading the directory.
  if (/relative path|absolute path|invalid characters in fileName/i.test(err?.message ?? '')) {
    return new ProcessingError('The archive contains unsafe file paths.');
  }
  return new ProcessingError('The ZIP archive is damaged or uses an unsupported feature.');
}

/**
 * Open a CBZ: the whole central directory is inspected first; nothing is
 * extracted unless every safety check passes. Pages are then streamed one at
 * a time to `rawDir` under generated names (entry names never become paths).
 */
export async function openZipSource(file, rawDir, limits) {
  let zip;
  try {
    zip = await openZip(file);
  } catch (err) {
    throw mapError(err);
  }
  try {
    if (zip.entryCount > limits.maxEntries) {
      throw new ProcessingError(`The archive has too many entries (limit ${limits.maxEntries}).`);
    }
    const entries = await readEntries(zip);
    const byKey = new Map(entries.map((e) => [e.fileName, e]));
    const pages = planPages(
      entries.map((e) => ({
        key: e.fileName,
        name: e.fileName,
        size: e.uncompressedSize,
        isDirectory: e.fileName.endsWith('/'),
        isEncrypted: e.isEncrypted(),
        isSymlink: e.versionMadeBy >> 8 === 3 && ((e.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK,
      })),
      limits,
    );

    return {
      pages,
      async iterate(onPage) {
        for (const [index, page] of pages.entries()) {
          const rawPath = path.join(rawDir, rawName(index, page.ext));
          try {
            const stream = await openStream(zip, byKey.get(page.key));
            let written = 0;
            const meter = new Transform({
              transform(chunk, _enc, cb) {
                written += chunk.length;
                if (written > limits.maxPageBytes) return cb(new ProcessingError('The archive contains an image that is too large.'));
                cb(null, chunk);
              },
            });
            await pipeline(stream, meter, fs.createWriteStream(rawPath, { flags: 'wx', mode: 0o600 }));
          } catch (err) {
            throw mapError(err);
          }
          await onPage({ index, rawPath, ext: page.ext });
        }
      },
      close: () => zip.close(),
    };
  } catch (err) {
    zip.close();
    throw mapError(err);
  }
}
