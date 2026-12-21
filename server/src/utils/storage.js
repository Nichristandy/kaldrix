import fs from 'node:fs/promises';

/** Ensure all persistent directories exist. */
export async function ensureDirectories(config) {
  const dirs = [config.dataDir, config.storage.originals, config.storage.cache, config.storage.thumbnails];
  await Promise.all(dirs.map((dir) => fs.mkdir(dir, { recursive: true })));
}
