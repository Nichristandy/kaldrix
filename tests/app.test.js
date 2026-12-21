import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { makeApp } from './helpers.js';

const ctx = await makeApp();
afterAll(() => ctx.close());

describe('app', () => {
  it('GET /health returns minimal ok status without a session', async () => {
    const res = await request(ctx.app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('malformed JSON returns 400 INVALID_JSON', async () => {
    const res = await request(ctx.app).post('/api/auth/login').set('Content-Type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });
});
