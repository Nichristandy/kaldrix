import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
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

  router.get('/:comicId', (req, res) => {
    const row = UUID.test(req.params.comicId) ? repo.get(req.params.comicId) : undefined;
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'Comic not found.');
    res.json({ comic: toDto(row) });
  });

  return router;
}

function duplicateError(existingId) {
  const err = new HttpError(409, 'DUPLICATE_COMIC', 'This file is already in your library.');
  err.details = { existingId };
  return err;
}
