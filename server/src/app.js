import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import { healthRouter } from './routes/health.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { csrfProtection, requireAuth } from './middleware/auth.js';
import { SqliteSessionStore } from './auth/sessionStore.js';
import { createOwnerRepo } from './auth/ownerRepo.js';
import { authRouter } from './auth/routes.js';
import { createComicsRepo } from './comics/repo.js';
import { comicsRouter } from './comics/routes.js';
import { JobQueue } from './jobs/queue.js';

export const SESSION_COOKIE = 'kaldrix.sid';
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultClientDist = path.resolve(here, '../../client/dist');

/**
 * Build the Express app. Kept free of side effects (no listen, no disk access
 * except reading the built client) so it can be tested with supertest.
 */
export function createApp({ config, logger, db, queue, repo, clientDist = defaultClientDist, rateLimitOptions }) {
  const app = express();
  app.disable('x-powered-by');
  // Dokploy/Traefik terminates TLS in front of the app: trust exactly that many hops, no more
  // (a client cannot spoof its IP by sending its own X-Forwarded-For).
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });

  app.use(healthRouter());
  const sessionStore = new SqliteSessionStore(db);
  app.locals.sessionStore = sessionStore;
  const allowedOrigins = config.appBaseUrl ? [new URL(config.appBaseUrl).origin] : [];
  // The Vite dev server proxies /api from another port, so the browser's Origin differs from Host.
  if (!config.isProduction) allowedOrigins.push('http://localhost:5173', 'http://127.0.0.1:5173');

  // Everything under /api: no caching, JSON bodies, sessions, CSRF.
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', express.json({ limit: '100kb' }));
  app.use(
    '/api',
    session({
      name: SESSION_COOKIE,
      secret: config.sessionSecret,
      store: sessionStore,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'lax',
        maxAge: SESSION_MAX_AGE_MS,
      },
    }),
  );
  app.use('/api', csrfProtection({ allowedOrigins }));
  app.use('/api/auth', authRouter({ ownerRepo: createOwnerRepo(db), cookieName: SESSION_COOKIE, rateLimitOptions }));

  // Every other /api route is private. Unknown routes answer 401 before 404 so
  // unauthenticated callers learn nothing about the API surface.
  app.use('/api', requireAuth);

  const comicsRepo = repo ?? createComicsRepo(db);
  app.locals.comicsRepo = comicsRepo;
  const jobQueue = queue ?? new JobQueue({ concurrency: config.processingConcurrency, logger });
  app.use('/api/comics', comicsRouter({ config, repo: comicsRepo, queue: jobQueue }));

  // Unknown API routes must return JSON, never the SPA shell.
  app.use('/api', notFoundHandler);

  // The built client is public application code (no private data), so static serving is fine.
  if (fs.existsSync(path.join(clientDist, 'index.html'))) {
    app.use(express.static(clientDist, {
      index: false,
      // Hashed build files never change; the service worker, manifest and offline page must stay fresh.
      setHeaders(res, file) {
        const name = path.basename(file);
        if (['service-worker.js', 'manifest.webmanifest', 'offline.html'].includes(name)) res.set('Cache-Control', 'no-cache');
        else if (file.includes(`${path.sep}assets${path.sep}`)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
        else res.set('Cache-Control', 'public, max-age=3600');
      },
    }));
    // SPA routes only: a missing file (/assets/x.js, /x.png) must be a real 404, never the HTML shell.
    app.get(/^(?!\/api\/|\/assets\/)[^.]*$/, (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
