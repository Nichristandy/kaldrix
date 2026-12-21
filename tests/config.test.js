import { describe, it, expect } from 'vitest';
import { loadConfig } from '../server/src/config/env.js';

describe('loadConfig', () => {
  it('applies defaults in development', () => {
    const c = loadConfig({ NODE_ENV: 'development' });
    expect(c.port).toBe(3000);
    expect(c.image).toEqual({ format: 'webp', quality: 88, preserveDimensions: true });
    expect(c.processingConcurrency).toBe(1);
    expect(c.maxUploadBytes).toBe(500 * 1024 * 1024);
  });

  it('requires a strong SESSION_SECRET in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ NODE_ENV: 'production', SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
    expect(loadConfig({ NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(32) }).isProduction).toBe(true);
  });

  it('rejects invalid values without echoing secrets', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ IMAGE_QUALITY: '101' })).toThrow(/IMAGE_QUALITY/);
    try {
      loadConfig({ NODE_ENV: 'production', SESSION_SECRET: 'secret-value' });
    } catch (e) {
      expect(e.message).not.toContain('secret-value');
    }
  });
});
