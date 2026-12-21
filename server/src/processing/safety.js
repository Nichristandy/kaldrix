import path from 'node:path';
import { ProcessingError } from './errors.js';
import { compareNatural } from './naturalSort.js';

/** Raster formats Sharp can decode. Everything else in an archive is ignored. */
export const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.tif', '.tiff']);

/**
 * Validate an archive entry name. Absolute paths, drive letters, NUL bytes and
 * ".." segments make the whole archive invalid (never silently "fixed").
 * Returns the name with forward slashes.
 */
export function validateEntryName(name) {
  const normalized = String(name).replaceAll('\\', '/');
  if (normalized.includes('\0') || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new ProcessingError('The archive contains unsafe file paths.');
  }
  if (normalized.split('/').includes('..')) {
    throw new ProcessingError('The archive contains unsafe file paths.');
  }
  return normalized;
}

/**
 * Decide which entries become pages, enforcing safety limits *before* anything
 * is extracted. `entries`: { key, name, size, isDirectory, isEncrypted, isSymlink }.
 * Returns pages in natural reading order: { key, name, size, ext }.
 */
export function planPages(entries, limits) {
  if (entries.length > limits.maxEntries) {
    throw new ProcessingError(`The archive has too many entries (limit ${limits.maxEntries}).`);
  }
  const seen = new Set();
  const pages = [];
  let total = 0;
  for (const entry of entries) {
    const name = validateEntryName(entry.name);
    if (entry.isSymlink) throw new ProcessingError('The archive contains symbolic links.');
    if (entry.isDirectory) continue;
    if (seen.has(name)) throw new ProcessingError('The archive contains duplicate file names.');
    seen.add(name);

    const ext = path.posix.extname(name).toLowerCase();
    const base = path.posix.basename(name);
    if (!IMAGE_EXTENSIONS.has(ext) || base.startsWith('.') || name.startsWith('__MACOSX/')) continue;

    if (entry.isEncrypted) throw new ProcessingError('The archive is password-protected.');
    if (!(entry.size >= 0) || entry.size > limits.maxPageBytes) {
      throw new ProcessingError('The archive contains an image that is too large.');
    }
    total += entry.size;
    if (total > limits.maxTotalBytes) {
      throw new ProcessingError('The archive is too large when uncompressed.');
    }
    pages.push({ key: entry.key, name, size: entry.size, ext });
  }
  if (!pages.length) throw new ProcessingError('The archive contains no supported images.');
  pages.sort((a, b) => compareNatural(a.name, b.name));
  return pages;
}

export const rawName = (index, ext) => `${String(index + 1).padStart(5, '0')}${ext}`;
