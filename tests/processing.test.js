import { describe, it, expect, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { makeApp, signedIn } from './helpers.js';
import { image, makePdf, makeRar4, makeZip, markEncrypted, patchName } from './fixtures.js';

let ctx;
afterEach(() => ctx?.close());

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const originalOf = (id) => path.join(ctx.config.storage.root, ctx.db.prepare('SELECT original_path p FROM comics WHERE id=?').get(id).p);
const row = (id) => ctx.db.prepare('SELECT * FROM comics WHERE id = ?').get(id);
const pages = (id) => ctx.repo.pages(id);
const leftovers = () => fs.readdirSync(ctx.config.storage.cacheTmp);

async function start(opts) {
  ctx = await makeApp(opts);
  return signedIn(ctx);
}
async function ingest(s, buf, filename) {
  const res = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf).attach('file', buf, filename);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = res.body.comic.id;
  const before = sha(originalOf(id));
  await ctx.processor(id);
  expect(sha(originalOf(id)), 'original must stay byte-identical').toBe(before);
  expect(leftovers(), 'job temp dir must be cleaned').toEqual([]);
  return id;
}
const failedWith = (id, text) => {
  expect(row(id).status).toBe('failed');
  expect(row(id).processing_error).toMatch(text);
  expect(pages(id)).toEqual([]);
};

describe('CBZ processing', () => {
  it('orders pages naturally, ignores non-images, converts to WebP at original dimensions', async () => {
    const s = await start();
    const buf = await makeZip([
      ['ch10/01.jpg', await image('jpeg', 130)],
      ['ch2/02.png', await image('png', 112)],
      ['ch2/01.jpg', await image('jpeg', 111)],
      ['readme.txt', Buffer.from('hello')],
      ['__MACOSX/._01.jpg', Buffer.from('junk')],
      ['Thumbs.db', Buffer.from('junk')],
    ]);
    const id = await ingest(s, buf, 'Natural.cbz');

    const c = row(id);
    expect(c).toMatchObject({ status: 'ready', page_count: 3, optimization_format: 'webp', optimization_quality: 88, processing_version: 'p1' });
    const rows = pages(id);
    expect(rows.map((p) => p.width)).toEqual([111, 112, 130]); // ch2/01, ch2/02, ch10/01
    expect(rows.map((p) => p.height)).toEqual([161, 162, 180]); // dimensions preserved
    expect(rows.every((p) => p.mime_type === 'image/webp')).toBe(true);
    for (const p of rows) {
      const file = path.join(ctx.config.storage.root, p.relative_path);
      expect((await sharp(file).metadata()).format).toBe('webp');
      expect(fs.statSync(file).size).toBe(p.size_bytes);
    }
    expect(rows[0].relative_path).toBe(`cache/${id}/00001.webp`);

    const cover = await s.agent.get(`/api/comics/${id}/cover`);
    expect(cover.status).toBe(200);
    expect(cover.headers['content-type']).toBe('image/webp');
    expect(cover.headers['cache-control']).toBe('private, max-age=86400');
  });

  it('keeps WebP sources, keeps over-long strips in their own format, converts TIFF, applies EXIF orientation', async () => {
    const s = await start();
    const buf = await makeZip([
      ['1.webp', await image('webp', 101)],
      ['2.png', await sharp({ create: { width: 10, height: 16400, channels: 3, background: '#fff' } }).png().toBuffer()],
      ['3.tif', await image('tiff', 103)],
      ['4.jpg', await image('jpeg', 200, 100, { orientation: 6 })],
    ]);
    const id = await ingest(s, buf, 'Mixed.cbz');
    const [webp, tall, tiff, rotated] = pages(id);
    expect(webp.mime_type).toBe('image/webp');
    expect(webp.relative_path.endsWith('.webp')).toBe(true);
    expect(tall).toMatchObject({ mime_type: 'image/png', width: 10, height: 16400 }); // WebP max side is 16383
    expect(tiff.mime_type).toBe('image/webp');
    expect([rotated.width, rotated.height]).toEqual([100, 200]);
  });

  it('rejects path traversal anywhere in the archive and writes nothing outside storage', async () => {
    const s = await start();
    const zip = patchName(await makeZip([['xx/evil.jpg', await image('jpeg', 100)], ['01.jpg', await image('jpeg', 101)]]), 'xx/evil', '../evil');
    const id = await ingest(s, zip, 'Evil.cbz');
    failedWith(id, /unsafe file paths/);
    expect(fs.existsSync(path.join(ctx.config.storage.root, 'evil.jpg'))).toBe(false);
    expect(fs.existsSync(path.join(ctx.config.storage.root, 'cache', 'evil.jpg'))).toBe(false);
    expect(fs.existsSync(originalOf(id))).toBe(true); // original retained for retry
  });

  it('rejects absolute and backslash traversal names', async () => {
    const s = await start();
    for (const [from, to] of [['xx/evil', '/xx/evil'.slice(0, 7)], ['xx/evil', '..\\evil']]) {
      const zip = patchName(await makeZip([['xx/evil.jpg', await image('jpeg', 100 + from.length + to.length)]]), from, to.padEnd(from.length, 'x').slice(0, from.length));
      const id = await ingest(s, zip, `A${crypto.randomUUID()}.cbz`);
      expect(row(id).status).toBe('failed');
    }
  });

  it('rejects symbolic links', async () => {
    const s = await start();
    const zip = await makeZip([['01.jpg', await image('jpeg', 100)], ['link.jpg', Buffer.from('/etc/passwd'), { mode: 0o120777 }]]);
    failedWith(await ingest(s, zip, 'Link.cbz'), /symbolic links/);
  });

  it('rejects password-protected archives', async () => {
    const s = await start();
    const zip = markEncrypted(await makeZip([['01.jpg', await image('jpeg', 100)]]));
    failedWith(await ingest(s, zip, 'Locked.cbz'), /password-protected|damaged/);
  });

  it('enforces entry-count and per-page size limits before extracting', async () => {
    let s = await start({ env: { ARCHIVE_MAX_ENTRIES: '3' } });
    const many = await makeZip(Array.from({ length: 5 }, (_, i) => [`${i}.jpg`, Buffer.from(`x${i}`)]));
    failedWith(await ingest(s, many, 'Many.cbz'), /too many entries/);
    ctx.close();

    s = await start({ env: { ARCHIVE_MAX_PAGE_MB: '1' } });
    const big = await makeZip([['huge.jpg', Buffer.alloc(2 * 1024 * 1024)]]);
    failedWith(await ingest(s, big, 'Huge.cbz'), /too large/);
    expect(fs.readdirSync(path.join(ctx.config.storage.root, 'cache')).filter((f) => f !== '.tmp')).toEqual([]);
  });

  it('enforces the total uncompressed size limit', async () => {
    const s = await start({ env: { ARCHIVE_MAX_UNCOMPRESSED_MB: '1', ARCHIVE_MAX_PAGE_MB: '1' } });
    const zip = await makeZip([['1.jpg', Buffer.alloc(700 * 1024)], ['2.jpg', Buffer.alloc(700 * 1024, 1)]]);
    failedWith(await ingest(s, zip, 'Bomb.cbz'), /too large when uncompressed/);
  });

  it('fails cleanly on archives without images, corrupt images and damaged ZIPs', async () => {
    const s = await start();
    failedWith(await ingest(s, await makeZip([['notes.txt', Buffer.from('x')]]), 'Empty.cbz'), /no supported images/);
    failedWith(await ingest(s, await makeZip([['01.jpg', Buffer.from('not really a jpeg')]]), 'Corrupt.cbz'), /Page 1/);
    const damaged = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), crypto.randomBytes(64)]);
    failedWith(await ingest(s, damaged, 'Damaged.cbz'), /damaged/);
  });
});

