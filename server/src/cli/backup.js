import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import { resolveInside } from '../utils/paths.js';

export const DB_FILE = 'kaldrix.sqlite';

export async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

/** Copy via a temp file in the destination folder, then rename, so a crash never leaves a half file. */
export async function copyAtomic(from, to) {
  const tmp = `${to}.partial`;
  await fsp.copyFile(from, tmp);
  await fsp.rename(tmp, to);
}

/** Compact UTC timestamp usable in file names: 20260101T120000Z */
const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

/**
 * Back up the two things that cannot be regenerated:
 *  - the SQLite database, using SQLite's online backup API (safe while the app is running), and
 *  - the original uploads (unless dbOnly: use that when the originals volume is backed up another way). Originals are immutable and named by id, so they are copied
 *    incrementally: a file already in the backup with the same size is skipped.
 * Page caches and covers are regenerable and are NOT backed up.
 *
 * Layout of <out>:  db/kaldrix-<stamp>.sqlite  originals/<id>.<ext>  LATEST.json
 */
export async function runBackup({ dataDir, storageDir, outDir, keep = 14, dbOnly = false, log = () => {} }) {
  const dbPath = path.join(dataDir, DB_FILE);
  if (!fs.existsSync(dbPath)) throw new Error(`No database found at ${dbPath}`);
  await fsp.mkdir(path.join(outDir, 'db'), { recursive: true });
  await fsp.mkdir(path.join(outDir, 'originals'), { recursive: true });

  const name = `kaldrix-${stamp()}.sqlite`;
  const target = path.join(outDir, 'db', name);
  const src = new Database(dbPath, { fileMustExist: true });
  try {
    await src.backup(`${target}.partial`);
  } finally {
    src.close();
  }
  // The snapshot must open and pass SQLite's own consistency check before it counts as a backup.
  // The copy inherits WAL mode; switch it to a plain single-file database so opening it (here, or later
  // by restore) never leaves -wal/-shm files behind in the backup folder.
  const snap = new Database(`${target}.partial`);
  snap.pragma('journal_mode = DELETE');
  let comics;
  try {
    const check = snap.pragma('integrity_check', { simple: true });
    if (check !== 'ok') throw new Error(`Snapshot failed integrity_check: ${check}`);
    comics = snap.prepare('SELECT id, original_path, sha256 FROM comics').all();
  } finally {
    snap.close();
  }
  await fsp.rename(`${target}.partial`, target);
  log(`database snapshot: ${name} (${comics.length} comics)`);

  let copied = 0; let skipped = 0; let bytes = 0;
  const problems = [];
  for (const c of dbOnly ? [] : comics) {
    const fileName = path.basename(c.original_path);
    const dest = path.join(outDir, 'originals', fileName);
    let from;
    try {
      from = resolveInside(path.join(storageDir), c.original_path);
    } catch {
      problems.push(`${c.id}: unsafe path in database`);
      continue;
    }
    if (!fs.existsSync(from)) { problems.push(`${c.id}: original file is missing from storage`); continue; }
    const size = (await fsp.stat(from)).size;
    if (fs.existsSync(dest) && (await fsp.stat(dest)).size === size) { skipped++; continue; }
    await copyAtomic(from, dest);
    if ((await sha256File(dest)) !== c.sha256) {
      await fsp.rm(dest, { force: true });
      problems.push(`${c.id}: checksum of the copy does not match the database`);
      continue;
    }
    copied++; bytes += size;
  }
  log(dbOnly ? 'originals: skipped (--db-only)' : `originals: ${copied} copied, ${skipped} already present`);

  // Retention: keep the newest `keep` snapshots (names sort by time).
  const snaps = (await fsp.readdir(path.join(outDir, 'db'))).filter((f) => /^kaldrix-.*\.sqlite$/.test(f)).sort();
  for (const old of snaps.slice(0, Math.max(0, snaps.length - keep))) await fsp.rm(path.join(outDir, 'db', old));

  const summary = { createdAt: new Date().toISOString(), database: name, comics: comics.length, originalsCopied: copied, originalsSkipped: skipped, bytesCopied: bytes, problems };
  await fsp.writeFile(path.join(outDir, 'LATEST.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

// ---- command line ----
export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const key = a.slice(2);
    if (['force', 'db-only'].includes(key)) args[key] = true;
    else { args[key] = argv[++i]; if (args[key] === undefined) throw new Error(`--${key} needs a value`); }
  }
  return args;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('cli/backup.js')) {
  try {
    const a = parseArgs(process.argv.slice(2));
    if (!a.out) throw new Error('Usage: node server/src/cli/backup.js --out <backup folder> [--keep 14] [--db-only]');
    const summary = await runBackup({
      dataDir: path.resolve(a.data ?? process.env.DATA_DIR ?? 'data'),
      storageDir: path.resolve(a.storage ?? process.env.STORAGE_DIR ?? 'storage'),
      outDir: path.resolve(a.out),
      keep: a.keep ? Number(a.keep) : 14,
      dbOnly: Boolean(a['db-only']),
      log: (m) => console.log(m),
    });
    for (const p of summary.problems) console.error(`PROBLEM: ${p}`);
    console.log(summary.problems.length ? `Backup finished WITH ${summary.problems.length} problem(s).` : 'Backup complete.');
    process.exit(summary.problems.length ? 2 : 0);
  } catch (err) {
    console.error(`Backup failed: ${err.message}`);
    process.exit(1);
  }
}
