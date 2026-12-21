import { createApp } from '../server/src/app.js';
import { loadConfig } from '../server/src/config/env.js';
import { createLogger } from '../server/src/utils/logger.js';
import { openDatabase, runMigrations } from '../server/src/database/index.js';

export function makeApp({ file = ':memory:', rateLimitOptions } = {}) {
  const config = loadConfig({ NODE_ENV: 'test' });
  const db = openDatabase(file);
  runMigrations(db);
  const app = createApp({ config, logger: createLogger(config), db, clientDist: '/nonexistent', rateLimitOptions });
  return { app, db, close: () => { app.locals.sessionStore.close(); db.close(); } };
}

export const PASSWORD = 'correct horse battery';
