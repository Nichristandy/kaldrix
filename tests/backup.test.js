import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { makeApp, signedIn, PASSWORD } from './helpers.js';
import { image, makeZip } from './fixtures.js';
import request from 'supertest';
import { runBackup, parseArgs, sha256File } from '../server/src/cli/backup.js';
import { runRestore } from '../server/src/cli/restore.js';

const tmp = [];
const mkdir = (name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `kbk-${name}-`)); tmp.push(d); return d; };
let ctx;
let ctx2;
afterEach(() => {
  ctx?.close(); ctx2?.close(); ctx = ctx2 = undefined;
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A running app on a real database file, with two processed comics and saved progress. */
async function liveInstance() {
  const dataDir = mkdir('data');
  ctx = await makeApp({ file: path.join(dataDir, 'kaldrix.sqlite'), env: { DATA_DIR: dataDir } });
  const s = await signedIn(ctx);
  const ids = [];
  for (const n of [1, 2]) {
    const buf = await makeZip([['1.jpg', await image('jpeg', 100 + n)], ['2.jpg', await image('jpeg', 120 + n)]]);
    const up = await s.agent.post('/api/comics').set('X-CSRF-Token', s.csrf).attach('file', buf, `book${n}.cbz`);
    await ctx.processor(up.body.comic.id);
    ids.push(up.body.comic.id);
  }
  await s.agent.put(`/api/comics/${ids[0]}/progress`).set('X-CSRF-Token', s.csrf).send({ currentPage: 2 });
  return { dataDir, storageDir: ctx.config.storage.root, ids, s };
}

describe('backup', () => {
  it('snapshots the database and copies originals, then only what is new', async () => {
    const { dataDir, storageDir, ids } = await liveInstance();
    const out = mkdir('out');
    const first = await runBackup({ dataDir, storageDir, outDir: out });
    expect(first).toMatchObject({ comics: 2, originalsCopied: 2, originalsSkipped: 0, problems: [] });
    expect(fs.readdirSync(path.join(out, 'originals')).length).toBe(2);
    expect(fs.readdirSync(path.join(out, 'db')).filter((f) => f.endsWith('.sqlite')).length).toBe(1);
    expect(fs.readdirSync(path.join(out, 'db')).some((f) => f.endsWith('.partial'))).toBe(false);
    expect(fs.existsSync(path.join(out, 'cache'))).toBe(false); // regenerable data is not backed up

    // The snapshot is a complete, consistent database even though the app still has it open.
    const snap = new Database(path.join(out, 'db', first.database), { readonly: true });
    expect(snap.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(snap.prepare('SELECT COUNT(*) n FROM comics').get().n).toBe(2);
    expect(snap.prepare('SELECT current_page FROM reading_progress WHERE comic_id = ?').get(ids[0]).current_page).toBe(2);
    snap.close();

    await new Promise((r) => setTimeout(r, 1100)); // snapshot names carry a one-second timestamp
    const second = await runBackup({ dataDir, storageDir, outDir: out });
    expect(second).toMatchObject({ originalsCopied: 0, originalsSkipped: 2 });
    expect(fs.readdirSync(path.join(out, 'db')).length).toBe(2);
    await new Promise((r) => setTimeout(r, 1100));
    await runBackup({ dataDir, storageDir, outDir: out, keep: 1 }); // retention keeps the newest only
    expect(fs.readdirSync(path.join(out, 'db')).length).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(out, 'LATEST.json'), 'utf8')).comics).toBe(2);
  });

  it('can back up the database alone when originals are protected another way', async () => {
    const { dataDir, storageDir } = await liveInstance();
    const out = mkdir('out');
    const summary = await runBackup({ dataDir, storageDir, outDir: out, dbOnly: true });
    expect(summary).toMatchObject({ comics: 2, originalsCopied: 0, problems: [] });
    expect(fs.readdirSync(path.join(out, 'originals'))).toEqual([]);
    expect(parseArgs(['--db-only'])).toEqual({ 'db-only': true });
    // Restoring over originals that are already in place (for example a restored volume) works and verifies them.
    const report = await runRestore({ from: out, dataDir: mkdir('d'), storageDir });
    expect(report).toMatchObject({ originalsRestored: 0, originalsPresent: 2, problems: [] });
  });

  it('reports an original that is missing from storage instead of pretending it worked', async () => {
    const { dataDir, storageDir, ids } = await liveInstance();
    const row = ctx.db.prepare('SELECT original_path FROM comics WHERE id = ?').get(ids[0]);
    fs.rmSync(path.join(storageDir, row.original_path));
    const summary = await runBackup({ dataDir, storageDir, outDir: mkdir('out') });
    expect(summary.problems.join()).toMatch(/missing from storage/);
    expect(summary.originalsCopied).toBe(1);
  });

  it('fails clearly when there is no database', async () => {
    await expect(runBackup({ dataDir: mkdir('empty'), storageDir: mkdir('s'), outDir: mkdir('o') })).rejects.toThrow(/No database/);
  });

  it('parses its command line strictly', () => {
    expect(parseArgs(['--out', '/b', '--keep', '3'])).toEqual({ out: '/b', keep: '3' });
    expect(parseArgs(['--force'])).toEqual({ force: true });
    expect(() => parseArgs(['--out'])).toThrow(/needs a value/);
    expect(() => parseArgs(['stray'])).toThrow(/Unexpected/);
  });
});

