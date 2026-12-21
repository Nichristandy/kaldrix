import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveInside } from '../utils/paths.js';
import { convertPage, makeThumbnail } from './images.js';
import { getPdfInfo } from './pdf.js';
import { openRarSource } from './sources/rar.js';
import { openZipSource } from './sources/zip.js';

/** Bump when the processing pipeline changes in a way that warrants a cache rebuild. */
export const PROCESSING_VERSION = 'p1';

const exists = (p) => fs.access(p).then(() => true, () => false);

/**
 * Build the job processor used by the queue. Originals are only ever read.
 * Output is assembled in a per-job temp dir on the cache volume and moved into
 * place atomically; the temp dir is always removed.
 */
export function createProcessor({ config, repo, logger }) {
  const limits = config.archiveLimits;
  const root = config.storage.root;

  async function processArchive(row, jobDir, coverStage) {
    const original = resolveInside(root, row.original_path);
    const rawDir = path.join(jobDir, 'raw');
    const pagesDir = path.join(jobDir, 'pages');
    await fs.mkdir(rawDir, { recursive: true });
    await fs.mkdir(pagesDir, { recursive: true });

    const open = row.source_format === 'cbz' ? openZipSource : openRarSource;
    const source = await open(original, rawDir, limits);
    const pages = new Array(source.pages.length);
    try {
      await source.iterate(async ({ index, rawPath, ext }) => {
        if (index === 0) await makeThumbnail(rawPath, coverStage);
        try {
          pages[index] = await convertPage(rawPath, ext, pagesDir, index, config.image);
        } catch (err) {
          err.message = `Page ${index + 1}: ${err.message}`;
          throw err;
        }
        await fs.rm(rawPath, { force: true });
      });
    } finally {
      await source.close();
    }
    if (pages.some((p) => !p)) throw new Error('missing pages after extraction');

    // Swap the finished cache into place; keep the previous one until the swap succeeded.
    const cacheRel = `cache/${row.id}`;
    const finalCache = resolveInside(root, cacheRel);
    const backup = path.join(jobDir, 'previous');
    const hadPrevious = await exists(finalCache);
    if (hadPrevious) await fs.rename(finalCache, backup);
    try {
      await fs.rename(pagesDir, finalCache);
    } catch (err) {
      if (hadPrevious) await fs.rename(backup, finalCache).catch(() => {});
      throw err;
    }
    const coverRel = `thumbnails/${row.id}.webp`;
    await fs.rename(coverStage, resolveInside(root, coverRel));

    return {
      pageCount: pages.length,
      coverPath: coverRel,
      cachePath: cacheRel,
      pages: pages.map((p, i) => ({
        pageNumber: i + 1,
        relativePath: `${cacheRel}/${p.name}`,
        mimeType: p.mime,
        width: p.width,
        height: p.height,
        sizeBytes: p.size,
      })),
    };
  }

  async function processPdf(row) {
    const { pageCount } = await getPdfInfo(resolveInside(root, row.original_path));
    return { pageCount, coverPath: null, cachePath: null, pages: [] };
  }

  return async function processComic(id) {
    const row = repo.get(id);
    if (!row || row.status !== 'queued') return;
    repo.markProcessing(id);
    const jobId = crypto.randomUUID();
    const jobDir = path.join(config.storage.cacheTmp, jobId);
    // Each storage dir is its own volume in Docker and rename() cannot cross volumes, so the cover
    // is staged inside the thumbnails dir (hidden name, purged on startup) and renamed within it.
    const coverStage = path.join(config.storage.thumbnails, `.${id}.${jobId}.tmp`);
    try {
      const result = row.source_format === 'pdf' ? await processPdf(row) : await processArchive(row, jobDir, coverStage);
      repo.completeProcessing(id, {
        ...result,
        version: PROCESSING_VERSION,
        format: config.image.format,
        quality: config.image.quality,
      });
      logger.info({ comicId: id, pages: result.pageCount }, 'comic processed');
    } catch (err) {
      logger.error({ err, comicId: id }, 'processing failed');
      repo.markFailed(id, err?.expose ? err.message : 'The file could not be processed.');
    } finally {
      await fs.rm(jobDir, { recursive: true, force: true });
      await fs.rm(coverStage, { force: true });
    }
  };
}
