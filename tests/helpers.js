import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/src/app.js';
import { loadConfig } from '../server/src/config/env.js';
import { createLogger } from '../server/src/utils/logger.js';
import { openDatabase, runMigrations } from '../server/src/database/index.js';
import { ensureDirectories } from '../server/src/utils/storage.js';
import { JobQueue } from '../server/src/jobs/queue.js';
import { createComicsRepo } from '../server/src/comics/repo.js';
import { createProcessor } from '../server/src/processing/processor.js';

export const PASSWORD = 'correct horse battery';

export async function makeApp({ file = ':memory:', rateLimitOptions, env = {}, queue, autoProcess = false, clientDist = '/nonexistent' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kaldrix-test-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATA_DIR: path.join(root, 'data'),
    STORAGE_DIR: path.join(root, 'storage'),
    ...env,
  });
  await ensureDirectories(config);
  const db = openDatabase(file);
  runMigrations(db);
  const logger = createLogger(config);
  const repo = createComicsRepo(db);
  const processor = createProcessor({ config, repo, logger });
  const app = createApp({
    config, logger, db, repo, rateLimitOptions, clientDist,
    // Tests call `processor(id)` directly for determinism unless autoProcess is set.
    queue: queue ?? new JobQueue({ concurrency: 1, logger, processor: autoProcess ? processor : null }),
  });
  return {
    app, db, config, repo, processor,
    close() {
      app.locals.sessionStore.close();
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/** An agent signed in as the owner, with its CSRF token. */
export async function signedIn(ctx) {
  const agent = request.agent(ctx.app);
  const res = await agent.post('/api/auth/setup').send({ username: 'owner', password: PASSWORD });
  return { agent, csrf: res.body.csrfToken };
}