describe('restore', () => {
  let backup; let live;
  beforeEach(async () => {
    live = await liveInstance();
    backup = mkdir('backup');
    await runBackup({ dataDir: live.dataDir, storageDir: live.storageDir, outDir: backup });
  });

  it('rebuilds a working instance from the backup alone', async () => {
    const dataDir = mkdir('newdata'); const storageDir = mkdir('newstorage');
    const report = await runRestore({ from: backup, dataDir, storageDir });
    expect(report).toMatchObject({ comics: 2, originalsRestored: 2, requeued: 2, problems: [] });

    // Originals are byte-identical to what the database recorded.
    const rows = ctx.db.prepare('SELECT id, original_path, sha256 FROM comics').all();
    for (const r of rows) expect(await sha256File(path.join(storageDir, r.original_path))).toBe(r.sha256);

    // Boot the restored data with the real app: same owner password, progress kept, sessions cleared.
    ctx2 = await makeApp({ file: path.join(dataDir, 'kaldrix.sqlite'), env: { DATA_DIR: dataDir, STORAGE_DIR: storageDir } });
    expect(ctx2.db.prepare('SELECT COUNT(*) n FROM sessions').get().n).toBe(0);
    const agent = request.agent(ctx2.app);
    const login = await agent.post('/api/auth/login').send({ username: 'owner', password: PASSWORD });
    expect(login.status).toBe(200);
    const list = await agent.get('/api/comics');
    expect(list.body.items.map((c) => c.status)).toEqual(['queued', 'queued']); // caches are rebuilt, not backed up
    expect((await agent.get(`/api/comics/${live.ids[0]}/progress`)).body.currentPage).toBe(2);

    // What start-up does with queued comics: rebuild from the restored originals.
    for (const id of ctx2.repo.queuedIds()) await ctx2.processor(id);
    const after = await agent.get('/api/comics');
    expect(after.body.items.every((c) => c.status === 'ready' && c.pageCount === 2 && c.hasCover)).toBe(true);
    expect((await agent.get(`/api/comics/${live.ids[0]}/pages/1`)).status).toBe(200);
  });

  it('will not overwrite an existing database without --force, and then moves it aside', async () => {
    const dataDir = mkdir('newdata'); const storageDir = mkdir('newstorage');
    await runRestore({ from: backup, dataDir, storageDir });
    await expect(runRestore({ from: backup, dataDir, storageDir })).rejects.toThrow(/--force/);
    await runRestore({ from: backup, dataDir, storageDir, force: true });
    const files = fs.readdirSync(dataDir);
    expect(files.some((f) => f.startsWith('kaldrix.sqlite.pre-restore-'))).toBe(true); // nothing was deleted
    expect(files).toContain('kaldrix.sqlite');
  });

  it('detects a corrupted or missing original in the backup', async () => {
    const files = fs.readdirSync(path.join(backup, 'originals'));
    const [a, b] = files.map((f) => path.join(backup, 'originals', f));
    const buf = fs.readFileSync(a); buf[buf.length - 3] ^= 0xff; fs.writeFileSync(a, buf);
    fs.rmSync(b);
    const report = await runRestore({ from: backup, dataDir: mkdir('d'), storageDir: mkdir('s') });
    expect(report.problems.length).toBe(2);
    expect(report.problems.join()).toMatch(/checksum/);
    expect(report.problems.join()).toMatch(/not in the backup/);
  });

  it('refuses a damaged snapshot and unknown snapshot names', async () => {
    const dbDir = path.join(backup, 'db');
    const [snap] = fs.readdirSync(dbDir);
    fs.writeFileSync(path.join(dbDir, snap), 'this is not a database');
    await expect(runRestore({ from: backup, dataDir: mkdir('d'), storageDir: mkdir('s') })).rejects.toThrow();
    await expect(runRestore({ from: backup, dataDir: mkdir('d'), storageDir: mkdir('s'), snapshot: 'nope.sqlite' })).rejects.toThrow(/not found/);
    await expect(runRestore({ from: mkdir('empty'), dataDir: mkdir('d'), storageDir: mkdir('s') })).rejects.toThrow(/No database snapshot/);
  });
});

describe('backup folder hygiene', () => {
  it('contains only finished files: no .partial, -wal or -shm leftovers', async () => {
    const { dataDir, storageDir } = await liveInstance();
    const out = mkdir('out');
    await runBackup({ dataDir, storageDir, outDir: out });
    await runRestore({ from: out, dataDir: mkdir('d'), storageDir: mkdir('s') });
    const all = [...fs.readdirSync(path.join(out, 'db')), ...fs.readdirSync(path.join(out, 'originals'))];
    expect(all.filter((f) => /\.partial$|-wal$|-shm$/.test(f))).toEqual([]);
    expect(fs.readdirSync(path.join(out, 'db')).length).toBe(1);
  });
});
