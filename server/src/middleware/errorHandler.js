/** Error with an HTTP status and a stable machine-readable code. */
export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function notFoundHandler(_req, _res, next) {
  next(new HttpError(404, 'NOT_FOUND', 'Resource not found.'));
}

/** Consistent error shape: { error: { code, message } }. Never leaks internals for 5xx. */
export function createErrorHandler(logger) {
  return (err, req, res, next) => {
    if (res.headersSent) return next(err);

    let status = err.status ?? err.statusCode ?? 500;
    let code = err.code && typeof err.code === 'string' && err instanceof HttpError ? err.code : undefined;

    if (err.type === 'entity.parse.failed') {
      status = 400;
      code = 'INVALID_JSON';
    }
    if (!Number.isInteger(status) || status < 400 || status > 599) status = 500;

    if (status >= 500) {
      logger.error({ err, method: req.method, url: req.originalUrl }, 'request failed');
      return res.status(status).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
    }
    res.status(status).json({
      error: {
        code: code ?? 'BAD_REQUEST',
        message: status === 400 && !(err instanceof HttpError) ? 'Bad request.' : err.message,
        ...(err.details && { details: err.details }),
      },
    });
  };
}
