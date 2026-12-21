import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import busboy from 'busboy';
import { HttpError } from '../middleware/errorHandler.js';
import { EXTENSION_FORMATS } from './formats.js';

const HEAD_BYTES = 1024;

/** Strip control characters and path-ish noise; the result is for display only, never a path. */
export function sanitizeFilename(name) {
  return String(name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]+/g, '_')
    .trim()
    .slice(0, 255);
}

/**
 * Stream one multipart `file` field to a temp file while hashing it and
 * enforcing the size limit. Nothing is buffered beyond stream chunks and the
 * first KiB (kept for signature sniffing). Resolves with metadata; on any
 * failure the temp file is removed before the promise rejects.
 */
export function receiveUpload(req, { tmpDir, maxBytes }) {
  return new Promise((resolve, reject) => {
    let bb;
    try {
      bb = busboy({
        headers: req.headers,
        defParamCharset: 'utf8',
        limits: { files: 1, fields: 5, fieldSize: 1024, parts: 6 },
      });
    } catch {
      return reject(new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload must be multipart/form-data.'));
    }

    let settled = false;
    let fileTask = null;
    let writer = null;
    let tmpPath = null;

    const removeTmp = () =>
      new Promise((done) => {
        if (!tmpPath) return done();
        const rm = () => fs.rm(tmpPath, { force: true }, () => done());
        if (writer && !writer.closed) {
          writer.once('close', rm);
          writer.destroy();
        } else rm();
      });

    const fail = async (err) => {
      if (settled) return;
      settled = true;
      req.unpipe(bb);
      await removeTmp();
      reject(err instanceof HttpError ? err : new HttpError(400, 'MALFORMED_UPLOAD', 'The upload could not be read.'));
    };

    bb.on('file', (field, stream, info) => {
      if (settled || fileTask) return stream.resume();
      if (field !== 'file') {
        stream.resume();
        return fail(new HttpError(400, 'VALIDATION_ERROR', 'The upload field must be named "file".'));
      }
      const filename = sanitizeFilename(info.filename);
      const ext = path.extname(filename).toLowerCase();
      if (!filename || !EXTENSION_FORMATS.has(ext)) {
        stream.resume();
        return fail(new HttpError(415, 'UNSUPPORTED_TYPE', 'Only .cbz, .cbr and .pdf files are supported.'));
      }

      tmpPath = path.join(tmpDir, `${crypto.randomUUID()}.part`);
      writer = fs.createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 });
      const hash = crypto.createHash('sha256');
      const head = [];
      let headLen = 0;
      let size = 0;
      const meter = new Transform({
        transform(chunk, _enc, cb) {
          size += chunk.length;
          if (size > maxBytes) {
            return cb(new HttpError(413, 'FILE_TOO_LARGE', 'The file exceeds the maximum upload size.'));
          }
          hash.update(chunk);
          if (headLen < HEAD_BYTES) {
            const part = chunk.subarray(0, HEAD_BYTES - headLen);
            head.push(part);
            headLen += part.length;
          }
          cb(null, chunk);
        },
      });

      fileTask = pipeline(stream, meter, writer).then(() => ({
        filename,
        tmpPath,
        size,
        sha256: hash.digest('hex'),
        head: Buffer.concat(head),
      }));
      fileTask.catch(fail);
    });

    bb.on('filesLimit', () => fail(new HttpError(400, 'VALIDATION_ERROR', 'Upload one file at a time.')));
    bb.on('partsLimit', () => fail(new HttpError(400, 'VALIDATION_ERROR', 'Too many form parts.')));
    bb.on('error', fail);
    req.on('error', fail);
    bb.on('close', () => {
      if (settled) return;
      if (!fileTask) return fail(new HttpError(400, 'VALIDATION_ERROR', 'No file was uploaded.'));
      fileTask.then((result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      }, () => {});
    });

    req.pipe(bb);
  });
}
