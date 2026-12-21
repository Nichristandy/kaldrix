import { loadConfig } from './config/env.js';
import { createLogger } from './utils/logger.js';
import { ensureDirectories } from './utils/storage.js';
import { createApp } from './app.js';
import { openDatabase, runMigrations } from './database/index.js';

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

const app = createApp({ config, logger, db });
const server = app.listen(config.port, config.host, () => {
  logger.info({ host: config.host, port: config.port, env: config.nodeEnv }, 'Kaldrix listening');
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  // Later phases: stop accepting jobs and let the current one finish here.
  const timer = setTimeout(() => {
    logger.error('shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref();
  server.close((err) => {
    if (err) logger.error({ err }, 'error while closing server');
    app.locals.sessionStore.close();
    db.close();
    process.exit(err ? 1 : 0);
  });
  server.closeIdleConnections();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
