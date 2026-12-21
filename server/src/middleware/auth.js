import crypto from 'node:crypto';
import { HttpError } from './errorHandler.js';

export function requireAuth(req, _res, next) {
  if (!req.session?.ownerId) return next(new HttpError(401, 'UNAUTHENTICATED', 'Authentication required.'));
  next();
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * CSRF protection for state-changing requests:
 *  1. Browser-supplied Origin (when present) must match this host.
 *  2. Authenticated requests must carry the session's X-CSRF-Token.
 * Cookies are also SameSite=Lax, HttpOnly.
 */
export function csrfProtection({ allowedOrigins = [] } = {}) {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();

    const origin = req.get('origin');
    if (origin) {
      let host;
      try {
        host = new URL(origin).host;
      } catch {
        return next(new HttpError(403, 'CSRF_ORIGIN', 'Invalid request origin.'));
      }
      if (host !== req.host && !allowedOrigins.includes(origin)) {
        return next(new HttpError(403, 'CSRF_ORIGIN', 'Cross-origin request rejected.'));
      }
    }

    if (req.session?.ownerId) {
      const token = req.get('x-csrf-token');
      if (!token || !req.session.csrfToken || !safeEqual(token, req.session.csrfToken)) {
        return next(new HttpError(403, 'CSRF_TOKEN', 'Missing or invalid CSRF token.'));
      }
    }
    next();
  };
}

export const newCsrfToken = () => crypto.randomBytes(32).toString('hex');
