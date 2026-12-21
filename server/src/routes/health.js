import { Router } from 'express';

export function healthRouter() {
  const router = Router();
  // Minimal on purpose: no paths, env or diagnostics.
  router.get('/health', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ status: 'ok' });
  });
  return router;
}