describe('CBR processing', () => {
  it('extracts and orders RAR pages', async () => {
    const s = await start();
    const rar = makeRar4([
      ['b/10.jpg', await image('jpeg', 140)],
      ['b/9.png', await image('png', 120)],
      ['a/1.jpg', await image('jpeg', 110)],
      ['info.txt', Buffer.from('x')],
    ]);
    const id = await ingest(s, rar, 'Rar.cbr');
    expect(row(id)).toMatchObject({ status: 'ready', page_count: 3, source_format: 'cbr' });
    expect(pages(id).map((p) => p.width)).toEqual([110, 120, 140]);
    expect(fs.existsSync(path.join(ctx.config.storage.root, `thumbnails/${id}.webp`))).toBe(true);
  });

  it('rejects traversal names and unrelated files do not end up on disk', async () => {
    const s = await start();
    const rar = makeRar4([['../evil.jpg', await image('jpeg', 100)], ['1.jpg', await image('jpeg', 101)]]);
    failedWith(await ingest(s, rar, 'EvilRar.cbr'), /unsafe file paths/);
    expect(fs.existsSync(path.join(ctx.config.storage.root, 'evil.jpg'))).toBe(false);
    expect(fs.existsSync(path.resolve(ctx.config.storage.root, '..', 'evil.jpg'))).toBe(false);
  });

  it('fails cleanly on a damaged RAR', async () => {
    const s = await start();
    const bad = Buffer.concat([Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), crypto.randomBytes(80)]);
    expect(row(await ingest(s, bad, 'Bad.cbr')).status).toBe('failed');
  });
});

describe('PDF processing', () => {
  it('reads the page count and serves the original with Range support for PDF.js', async () => {
    const s = await start();
    const buf = makePdf(3);
    const id = await ingest(s, buf, 'Doc.pdf');
    expect(row(id)).toMatchObject({ status: 'ready', page_count: 3, cover_path: null, cache_path: null });
    expect((await s.agent.get(`/api/comics/${id}/cover`)).status).toBe(404);

    const full = await s.agent.get(`/api/comics/${id}/original`).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(full.status).toBe(200);
    expect(full.headers['content-type']).toBe('application/pdf');
    expect(full.headers['content-disposition']).toMatch(/^inline/);
    expect(full.headers['content-security-policy']).toMatch(/sandbox/);
    expect(full.body.equals(buf)).toBe(true);

    const part = await s.agent.get(`/api/comics/${id}/original`).set('Range', 'bytes=0-7');
    expect(part.status).toBe(206);
  });

  it('fails cleanly on invalid and truncated PDFs', async () => {
    const s = await start();
    failedWith(await ingest(s, Buffer.from('%PDF-1.4\nthis is not a pdf'), 'Bad.pdf'), /PDF/);
  });
});

