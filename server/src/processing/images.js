import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ProcessingError } from './errors.js';

sharp.cache(false); // pages are processed once; do not keep decoded data around

// WebP cannot encode a side longer than 16383 px (tall webtoon strips exist).
const WEBP_MAX_SIDE = 16383;
const BROWSER_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif' };
const THUMB_WIDTH = 400;

export const pageName = (index, ext) => `${String(index + 1).padStart(5, '0')}${ext}`;

/**
 * Convert one extracted page into `pagesDir`. Policy (documented in docs/02):
 *  - WebP at the configured quality, original pixel dimensions, EXIF orientation applied, metadata stripped.
 *  - The source file is kept instead when it is already WebP, when a side exceeds the WebP limit
 *    (TIFF is converted to PNG in that case), or when the WebP would be larger than the source.
 * Returns the page record (file name relative to `pagesDir`, mime, size, dimensions).
 */
export async function convertPage(rawPath, ext, pagesDir, index, { quality }) {
  const input = () => sharp(rawPath, { failOn: 'error' });
  let meta;
  try {
    meta = await input().metadata();
  } catch {
    throw new ProcessingError('An image could not be decoded.');
  }
  if (!meta.width || !meta.height) throw new ProcessingError('An image could not be decoded.');
  // EXIF orientations 5-8 swap width and height once auto-oriented.
  const swap = meta.orientation >= 5;
  const width = swap ? meta.height : meta.width;
  const height = swap ? meta.width : meta.height;
  const sourceSize = (await fs.stat(rawPath)).size;

  const keepSource = async () => {
    const name = pageName(index, ext);
    await fs.rename(rawPath, path.join(pagesDir, name));
    return { name, mime: BROWSER_MIME[ext], width, height, size: sourceSize };
  };

  if (ext === '.tif' || ext === '.tiff') {
    // Browsers cannot display TIFF: PNG if WebP is impossible, otherwise WebP below.
    if (Math.max(width, height) > WEBP_MAX_SIDE) {
      const name = pageName(index, '.png');
      const info = await input().rotate().png().toFile(path.join(pagesDir, name));
      return { name, mime: 'image/png', width: info.width, height: info.height, size: info.size };
    }
  } else if (ext === '.webp' || Math.max(width, height) > WEBP_MAX_SIDE) {
    return keepSource();
  }

  const name = pageName(index, '.webp');
  const out = path.join(pagesDir, name);
  try {
    const info = await input().rotate().webp({ quality, effort: 4 }).toFile(out);
    if (info.size > sourceSize && BROWSER_MIME[ext]) {
      await fs.rm(out, { force: true });
      return keepSource();
    }
    return { name, mime: 'image/webp', width: info.width, height: info.height, size: info.size };
  } catch {
    await fs.rm(out, { force: true });
    throw new ProcessingError('An image could not be converted.');
  }
}

/** Cover thumbnail: at most 400 px wide, never upscaled. */
export async function makeThumbnail(rawPath, destPath) {
  try {
    await sharp(rawPath, { failOn: 'error' })
      .rotate()
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(destPath);
  } catch {
    throw new ProcessingError('Page 1: An image could not be decoded.');
  }
}
