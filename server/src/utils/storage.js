import fs from 'node:fs/promises';

/** Ensure all persistent directories exist and drop stale partial uploads. */
export async function ensureDirectories(config) {
  const dirs = [config.dataDir, config.storage.originals, config.storage.uploadTmp, config.storage.cache, config.storage.cacheTmp, config.storage.thumbnails];
  await Promise.all(dirs.map((dir) => fs.mkdir(dir, { recursive: true })));
  // Leftovers from interrupted uploads/jobs; nothing references them.
  for (const dir of [config.storage.uploadTmp, config.storage.cacheTmp]) {
    for (const name of await fs.readdir(dir)) await fs.rm(`${dir}/${name}`, { force: true, recursive: true });
  }
  // Half-written covers (hidden staging files).
  for (const name of await fs.readdir(config.storage.thumbnails)) {
    if (name.startsWith('.')) await fs.rm(`${config.storage.thumbnails}/${name}`, { force: true });
  }
}