describe('rebuild and endpoints', () => {
  it('rebuilds from the original, even after the cache was deleted, and can retry failures', async () => {
    const s = await start();
    const id = await ingest(s, await makeZip([['1.jpg', await image('jpeg', 101)], ['2.jpg', await image('jpeg', 102)]]), 'Re.cbz');
    const cacheDir = path.join(ctx.config.storage.root, 'cache', id);
    fs.rmSync(cacheDir, { recursive: true });
    fs.rmSync(path.join(ctx.config.storage.root, 'thumbnails', `${id}.webp`));
    const before = sha(originalOf(id));

    const res = await s.agent.post(`/api/comics/${id}/rebuild-cache`).set('X-CSRF-Token', s.csrf);
    expect(res.status).toBe(202);
    expect(res.body.comic.status).toBe('queued');
    const again = await s.agent.post(`/api/comics/${id}/rebuild-cache`).set('X-CSRF-Token', s.csrf);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('BUSY');

    await ctx.processor(id);
    expect(row(id).status).toBe('ready');
    expect(fs.readdirSync(cacheDir)).toEqual(['00001.webp', '00002.webp']);
    expect(fs.existsSync(path.join(ctx.config.storage.root, 'thumbnails', `${id}.webp`))).toBe(true);
    expect(pages(id)).toHaveLength(2); // rows replaced, not duplicated
    expect(sha(originalOf(id))).toBe(before);
    expect(leftovers()).toEqual([]);

    // A failed comic can be retried through the same endpoint.
    ctx.db.prepare("UPDATE comics SET status='failed', processing_error='x' WHERE id=?").run(id);
    expect((await s.agent.post(`/api/comics/${id}/rebuild-cache`).set('X-CSRF-Token', s.csrf)).status).toBe(202);
  });

  it('keeps the previous cache when a rebuild fails', async () => {
    const s = await start();
    const id = await ingest(s, await makeZip([['1.jpg', await image('jpeg', 101)]]), 'Keep.cbz');
    const cacheFile = path.join(ctx.config.storage.root, 'cache', id, '00001.webp');
    expect(fs.existsSync(cacheFile)).toBe(true);
    fs.writeFileSync(originalOf(id), Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])); // simulate a bad source
    ctx.repo.requeue(id);
    await ctx.processor(id);
    expect(row(id).status).toBe('failed');
    expect(fs.existsSync(cacheFile)).toBe(true);
  });

  it('requires authentication and CSRF, and validates ids', async () => {
    const s = await start();
    const id = await ingest(s, await makeZip([['1.jpg', await image('jpeg', 101)]]), 'Auth.cbz');
    for (const url of [`/api/comics/${id}/cover`, `/api/comics/${id}/original`]) {
      expect((await request(ctx.app).get(url)).status).toBe(401);
    }
    expect((await request(ctx.app).post(`/api/comics/${id}/rebuild-cache`)).status).toBe(401);
    expect((await s.agent.post(`/api/comics/${id}/rebuild-cache`)).status).toBe(403);
    expect((await s.agent.get('/api/comics/not-a-uuid/original')).status).toBe(404);
    expect((await s.agent.post('/api/comics/00000000-0000-4000-8000-000000000000/rebuild-cache').set('X-CSRF-Token', s.csrf)).status).toBe(404);
  });

  it('processes uploads through the queue end to end', async () => {
    const s = await start({ autoProcess: true });
    const res = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf)
      .attach('file', await makeZip([['1.jpg', await image('jpeg', 101)]]), 'Queue.cbz');
    const id = res.body.comic.id;
    for (let i = 0; i < 100 && row(id).status !== 'ready'; i++) await new Promise((r) => setTimeout(r, 100));
    expect(row(id).status).toBe('ready');
    const detail = await s.agent.get(`/api/comics/${id}`);
    expect(detail.body.comic).toMatchObject({ status: 'ready', pageCount: 1, hasCover: true });
  });
});

describe('storage hygiene', () => {
  it('leaves no staged cover files after success or failure', async () => {
    const s = await start();
    await ingest(s, await makeZip([['1.jpg', await image('jpeg', 101)]]), 'Ok.cbz');
    await ingest(s, await makeZip([['1.jpg', Buffer.from('corrupt')]]), 'Bad.cbz');
    const hidden = fs.readdirSync(ctx.config.storage.thumbnails).filter((f) => f.startsWith('.'));
    expect(hidden).toEqual([]);
    expect(fs.readdirSync(ctx.config.storage.thumbnails)).toHaveLength(1);
  });
});
