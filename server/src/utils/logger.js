import pino from 'pino';

/** Create a logger that redacts credentials, cookies and tokens. */
export function createLogger(config) {
  return pino({
    level: config.nodeEnv === 'test' ? 'silent' : config.logLevel,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.sessionSecret',
        '*.token',
      ],
      censor: '[redacted]',
    },
  });
}
