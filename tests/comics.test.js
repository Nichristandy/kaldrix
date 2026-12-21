import { describe, it, expect, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { makeApp, signedIn } from './helpers.js';

let ctx;
afterEach(() => ctx?.close());

const zip = (extra = 'a') => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`zip-${extra}`)]);
const rar4 = (extra = 'a') => Buffer.concat([Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), Buffer.from(`rar4-${extra}`)]);
const rar5 = (extra = 'a') => Buffer.concat([Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]), Buffer.from(`rar5-${extra}`)]);
const pdf = (extra = 'a') => Buffer.from(`%PDF-1.7\n${extra}\n%%EOF`);
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function start(opts) {
  ctx = await makeApp(opts);
  return signedIn(ctx);
}
const upload = ({ agent, csrf }, buf, filename) =>
  agent.post('/api/comics').set('X-CSRF-Token', csrf).attach('file', buf, filename);
const tmpFiles = () => fs.readdirSync(ctx.config.storage.uploadTmp);

describe('upload', () => {
  it('accepts valid CBZ, CBR (RAR4 and RAR5) and PDF and keeps originals byte-identical', async () => {
    const s = await start();
    const cases = [
      [zip(), 'Issue 1.cbz', 'cbz'],
      [rar4(), 'Issue 2.cbr', 'cbr'],
      [rar5(), 'Issue 3.cbr', 'cbr'],
      [pdf(), 'Issue 4.pdf', 'pdf'],
    ];
    for (const [buf, name, format] of cases) {
      const res = await upload(s, buf, name);
      expect(res.status, name).toBe(201);
      const { comic } = res.body;
      expect(comic).toMatchObject({ format, status: 'queued', sizeBytes: buf.length });
      expect(comic.title).toBe(name.replace(/\.\w+$/, ''));
      const stored = path.join(ctx.config.storage.root, `originals/${comic.id}.${format}`);
      expect(sha(fs.readFileSync(stored))).toBe(sha(buf));
    }
    expect(tmpFiles()).toEqual([]);
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM comics').get().n).toBe(4);
  });

  it('detects the real format from content when the extension disagrees', async () => {
    const s = await start();
    const res = await upload(s, rar4(), 'actually-rar.cbz');
    expect(res.status).toBe(201);
    expect(res.body.comic.format).toBe('cbr');
  });

  it('rejects unsupported extensions, bad content, and empty files', async () => {
    const s = await start();
    const txt = await upload(s, Buffer.from('hello'), 'notes.txt');
    expect(txt.status).toBe(415);
    expect(txt.body.error.code).toBe('UNSUPPORTED_TYPE');
    const fake = await upload(s, Buffer.from('this is not a zip'), 'fake.cbz');
    expect(fake.status).toBe(415);
    expect(fake.body.error.code).toBe('INVALID_FILE');
    const empty = await upload(s, Buffer.alloc(0), 'empty.cbz');
    expect(empty.status).toBe(415);
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM comics').get().n).toBe(0);
    expect(tmpFiles()).toEqual([]);
    expect(fs.readdirSync(path.join(ctx.config.storage.root, 'originals')).filter((f) => f !== '.tmp')).toEqual([]);
  });

  it('rejects files over the size limit and cleans up the partial upload', async () => {
    const s = await start({ env: { MAX_UPLOAD_SIZE_MB: '1' } });
    const big = Buffer.concat([zip(), Buffer.alloc(1024 * 1024 + 10)]);
    const res = await upload(s, big, 'big.cbz').catch((e) => e); // server may close the socket early
    if (res.status) {
      expect(res.status).toBe(413);
      expect(res.body.error.code).toBe('FILE_TOO_LARGE');
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(tmpFiles()).toEqual([]);
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM comics').get().n).toBe(0);
  });

  it('rejects exact duplicates by SHA-256 and points at the existing comic', async () => {
    const s = await start();
    const first = await upload(s, zip('same'), 'one.cbz');
    const second = await upload(s, zip('same'), 'renamed.cbz');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('DUPLICATE_COMIC');
    expect(second.body.error.details.existingId).toBe(first.body.comic.id);
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM comics').get().n).toBe(1);
    expect(tmpFiles()).toEqual([]);
  });

  it('never uses the uploaded filename as a path', async () => {
    const s = await start();
    const res = await upload(s, zip(), '../../../evil.cbz');
    expect(res.status).toBe(201);
    const { id } = res.body.comic;
    const row = ctx.db.prepare('SELECT original_path FROM comics WHERE id = ?').get(id);
    expect(row.original_path).toBe(`originals/${id}.cbz`);
    expect(fs.existsSync(path.join(ctx.config.storage.root, '..', 'evil.cbz'))).toBe(false);
    expect(fs.existsSync(path.resolve(ctx.config.storage.root, '../../evil.cbz'))).toBe(false);
  });

  it('requires authentication and a CSRF token', async () => {
    const s = await start();
    const anon = await request(ctx.app).post('/api/comics').attach('file', zip(), 'a.cbz');
    expect(anon.status).toBe(401);
    const noToken = await s.agent.post('/api/comics').attach('file', zip(), 'a.cbz');
    expect(noToken.status).toBe(403);
    expect(noToken.body.error.code).toBe('CSRF_TOKEN');
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM comics').get().n).toBe(0);
  });

  it('rejects non-multipart bodies and missing file fields', async () => {
    const s = await start();
    const json = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf).send({ a: 1 });
    expect(json.status).toBe(415);
    const noFile = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf).field('x', 'y');
    expect(noFile.status).toBe(400);
    const wrongField = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf).attach('upload', zip(), 'a.cbz');
    expect(wrongField.status).toBe(400);
    expect(tmpFiles()).toEqual([]);
  });

  it('streams a large upload without buffering it in memory', async () => {
    const s = await start({ env: { MAX_UPLOAD_SIZE_MB: '200' } });
    const size = 120 * 1024 * 1024;
    const file = path.join(ctx.config.storage.root, 'big-source.cbz');
    const fd = fs.openSync(file, 'w');
    fs.writeSync(fd, zip());
    const chunk = crypto.randomBytes(1024 * 1024);
    for (let i = 0; i < size / chunk.length; i++) fs.writeSync(fd, chunk);
    fs.closeSync(fd);

    const before = process.memoryUsage().rss;
    const res = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf).attach('file', file);
    expect(res.status).toBe(201);
    expect(res.body.comic.sizeBytes).toBe(fs.statSync(file).size);
    expect(process.memoryUsage().rss - before).toBeLessThan(size / 2);
  }, 60_000);
});

