import { describe, it, expect, afterEach } from 'vitest';
import request from 'supertest';
import { loadConfig } from '../server/src/config/env.js';
import { makeApp, PASSWORD } from './helpers.js';

const prod = { NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(40) };

describe('production configuration', () => {
  it('refuses placeholder, short and missing session secrets', () => {
    expect(() => loadConfig({ ...prod, SESSION_SECRET: 'change-me-generate-a-random-secret' })).toThrow(/placeholder/);
    expect(() => loadConfig({ ...prod, SESSION_SECRET: 'too-short' })).toThrow(/at least 32/);
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig(prod)).not.toThrow();
  });

  it('never echoes the secret in its error', () => {
    try { loadConfig({ ...prod, SESSION_SECRET: 'short-but-secret' }); } catch (err) { expect(err.message).not.toContain('short-but-secret'); }
  });

  it('trusts one proxy hop (Traefik) in production, none elsewhere, and can be tuned', () => {
    expect(loadConfig(prod).trustProxy).toBe(1);
    expect(loadConfig({ NODE_ENV: 'test' }).trustProxy).toBe(0);
    expect(loadConfig({ ...prod, TRUST_PROXY: '2' }).trustProxy).toBe(2);
    expect(loadConfig({ ...prod, TRUST_PROXY: '0' }).trustProxy).toBe(0);
    expect(() => loadConfig({ ...prod, TRUST_PROXY: '-1' })).toThrow();
    expect(loadConfig(prod).cookieSecure).toBe(true);
  });
});

describe('behind a TLS-terminating proxy', () => {
  let ctx;
  afterEach(() => ctx?.close());
  // What Traefik sends: the app itself only ever sees plain HTTP on an internal address.
  const traefik = (ip = '203.0.113.7') => ({
    'X-Forwarded-Proto': 'https',
    'X-Forwarded-Host': 'comic.example.com',
    'X-Forwarded-For': ip,
    Origin: 'https://comic.example.com',
  });
  const start = async (env = {}) => {
    ctx = await makeApp({ env: { TRUST_PROXY: '1', COOKIE_SECURE: 'true', ...env } });
    return ctx.app;
  };

  it('sets a Secure, HttpOnly, SameSite=Lax session cookie and keeps the user signed in', async () => {
    const app = await start();
    const setup = await request(app).post('/api/auth/setup').set(traefik()).send({ username: 'owner', password: PASSWORD });
    expect(setup.status).toBe(201);
    const cookie = setup.headers['set-cookie'].join(';');
    expect(cookie).toMatch(/kaldrix\.sid=/);
    expect(cookie).toMatch(/; Secure/i);
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; SameSite=Lax/i);
    // The test client talks plain HTTP, so it would not send a Secure cookie back by itself; a browser
    // on https://comic.example.com does. Replay it the way the browser would.
    const sid = setup.headers['set-cookie'][0].split(';')[0];
    const status = await request(app).get('/api/auth/status').set(traefik()).set('Cookie', sid);
    expect(status.body.authenticated).toBe(true);
    expect((await request(app).get('/api/comics').set(traefik()).set('Cookie', sid)).status).toBe(200);
  });

  it('accepts the public origin, rejects any other', async () => {
    const app = await start();
    const bad = await request(app).post('/api/auth/login').set({ ...traefik(), Origin: 'https://evil.example' }).send({ username: 'owner', password: PASSWORD });
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('CSRF_ORIGIN');
    const ok = await request(app).post('/api/auth/login').set(traefik()).send({ username: 'owner', password: PASSWORD });
    expect(ok.status).not.toBe(403);
  });

  it('cannot be escaped by spoofing X-Forwarded-For: the limit follows the address the proxy added', async () => {
    const app = await start();
    const attempt = (spoofed) => request(app).post('/api/auth/login').set({ ...traefik(), 'X-Forwarded-For': `${spoofed}, 198.51.100.9` }).send({ username: 'owner', password: 'wrong password!!' });
    for (let i = 0; i < 10; i++) expect((await attempt(`10.0.0.${i}`)).status).not.toBe(429);
    expect((await attempt('10.9.9.9')).status).toBe(429); // different claimed client, same real client
    const other = await request(app).post('/api/auth/login').set({ ...traefik('198.51.100.10') }).send({ username: 'owner', password: 'wrong password!!' });
    expect(other.status).not.toBe(429); // a genuinely different client is unaffected
  });

  it('documents the failure mode: without X-Forwarded-Proto a Secure cookie is never issued', async () => {
    const app = await start();
    const headers = traefik();
    delete headers['X-Forwarded-Proto'];
    const res = await request(app).post('/api/auth/setup').set(headers).send({ username: 'owner', password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.headers['set-cookie']).toBeUndefined(); // so the proxy MUST forward the protocol (Traefik does)
  });
});
