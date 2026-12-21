import { loadConfig } from './config/env.js';
import { createLogger } from './utils/logger.js';
import { ensureDirectories } from './utils/storage.js';
import { createApp } from './app.js';
import { openDatabase, runMigrations } from './database/index.js';
import { JobQueue } from './jobs/queue.js';
import { createComicsRepo } from './comics/repo.js';
import { createProcessor } from './processing/processor.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const logger = createLogger(config);
await ensureDirectories(config);

const db = openDatabase(config.databaseFile);
const applied = runMigrations(db);
if (applied.length) logger.info({ migrations: applied }, 'applied database migrations');

const repo = createComicsRepo(db);
const queue = new JobQueue({
  concurrency: config.processingConcurrency,
  processor: createProcessor({ config, repo, logger }),
  logger,
});
const app = createApp({ config, logger, db, queue, repo });
const interrupted = repo.resetInterrupted();
if (interrupted) logger.warn({ interrupted }, 'requeued comics interrupted by a restart');
for (const id of repo.queuedIds()) queue.enqueue(id);
const server = app.listen(config.port, config.host, () => {
  logger.info({ host: config.host, port: config.port, env: config.nodeEnv }, 'Kaldrix listening');
});

// Large uploads on slow links can exceed Node's default 5 minute request timeout.
// Only authenticated clients reach the upload route (auth runs before the body is read).
server.requestTimeout = 0;

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const timer = setTimeout(() => {
    logger.error('shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref();
  let closeError;
  const closed = new Promise((resolve) =>
    server.close((err) => {
      closeError = err;
      resolve();
    }),
  );
  server.closeIdleConnections();
  // Stop accepting jobs, let the running one finish, then close storage.
  Promise.all([closed, queue.stop()]).then(() => {
    if (closeError) logger.error({ err: closeError }, 'error while closing server');
    app.locals.sessionStore.close();
    db.close();
    process.exit(closeError ? 1 : 0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