describe('library listing', () => {
  async function seed() {
    const s = await start();
    const a = await upload(s, zip('a'), 'Batman Year One.cbz');
    const b = await upload(s, pdf('b'), 'Akira Vol 1.pdf');
    const c = await upload(s, rar4('c'), '100% Real_Deal.cbr');
    ctx.db.prepare("UPDATE comics SET status='ready', page_count=10 WHERE id=?").run(b.body.comic.id);
    ctx.db.prepare("UPDATE comics SET created_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(a.body.comic.id);
    ctx.db.prepare('INSERT INTO reading_progress (comic_id, current_page, updated_at) VALUES (?, 4, ?)').run(a.body.comic.id, '2030-01-01T00:00:00.000Z');
    return { s, ids: { a: a.body.comic.id, b: b.body.comic.id, c: c.body.comic.id } };
  }
  const get = (s, q) => s.agent.get('/api/comics').query(q);

  it('searches by title, escaping wildcard characters', async () => {
    const { s } = await seed();
    expect((await get(s, { q: 'akira' })).body.items.map((i) => i.title)).toEqual(['Akira Vol 1']);
    expect((await get(s, { q: '100%' })).body.total).toBe(1);
    expect((await get(s, { q: '%' })).body.total).toBe(1); // literal %, not "match everything"
    expect((await get(s, { q: '_' })).body.total).toBe(1); // literal _
  });

  it('filters by status and format', async () => {
    const { s } = await seed();
    expect((await get(s, { status: 'ready' })).body.items).toHaveLength(1);
    expect((await get(s, { status: 'queued' })).body.items).toHaveLength(2);
    expect((await get(s, { format: 'cbr' })).body.items.map((i) => i.format)).toEqual(['cbr']);
  });

  it('sorts by title, date added and last read', async () => {
    const { s } = await seed();
    const titles = async (q) => (await get(s, q)).body.items.map((i) => i.title);
    expect(await titles({ sort: 'title' })).toEqual(['100% Real_Deal', 'Akira Vol 1', 'Batman Year One']);
    expect(await titles({ sort: 'title', order: 'desc' })).toEqual(['Batman Year One', 'Akira Vol 1', '100% Real_Deal']);
    expect((await titles({ sort: 'createdAt' }))[2]).toBe('Batman Year One'); // oldest last
    expect((await titles({ sort: 'lastRead' }))[0]).toBe('Batman Year One'); // only one with progress
  });

  it('paginates and exposes progress and upload limits', async () => {
    const { s } = await seed();
    const page2 = (await get(s, { limit: 2, page: 2, sort: 'title' })).body;
    expect(page2).toMatchObject({ total: 3, page: 2, limit: 2 });
    expect(page2.items).toHaveLength(1);
    const all = (await get(s, {})).body;
    expect(all.limits.extensions).toEqual(['.cbz', '.cbr', '.pdf']);
    expect(all.items.find((i) => i.title === 'Batman Year One').progress.currentPage).toBe(4);
  });

  it('validates query parameters', async () => {
    const { s } = await seed();
    for (const q of [{ sort: 'sha256; DROP TABLE comics' }, { limit: 0 }, { limit: 1000 }, { page: 'x' }, { status: 'nope' }]) {
      const res = await get(s, q);
      expect(res.status, JSON.stringify(q)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('returns comic detail, 404 for unknown or malformed ids, and requires auth', async () => {
    const { s, ids } = await seed();
    expect((await s.agent.get(`/api/comics/${ids.a}`)).body.comic.id).toBe(ids.a);
    expect((await s.agent.get('/api/comics/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await s.agent.get('/api/comics/..%2F..%2Fetc')).status).toBe(404);
    expect((await request(ctx.app).get(`/api/comics/${ids.a}`)).status).toBe(401);
    expect((await request(ctx.app).get('/api/comics')).status).toBe(401);
  });
});
