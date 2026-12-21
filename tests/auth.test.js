import { describe, it, expect, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeApp, PASSWORD } from './helpers.js';

let ctx;
afterEach(() => ctx?.close());

async function setup(agent) {
  return agent.post('/api/auth/setup').send({ username: 'owner', password: PASSWORD });
}

describe('setup', () => {
  it('works once, signs the owner in, and is then disabled', async () => {
    ctx = await makeApp();
    const agent = request.agent(ctx.app);
    expect((await agent.get('/api/auth/status')).body).toEqual({ setupComplete: false, authenticated: false });

    const res = await setup(agent);
    expect(res.status).toBe(201);
    expect(res.body.csrfToken).toMatch(/^[0-9a-f]{64}$/);

    const second = await request(ctx.app).post('/api/auth/setup').send({ username: 'other', password: PASSWORD });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('SETUP_COMPLETE');
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM owner').get().n).toBe(1);
  });

  it('rejects weak passwords and bad usernames', async () => {
    ctx = await makeApp();
    const a = await request(ctx.app).post('/api/auth/setup').send({ username: 'owner', password: 'short' });
    expect(a.status).toBe(400);
    const b = await request(ctx.app).post('/api/auth/setup').send({ username: 'bad name!', password: PASSWORD });
    expect(b.status).toBe(400);
  });

  it('stores an Argon2id hash, never the password', async () => {
    ctx = await makeApp();
    await setup(request(ctx.app));
    const { password_hash } = ctx.db.prepare('SELECT password_hash FROM owner').get();
    expect(password_hash.startsWith('$argon2id$')).toBe(true);
    expect(password_hash).not.toContain(PASSWORD);
  });
});

describe('login / logout / me', () => {
  it('rejects wrong credentials with a generic error', async () => {
    ctx = await makeApp();
    await setup(request(ctx.app));
    const wrongPw = await request(ctx.app).post('/api/auth/login').send({ username: 'owner', password: 'nope-nope-nope' });
    const wrongUser = await request(ctx.app).post('/api/auth/login').send({ username: 'ghost', password: 'nope-nope-nope' });
    for (const r of [wrongPw, wrongUser]) {
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
    }
    expect(wrongPw.body).toEqual(wrongUser.body);
  });

  it('logs in with an HttpOnly cookie, regenerates the session id, and logs out', async () => {
    ctx = await makeApp();
    await setup(request(ctx.app));
    const agent = request.agent(ctx.app);
    const pre = await agent.get('/api/auth/status');
    expect(pre.headers['set-cookie']).toBeUndefined(); // no anonymous sessions

    const login = await agent.post('/api/auth/login').send({ username: 'owner', password: PASSWORD });
    expect(login.status).toBe(200);
    const cookie = login.headers['set-cookie'][0];
    expect(cookie).toMatch(/kaldrix\.sid=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(JSON.stringify(login.body)).not.toMatch(/hash|argon/i);

    const sessionCount = () => ctx.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    const before = sessionCount();
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user).toEqual({ username: 'owner' });

    const noToken = await agent.post('/api/auth/logout');
    expect(noToken.status).toBe(403);
    expect(noToken.body.error.code).toBe('CSRF_TOKEN');

    const out = await agent.post('/api/auth/logout').set('X-CSRF-Token', login.body.csrfToken);
    expect(out.status).toBe(204);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
    expect(sessionCount()).toBe(before - 1); // the server-side session row is deleted
  });

  it('rate limits repeated login attempts', async () => {
    ctx = await makeApp({ rateLimitOptions: { limit: 3 } });
    await setup(request(ctx.app)).catch(() => {});
    const statuses = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await request(ctx.app).post('/api/auth/login').send({ username: 'owner', password: 'wrong-wrong-wrong' })).status);
    }
    expect(statuses).toContain(429);
  });
});

describe('protection', () => {
  it('rejects unauthenticated access to private and unknown API routes', async () => {
    ctx = await makeApp();
    for (const url of ['/api/comics', '/api/settings', '/api/auth/me', '/api/does-not-exist']) {
      const res = await request(ctx.app).get(url);
      expect(res.status, url).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    }
  });

  it('rejects cross-origin state-changing requests', async () => {
    ctx = await makeApp();
    const res = await request(ctx.app)
      .post('/api/auth/setup')
      .set('Origin', 'https://evil.example')
      .send({ username: 'owner', password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_ORIGIN');
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM owner').get().n).toBe(0);
  });

  it('sets no-store on API responses', async () => {
    ctx = await makeApp();
    expect((await request(ctx.app).get('/api/auth/status')).headers['cache-control']).toBe('no-store');
  });
});

describe('persistence', () => {
  it('session survives an application restart when the database persists', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kaldrix-')), 'test.sqlite');
    ctx = await makeApp({ file });
    const agent = request.agent(ctx.app);
    await setup(agent);
    const cookie = (await agent.get('/api/auth/status')).request.header.Cookie ?? agent.jar.getCookies({ path: '/api', domain: '127.0.0.1', secure: false, script: false });
    ctx.close();

    ctx = await makeApp({ file }); // "restart": new app, same database file
    const agent2 = request.agent(ctx.app);
    agent2.jar.setCookies(Array.isArray(cookie) ? cookie.map(String) : [String(cookie)]);
    const status = await agent2.get('/api/auth/status');
    expect(status.body.authenticated).toBe(true);
  });
});

describe('development proxy', () => {
  it('accepts the Vite dev server origin outside production, still rejects others', async () => {
    ctx = await makeApp();
    const ok = await request(ctx.app).post('/api/auth/setup').set('Origin', 'http://localhost:5173')
      .send({ username: 'owner', password: PASSWORD });
    expect(ok.status).toBe(201);
    const bad = await request(ctx.app).post('/api/auth/login').set('Origin', 'http://localhost:5174')
      .send({ username: 'owner', password: PASSWORD });
    expect(bad.status).toBe(403);
  });
});
