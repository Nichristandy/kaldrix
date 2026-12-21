import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { HttpError } from '../middleware/errorHandler.js';
import { newCsrfToken, requireAuth } from '../middleware/auth.js';
import { hashPassword, verifyDummy, verifyPassword } from './password.js';

const credentials = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters.')
    .max(64, 'Username must be at most 64 characters.')
    .regex(/^[A-Za-z0-9._-]+$/, 'Username may only contain letters, numbers, dots, dashes and underscores.'),
  password: z.string().min(1).max(256),
});

const setupSchema = credentials.extend({
  password: z.string().min(12, 'Password must be at least 12 characters.').max(256, 'Password is too long.'),
});

function parse(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) throw new HttpError(400, 'VALIDATION_ERROR', result.error.issues[0].message);
  return result.data;
}

const regenerate = (req) =>
  new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
const save = (req) => new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

async function startSession(req, owner) {
  await regenerate(req); // new session ID on privilege change (prevents fixation)
  req.session.ownerId = owner.id;
  req.session.csrfToken = newCsrfToken();
  await save(req);
}

export function authRouter({ ownerRepo, cookieName, rateLimitOptions = {} }) {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(new HttpError(429, 'RATE_LIMITED', 'Too many attempts. Please try again later.')),
    ...rateLimitOptions,
  });

  router.get('/status', (req, res) => {
    const authenticated = Boolean(req.session?.ownerId);
    res.json({
      setupComplete: ownerRepo.exists(),
      authenticated,
      ...(authenticated && { csrfToken: req.session.csrfToken }),
    });
  });

  router.post('/setup', limiter, async (req, res) => {
    // Cheap pre-check; the PK/CHECK constraint is the race-safe guard.
    if (ownerRepo.exists()) throw new HttpError(409, 'SETUP_COMPLETE', 'Setup has already been completed.');
    const { username, password } = parse(setupSchema, req.body);
    const owner = ownerRepo.create(username, await hashPassword(password));
    if (!owner) throw new HttpError(409, 'SETUP_COMPLETE', 'Setup has already been completed.');
    await startSession(req, owner);
    res.status(201).json({ user: { username: owner.username }, csrfToken: req.session.csrfToken });
  });

  router.post('/login', limiter, async (req, res) => {
    const { username, password } = parse(credentials, req.body);
    const owner = ownerRepo.findByUsername(username);
    const ok = owner ? await verifyPassword(owner.passwordHash, password) : (await verifyDummy(password), false);
    if (!ok) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Incorrect username or password.');
    await startSession(req, owner);
    res.json({ user: { username: owner.username }, csrfToken: req.session.csrfToken });
  });

  router.post('/logout', requireAuth, async (req, res) => {
    await new Promise((resolve, reject) => req.session.destroy((err) => (err ? reject(err) : resolve())));
    res.clearCookie(cookieName).status(204).end();
  });

  router.get('/me', requireAuth, (req, res) => {
    const owner = ownerRepo.get();
    if (!owner) throw new HttpError(401, 'UNAUTHENTICATED', 'Authentication required.');
    res.json({ user: { username: owner.username }, csrfToken: req.session.csrfToken });
  });

  return router;
}
