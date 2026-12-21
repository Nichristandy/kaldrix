import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { HttpError } from '../middleware/errorHandler.js';
import { resolveInside } from '../utils/paths.js';
import { EXTENSION_FORMATS, FORMATS, STATUSES, detectFormat } from './formats.js';
import { toDto } from './repo.js';
import { receiveUpload } from './upload.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(STATUSES).optional(),
  format: z.enum(FORMATS).optional(),
  sort: z.enum(['title', 'createdAt', 'lastRead']).default('createdAt'),
  order: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});

const progressBody = z.object({ currentPage: z.number().int().min(1).max(10_000_000) });

function titleFrom(filename) {
  const title = path.basename(filename, path.extname(filename)).trim().slice(0, 200);
  return title || 'Untitled';
}

export function comicsRouter({ config, repo, queue }) {
  const router = Router();

  router.get('/', (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new HttpError(400, 'VALIDATION_ERROR', `${issue.path.join('.')}: ${issue.message}`);
    }
    const query = parsed.data;
    query.order ??= query.sort === 'title' ? 'asc' : 'desc';
    const { rows, total } = repo.list(query);
    res.json({
      items: rows.map(toDto),
      page: query.page,
      limit: query.limit,
      total,
      limits: { maxUploadBytes: config.maxUploadBytes, extensions: [...EXTENSION_FORMATS.keys()] },
    });
  });

  router.post('/', async (req, res) => {
    const declared = Number(req.get('content-length'));
    if (Number.isFinite(declared) && declared > config.maxUploadBytes + 1024 * 1024) {
      res.set('Connection', 'close');
      throw new HttpError(413, 'FILE_TOO_LARGE', 'The file exceeds the maximum upload size.');
    }

    let upload;
    try {
      upload = await receiveUpload(req, { tmpDir: config.storage.uploadTmp, maxBytes: config.maxUploadBytes });
    } catch (err) {
      res.set('Connection', 'close'); // do not keep reading an unwanted body
      throw err;
    }

    try {
      const format = detectFormat(upload.head);
      if (!format) {
        throw new HttpError(415, 'INVALID_FILE', 'The file content is not a valid CBZ, CBR or PDF.');
      }
      const duplicate = repo.findIdBySha256(upload.sha256);
      if (duplicate) throw duplicateError(duplicate);

      const id = crypto.randomUUID();
      const originalPath = `originals/${id}.${format}`; // opaque id, never the uploaded name
      const finalPath = resolveInside(config.storage.root, originalPath);
      await fs.rename(upload.tmpPath, finalPath);

      let row;
      try {
        row = repo.insert({
          id,
          title: titleFrom(upload.filename),
          originalFilename: upload.filename,
          format,
          originalPath,
          sizeBytes: upload.size,
          sha256: upload.sha256,
        });
      } catch (err) {
        await fs.rm(finalPath, { force: true });
        const existing = String(err.code).startsWith('SQLITE_CONSTRAINT') && repo.findIdBySha256(upload.sha256);
        throw existing ? duplicateError(existing) : err;
      }
      queue.enqueue(id);
      res.status(201).json({ comic: toDto(row) });
    } finally {
      await fs.rm(upload.tmpPath, { force: true });
    }
  });

  const findComic = (id) => {
    const row = UUID.test(id) ? repo.get(id) : undefined;
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'Comic not found.');
    return row;
  };
  const sendStored = (res, relativePath, headers) => {
    const abs = resolveInside(config.storage.root, relativePath); // never leaves the storage root
    if (!existsSync(abs)) throw new HttpError(404, 'NOT_FOUND', 'File not found.');
    res.sendFile(abs, { dotfiles: 'deny', cacheControl: false, headers });
  };

  router.get('/:comicId', (req, res) => {
    res.json({ comic: toDto(findComic(req.params.comicId)) });
  });

  router.get('/:comicId/cover', (req, res) => {
    const row = findComic(req.params.comicId);
    if (!row.cover_path) throw new HttpError(404, 'NOT_FOUND', 'This comic has no cover yet.');
    // Clients add ?v=<updatedAt>, so the URL changes whenever the cover is regenerated.
    sendStored(res, row.cover_path, { 'Cache-Control': 'private, max-age=86400' });
  });

  // One optimized page. The URL carries only comic id and page number, never a path.
  router.get('/:comicId/pages/:pageNumber', (req, res) => {
    const row = findComic(req.params.comicId);
    if (row.source_format === 'pdf') {
      throw new HttpError(404, 'NOT_FOUND', 'PDF pages are rendered in the browser from the original file.');
    }
    if (row.status !== 'ready') throw new HttpError(409, 'NOT_READY', 'This comic has not been processed yet.');
    const n = /^[1-9]\d{0,6}$/.test(req.params.pageNumber) ? Number(req.params.pageNumber) : 0;
    const page = n >= 1 && n <= row.page_count ? repo.getPage(row.id, n) : undefined;
    if (!page) throw new HttpError(404, 'NOT_FOUND', 'Page not found.');
    // Clients add ?v=<updatedAt>, so a rebuilt cache gets fresh URLs. Private: never a shared cache.
    sendStored(res, page.relative_path, { 'Content-Type': page.mime_type, 'Cache-Control': 'private, max-age=86400' });
  });

  router.get('/:comicId/progress', (req, res) => {
    const row = findComic(req.params.comicId);
    const progress = repo.getProgress(row.id);
    res.json({ currentPage: progress?.current_page ?? 1, updatedAt: progress?.updated_at ?? null });
  });

  router.put('/:comicId/progress', (req, res) => {
    const row = findComic(req.params.comicId);
    const parsed = progressBody.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', 'currentPage must be a whole number of 1 or more.');
    if (!row.page_count) throw new HttpError(409, 'NOT_READY', 'This comic has not been processed yet.');
    if (parsed.data.currentPage > row.page_count) {
      throw new HttpError(400, 'VALIDATION_ERROR', `currentPage must be between 1 and ${row.page_count}.`);
    }
    res.json(repo.saveProgress(row.id, parsed.data.currentPage));
  });

  // Authenticated original download; also what PDF.js reads (Range requests are supported).
  router.get('/:comicId/original', (req, res) => {
    const row = findComic(req.params.comicId);
    const filename = `${row.title}.${row.source_format}`;
    const mimes = { pdf: 'application/pdf', cbz: 'application/vnd.comicbook+zip', cbr: 'application/vnd.comicbook-rar' };
    sendStored(res, row.original_path, {
      'Content-Type': mimes[row.source_format],
      'Content-Disposition': `${row.source_format === 'pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-cache',
    });
  });

  // Rebuild the cache (or retry a failed comic) from the untouched original.
  router.post('/:comicId/rebuild-cache', (req, res) => {
    const row = findComic(req.params.comicId);
    if (!repo.requeue(row.id)) {
      throw new HttpError(409, 'BUSY', 'This comic is already waiting to be processed or is being processed.');
    }
    queue.enqueue(row.id);
    res.status(202).json({ comic: toDto(repo.get(row.id)) });
  });

  return router;
}

function duplicateError(existingId) {
  const err = new HttpError(409, 'DUPLICATE_COMIC', 'This file is already in your library.');
  err.details = { existingId };
  return err;
}
