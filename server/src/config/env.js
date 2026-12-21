import crypto from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

const booleanString = (fallback) =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((v) => v === 'true');

// Secrets that must never run in production: the .env.example placeholder, and a value that was
// accidentally committed earlier (kept only as a hash so it is not repeated here).
const REFUSED_SECRET_SHA256 = ['48d05360bcee04864d24e78e7e00408cc3703e290ba163e6463b7ac9692aca49'];
function isKnownExampleSecret(secret) {
  return secret.startsWith('change-me') || REFUSED_SECRET_SHA256.includes(crypto.createHash('sha256').update(secret.trim()).digest('hex'));
}

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().min(1).default('0.0.0.0'),
    APP_BASE_URL: z.string().url().optional(),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    SESSION_SECRET: z.string().optional(),
    COOKIE_SECURE: z.enum(['true', 'false']).optional(),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).optional(),
    DATA_DIR: z.string().min(1).default('./data'),
    STORAGE_DIR: z.string().min(1).default('./storage'),
    MAX_UPLOAD_SIZE_MB: z.coerce.number().int().min(1).max(10240).default(500),
    IMAGE_FORMAT: z.enum(['webp']).default('webp'),
    IMAGE_QUALITY: z.coerce.number().int().min(1).max(100).default(88),
    PRESERVE_IMAGE_DIMENSIONS: booleanString('true'),
    ARCHIVE_MAX_ENTRIES: z.coerce.number().int().min(1).max(1_000_000).default(20000),
    ARCHIVE_MAX_UNCOMPRESSED_MB: z.coerce.number().int().min(1).max(1_000_000).default(4096),
    ARCHIVE_MAX_PAGE_MB: z.coerce.number().int().min(1).max(10240).default(128),
    PROCESSING_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  })
  .superRefine((env, ctx) => {
    if (env.PRESERVE_IMAGE_DIMENSIONS === false) {
      ctx.addIssue({
        code: 'custom',
        path: ['PRESERVE_IMAGE_DIMENSIONS'],
        message: 'must be true: resizing pages is not supported yet',
      });
    }
    if (env.NODE_ENV === 'production') {
      if (env.SESSION_SECRET && isKnownExampleSecret(env.SESSION_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['SESSION_SECRET'],
          message: 'is a placeholder or a value that was published in the repository; generate a new random secret',
        });
      } else if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['SESSION_SECRET'],
          message: 'must be set to a random string of at least 32 characters in production',
        });
      }
    }
  });

/**
 * Parse and validate environment variables. Throws an Error listing every
 * problem (never the secret values themselves).
 */
export function loadConfig(source = process.env) {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  const env = result.data;
  const storageDir = path.resolve(env.STORAGE_DIR);
  return Object.freeze({
    nodeEnv: env.NODE_ENV,
    isProduction: env.NODE_ENV === 'production',
    port: env.PORT,
    host: env.HOST,
    appBaseUrl: env.APP_BASE_URL,
    logLevel: env.LOG_LEVEL,
    // Dev/test fallback only; production validation above requires a real secret.
    sessionSecret: env.SESSION_SECRET ?? 'kaldrix-development-only-secret-do-not-use',
    // Secure cookies by default in production (needs HTTPS via the reverse proxy).
    // Number of proxy hops to trust for client IP / protocol / host (Dokploy's Traefik = 1).
    trustProxy: env.TRUST_PROXY ?? (env.NODE_ENV === 'production' ? 1 : 0),
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.NODE_ENV === 'production',
    dataDir: path.resolve(env.DATA_DIR),
    databaseFile: path.join(path.resolve(env.DATA_DIR), 'kaldrix.sqlite'),
    storage: Object.freeze({
      root: storageDir,
      originals: path.join(storageDir, 'originals'),
      // Same volume as originals so finished uploads can be moved with an atomic rename.
      // Per-job scratch space on the cache volume so finished output moves in with an atomic rename.
      cacheTmp: path.join(storageDir, 'cache', '.tmp'),
      uploadTmp: path.join(storageDir, 'originals', '.tmp'),
      cache: path.join(storageDir, 'cache'),
      thumbnails: path.join(storageDir, 'thumbnails'),
    }),
    maxUploadBytes: env.MAX_UPLOAD_SIZE_MB * 1024 * 1024,
    image: Object.freeze({
      format: env.IMAGE_FORMAT,
      quality: env.IMAGE_QUALITY,
      preserveDimensions: env.PRESERVE_IMAGE_DIMENSIONS,
    }),
    archiveLimits: Object.freeze({
      maxEntries: env.ARCHIVE_MAX_ENTRIES,
      maxTotalBytes: env.ARCHIVE_MAX_UNCOMPRESSED_MB * 1024 * 1024,
      maxPageBytes: env.ARCHIVE_MAX_PAGE_MB * 1024 * 1024,
    }),
    processingConcurrency: env.PROCESSING_CONCURRENCY,
  });
}
