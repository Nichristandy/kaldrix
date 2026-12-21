import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DB_FILE, copyAtomic, parseArgs, sha256File } from './backup.js';
import { runMigrations } from '../database/index.js';
import { resolveInside } from '../utils/paths.js';

/**
 * Restore a backup made by backup.js into EMPTY (or --force) data/storage folders.
 * The app must be stopped. Existing database files are moved aside, never deleted.
 *
 * After restoring: originals are checked against the SHA-256 stored in the database, sessions are
 * cleared (everyone signs in again), and every comic whose page cache or cover is missing is queued so
 * the app rebuilds it from the original on start-up.
 */
export async function runRestore({ from, dataDir, storageDir, snapshot, force = false, log = () => {} }) {
  const snapDir = path.join(from, 'db');
  const snaps = fs.existsSync(snapDir) ? fs.readdirSync(snapDir).filter((f) => /^kaldrix-.*\.sqlite$/.test(f)).sort() : [];
  if (!snaps.length) throw new Error(`No database snapshot found in ${snapDir}`);
  const chosen = snapshot ?? snaps.at(-1);
  if (!snaps.includes(chosen)) throw new Error(`Snapshot ${chosen} not found. Available: ${snaps.join(', ')}`);
  const source = path.join(snapDir, chosen);

  const probe = new Database(source, { readonly: true });
  try {
    const check = probe.pragma('integrity_check', { simple: true });
    if (check !== 'ok') throw new Error(`Snapshot ${chosen} failed integrity_check: ${check}`);
  } finally {
    probe.close();
  }

  const target = path.join(dataDir, DB_FILE);
  await fsp.mkdir(dataDir, { recursive: true });
  if (fs.existsSync(target)) {
    if (!force) throw new Error(`${target} already exists. Stop the app and re-run with --force to move it aside and restore over it.`);
    const aside = `${target}.pre-restore-${Date.now()}`;
    await fsp.rename(target, aside);
    log(`existing database moved to ${aside}`);
  }
  for (const ext of ['-wal', '-shm']) await fsp.rm(`${target}${ext}`, { force: true });
  await copyAtomic(source, target);

  const db = new Database(target);
  const report = { snapshot: chosen, comics: 0, originalsRestored: 0, originalsPresent: 0, requeued: 0, problems: [] };
  try {
    runMigrations(db); // a backup from an older version is brought up to date
    const comics = db.prepare('SELECT id, original_path, sha256, status, cover_path FROM comics').all();
    report.comics = comics.length;
    for (const c of comics) {
      let dest;
      try { dest = resolveInside(storageDir, c.original_path); } catch { report.problems.push(`${c.id}: unsafe path in database`); continue; }
      if (!fs.existsSync(dest)) {
        const backedUp = path.join(from, 'originals', path.basename(c.original_path));
        if (!fs.existsSync(backedUp)) { report.problems.push(`${c.id}: original is not in the backup`); continue; }
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await copyAtomic(backedUp, dest);
        report.originalsRestored++;
      } else report.originalsPresent++;
      if ((await sha256File(dest)) !== c.sha256) { report.problems.push(`${c.id}: original does not match its recorded checksum`); continue; }

      const needsRebuild = c.status === 'ready' && (!fs.existsSync(path.join(storageDir, 'cache', c.id))
        || (c.cover_path && !fs.existsSync(path.join(storageDir, c.cover_path))));
      if (needsRebuild || c.status === 'processing' || c.status === 'uploading') {
        db.prepare("UPDATE comics SET status = 'queued', processing_error = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), c.id);
        report.requeued++;
      }
    }
    db.prepare('DELETE FROM sessions').run();
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
  log(`restored ${report.comics} comics from ${chosen}`);
  return report;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('cli/restore.js')) {
  try {
    const a = parseArgs(process.argv.slice(2));
    if (!a.from) throw new Error('Usage: node server/src/cli/restore.js --from <backup folder> [--snapshot <file>] [--force]');
    const r = await runRestore({
      from: path.resolve(a.from),
      dataDir: path.resolve(a.data ?? process.env.DATA_DIR ?? 'data'),
      storageDir: path.resolve(a.storage ?? process.env.STORAGE_DIR ?? 'storage'),
      snapshot: a.snapshot,
      force: Boolean(a.force),
      log: (m) => console.log(m),
    });
    console.log(`originals: ${r.originalsRestored} restored, ${r.originalsPresent} already in place; ${r.requeued} comic(s) queued for rebuild`);
    for (const p of r.problems) console.error(`PROBLEM: ${p}`);
    console.log(r.problems.length ? `Restore finished WITH ${r.problems.length} problem(s).` : 'Restore complete. Start the app.');
    process.exit(r.problems.length ? 2 : 0);
  } catch (err) {
    console.error(`Restore failed: ${err.message}`);
    process.exit(1);
  }
}
