import { describe, it, expect, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import { makeApp, signedIn, PASSWORD } from './helpers.js';
import { image, makePdf, makeZip } from './fixtures.js';

let ctx;
afterEach(() => ctx?.close());

async function readyComic(s, { pdf = false } = {}) {
  const buf = pdf
    ? makePdf(4)
    : await makeZip([['1.jpg', await image('jpeg', 101)], ['2.jpg', await image('jpeg', 102)], ['3.jpg', await image('jpeg', 103)]]);
  const res = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf).attach('file', buf, pdf ? 'a.pdf' : 'a.cbz');
  await ctx.processor(res.body.comic.id);
  return res.body.comic.id;
}
async function start() {
  ctx = await makeApp();
  return signedIn(ctx);
}
const put = (s, id, body) => s.agent.put(`/api/comics/${id}/progress`).set('X-CSRF-Token', s.csrf).send(body);

describe('GET /api/comics/:id/pages/:n', () => {
  it('serves the cached page bytes with its stored mime type and private caching', async () => {
    const s = await start();
    const id = await readyComic(s);
    const row = ctx.repo.getPage(id, 2);
    const res = await s.agent.get(`/api/comics/${id}/pages/2`).buffer(true).parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe(row.mime_type);
    expect(res.headers['cache-control']).toBe('private, max-age=86400');
    expect(res.headers.etag).toBeTruthy();
    expect(res.body.equals(fs.readFileSync(path.join(ctx.config.storage.root, row.relative_path)))).toBe(true);
    const again = await s.agent.get(`/api/comics/${id}/pages/2`).set('If-None-Match', res.headers.etag);
    expect(again.status).toBe(304);
  });

  it('rejects bad page numbers, unknown comics, unready comics and PDFs', async () => {
    const s = await start();
    const id = await readyComic(s);
    for (const n of ['0', '4', '-1', 'abc', '1.5', '01', '99999999999', '%2e%2e']) {
      const res = await s.agent.get(`/api/comics/${id}/pages/${n}`);
      expect(res.status, n).toBe(404);
    }
    expect((await s.agent.get('/api/comics/00000000-0000-4000-8000-000000000000/pages/1')).status).toBe(404);

    ctx.db.prepare("UPDATE comics SET status='queued' WHERE id=?").run(id);
    expect((await s.agent.get(`/api/comics/${id}/pages/1`)).status).toBe(409);

    const pdfId = await readyComic(s, { pdf: true });
    expect((await s.agent.get(`/api/comics/${pdfId}/pages/1`)).status).toBe(404);
  });

  it('requires authentication', async () => {
    const s = await start();
    const id = await readyComic(s);
    expect((await request(ctx.app).get(`/api/comics/${id}/pages/1`)).status).toBe(401);
  });

  it('never serves a path outside the storage root, even if the database were tampered with', async () => {
    const s = await start();
    const id = await readyComic(s);
    ctx.db.prepare("UPDATE comic_pages SET relative_path='../../../etc/passwd' WHERE comic_id=? AND page_number=1").run(id);
    const res = await s.agent.get(`/api/comics/${id}/pages/1`);
    expect(res.status).toBe(500);
    expect(res.text).not.toMatch(/passwd|root:/);
  });
});

describe('reading progress', () => {
  it('defaults to page 1, saves, and is visible in the library (even from another session)', async () => {
    const s = await start();
    const id = await readyComic(s);
    expect((await s.agent.get(`/api/comics/${id}/progress`)).body).toEqual({ currentPage: 1, updatedAt: null });

    const saved = await put(s, id, { currentPage: 3 });
    expect(saved.status).toBe(200);
    expect(saved.body.currentPage).toBe(3);

    // A second device: fresh agent, signs in with the owner's password.
    const other = request.agent(ctx.app);
    const login = await other.post('/api/auth/login').send({ username: 'owner', password: PASSWORD });
    expect(login.status).toBe(200);
    expect((await other.get(`/api/comics/${id}/progress`)).body.currentPage).toBe(3);
    const list = await other.get('/api/comics');
    expect(list.body.items[0].progress.currentPage).toBe(3);
    expect((await other.get(`/api/comics/${id}`)).body.comic.progress.currentPage).toBe(3);

    await put(s, id, { currentPage: 2 }); // going back is saved too
    expect((await other.get(`/api/comics/${id}/progress`)).body.currentPage).toBe(2);
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM reading_progress').get().n).toBe(1);
  });

  it('validates the page against the comic and the body shape', async () => {
    const s = await start();
    const id = await readyComic(s);
    for (const body of [{ currentPage: 0 }, { currentPage: 4 }, { currentPage: -2 }, { currentPage: 1.5 }, { currentPage: '2' }, {}, { currentPage: null }]) {
      const res = await put(s, id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect((await s.agent.get(`/api/comics/${id}/progress`)).body.updatedAt).toBeNull();
  });

  it('works for PDFs and refuses comics that are not processed', async () => {
    const s = await start();
    const pdfId = await readyComic(s, { pdf: true });
    expect((await put(s, pdfId, { currentPage: 4 })).status).toBe(200);
    expect((await put(s, pdfId, { currentPage: 5 })).status).toBe(400);

    const up = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf).attach('file', await makeZip([['1.jpg', await image('jpeg', 150)]]), 'b.cbz');
    expect((await put(s, up.body.comic.id, { currentPage: 1 })).status).toBe(409); // still queued
  });

  it('requires authentication and a CSRF token; progress is removed with its comic', async () => {
    const s = await start();
    const id = await readyComic(s);
    expect((await request(ctx.app).get(`/api/comics/${id}/progress`)).status).toBe(401);
    expect((await request(ctx.app).put(`/api/comics/${id}/progress`).send({ currentPage: 1 })).status).toBe(401);
    expect((await s.agent.put(`/api/comics/${id}/progress`).send({ currentPage: 1 })).status).toBe(403);
    await put(s, id, { currentPage: 2 });
    ctx.db.prepare('DELETE FROM comics WHERE id = ?').run(id);
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM reading_progress').get().n).toBe(0); // FK cascade
  });
});
