import fs from 'node:fs/promises';

/** Ensure all persistent directories exist and drop stale partial uploads. */
export async function ensureDirectories(config) {
  const dirs = [config.dataDir, config.storage.originals, config.storage.uploadTmp, config.storage.cache, config.storage.thumbnails];
  await Promise.all(dirs.map((dir) => fs.mkdir(dir, { recursive: true })));
  // Leftovers from an interrupted upload; nothing references them.
  for (const name of await fs.readdir(config.storage.uploadTmp)) {
    await fs.rm(`${config.storage.uploadTmp}/${name}`, { force: true, recursive: true });
  }
}
