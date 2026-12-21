import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import request from 'supertest';
import sharp from 'sharp';
import { assetsFromHtml, injectServiceWorker } from '../client/pwa-plugin.js';
import { makeApp } from './helpers.js';

const pub = path.resolve('client/public');
const swSource = fs.readFileSync(path.join(pub, 'service-worker.js'), 'utf8');

describe('manifest and icons', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pub, 'manifest.webmanifest'), 'utf8'));

  it('has what browsers need to offer installation', () => {
    expect(manifest).toMatchObject({ name: 'Kaldrix', short_name: 'Kaldrix', display: 'standalone', start_url: '/', scope: '/' });
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    const sizes = manifest.icons.map((i) => i.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  });

  it('points at real PNG files whose pixel size matches the declaration', async () => {
    for (const icon of manifest.icons) {
      const file = path.join(pub, icon.src);
      expect(fs.existsSync(file), icon.src).toBe(true);
      const meta = await sharp(file).metadata();
      expect(meta.format).toBe('png');
      expect(`${meta.width}x${meta.height}`).toBe(icon.sizes);
    }
    expect((await sharp(path.join(pub, 'icons/apple-touch-icon.png')).metadata()).width).toBe(180);
  });

  it('is linked from index.html with the theme colour', () => {
    const html = fs.readFileSync('client/index.html', 'utf8');
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).toContain(`content="${manifest.theme_color}"`);
  });
});

describe('build step', () => {
  const html = '<script type="module" src="/assets/index-AAA.js"></script><link rel="modulepreload" href="/assets/chunk-BBB.js"><link rel="stylesheet" href="/assets/index-CCC.css"><link rel="icon" href="/icons/icon.svg">';

  it('precaches exactly the built assets and versions the worker by their names', () => {
    expect(assetsFromHtml(html)).toEqual(['/assets/chunk-BBB.js', '/assets/index-AAA.js', '/assets/index-CCC.css']);
    const a = injectServiceWorker(swSource, html);
    expect(a.code).toContain('"/assets/index-AAA.js"');
    expect(a.code).not.toContain("/*VERSION*/ 'dev'");
    const b = injectServiceWorker(swSource, html.replace('AAA', 'ZZZ'));
    expect(b.version).not.toBe(a.version); // a new build always means a new worker
    expect(() => injectServiceWorker('self.x = 1', html)).toThrow(/markers/);
  });
});

/** Run the real service-worker.js in a sandbox with a fake Cache API and network. */
function runWorker({ offline = false, responses = {} } = {}) {
  const listeners = {};
  const stores = new Map();
  const log = { fetched: [], cached: [] };
  const open = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      addAll: async (urls) => urls.forEach((u) => store.set(new URL(u, 'https://k.test').href, { url: u, body: 'precached' })),
      put: async (req, res) => { log.cached.push(req.url); store.set(req.url, res); },
    };
  };
  const caches = {
    open: async (n) => open(n),
    keys: async () => [...stores.keys()],
    delete: async (n) => stores.delete(n),
    match: async (req) => { const url = typeof req === 'string' ? new URL(req, 'https://k.test').href : req.url; for (const s of stores.values()) if (s.has(url)) return s.get(url); return undefined; },
  };
  const fakeResponse = (body, { status = 200, type = 'basic', ct = 'application/javascript' } = {}) => ({
    ok: status < 400, status, type, body, headers: new Map([['content-type', ct]]), clone() { return this; },
  });
  fakeResponse.prototype = {};
  const sandbox = {
    URL, Promise, console,
    Response: { error: () => ({ error: true }) },
    caches,
    fetch: async (req) => { log.fetched.push(req.url); if (offline) throw new TypeError('offline'); return responses[new URL(req.url).pathname] ?? fakeResponse('net'); },
    self: { location: { origin: 'https://k.test' }, clients: { claim: async () => {} }, skipWaiting: () => { log.skipped = true; }, addEventListener: (t, fn) => { listeners[t] = fn; } },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(swSource.replace("'dev'", "'v1'"), sandbox);
  const dispatch = async (type, event) => {
    let pending;
    listeners[type]({ ...event, waitUntil: (p) => { pending = p; }, respondWith: (p) => { pending = p; event.handled = true; } });
    return pending;
  };
  const fetchEvent = async (url, { method = 'GET', mode = 'cors', headers = {} } = {}) => {
    const ev = { request: { url, method, mode, headers: { has: (h) => h in headers } }, handled: false };
    let result;
    listeners.fetch({ ...ev, respondWith: (p) => { ev.handled = true; result = p; } });
    return { handled: ev.handled, response: result ? await result : undefined };
  };
  return { stores, log, dispatch, fetchEvent, fakeResponse };
}

describe('service worker', () => {
  it('installs the shell and offline page, and drops caches of older versions on activate', async () => {
    const w = runWorker();
    w.stores.set('kaldrix-shell-old', new Map());
    w.stores.set('someone-elses', new Map());
    await w.dispatch('install', {});
    await w.dispatch('activate', {});
    const keys = [...w.stores.keys()];
    expect(keys).toContain('kaldrix-shell-v1');
    expect(keys).not.toContain('kaldrix-shell-old');
    expect(keys).toContain('someone-elses'); // only its own caches are touched
    const urls = [...w.stores.get('kaldrix-shell-v1').keys()];
    expect(urls).toEqual(expect.arrayContaining(['https://k.test/', 'https://k.test/offline.html', 'https://k.test/manifest.webmanifest']));
  });

  it('never intercepts private API data, covers, pages, originals or health', async () => {
    const w = runWorker();
    for (const p of ['/api/comics', '/api/comics/x/cover', '/api/comics/x/pages/1?v=1', '/api/comics/x/original', '/api/auth/status', '/health']) {
      const r = await w.fetchEvent(`https://k.test${p}`);
      expect(r.handled, p).toBe(false);
    }
    expect((await w.fetchEvent('https://k.test/api/comics', { method: 'POST' })).handled).toBe(false);
    expect((await w.fetchEvent('https://k.test/assets/a.js', { headers: { range: 'bytes=0-1' } })).handled).toBe(false);
    expect((await w.fetchEvent('https://cdn.example/assets/a.js')).handled).toBe(false);
    expect(w.log.cached).toEqual([]);
    expect(w.log.fetched).toEqual([]);
  });

  it('serves navigations from the network, and the cached shell when offline', async () => {
    const online = runWorker();
    await online.dispatch('install', {});
    const live = await online.fetchEvent('https://k.test/read/abc', { mode: 'navigate' });
    expect(live.response.body).toBe('net');
    expect(online.log.cached).toEqual([]); // navigations are not stored

    const off = runWorker({ offline: true });
    await off.dispatch('install', {});
    const shell = await off.fetchEvent('https://k.test/read/abc', { mode: 'navigate' });
    expect(shell.response.url).toBe('/');
    // Shell missing too -> the offline page.
    const bare = runWorker({ offline: true });
    const none = await bare.fetchEvent('https://k.test/', { mode: 'navigate' });
    expect(none.response).toEqual({ error: true });
  });

  it('caches built files once, but never HTML, errors or opaque responses', async () => {
    const w = runWorker({
      responses: {
        '/assets/ok.js': undefined,
        '/assets/missing.js': runWorker().fakeResponse('x', { status: 404 }),
        '/assets/html.js': runWorker().fakeResponse('<html>', { ct: 'text/html' }),
        '/assets/opaque.js': runWorker().fakeResponse('x', { type: 'opaque' }),
      },
    });
    await w.fetchEvent('https://k.test/assets/ok.js');
    await w.fetchEvent('https://k.test/assets/missing.js');
    await w.fetchEvent('https://k.test/assets/html.js');
    await w.fetchEvent('https://k.test/assets/opaque.js');
    expect(w.log.cached).toEqual(['https://k.test/assets/ok.js']);
    const again = await w.fetchEvent('https://k.test/assets/ok.js');
    expect(again.response.body).toBe('net');
    expect(w.log.fetched.filter((u) => u.endsWith('/ok.js')).length).toBe(1); // second time from cache
    // Other same-origin paths are not ours to cache.
    expect((await w.fetchEvent('https://k.test/something.json')).handled).toBe(false);
  });

  it('only skips waiting when the page asks to update', async () => {
    const w = runWorker();
    await w.dispatch('install', {});
    expect(w.log.skipped).toBeUndefined();
    await w.dispatch('message', { data: { type: 'SKIP_WAITING' } });
    expect(w.log.skipped).toBe(true);
  });
});

describe('serving the built client', () => {
  let dist; let ctx;
  afterEach(() => { ctx?.close(); fs.rmSync(dist, { recursive: true, force: true }); });

  async function serve() {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'kdist-'));
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>shell</title>');
    fs.writeFileSync(path.join(dist, 'assets/app-123.js'), 'console.log(1)');
    fs.writeFileSync(path.join(dist, 'service-worker.js'), '// sw');
    fs.copyFileSync(path.join(pub, 'manifest.webmanifest'), path.join(dist, 'manifest.webmanifest'));
    fs.writeFileSync(path.join(dist, 'offline.html'), '<!doctype html>offline');
    ctx = await makeApp({ clientDist: dist });
    return request(ctx.app);
  }

  it('keeps the worker, manifest and shell fresh but lets hashed files cache for a year', async () => {
    const api = await serve();
    expect((await api.get('/service-worker.js')).headers['cache-control']).toBe('no-cache');
    const manifest = await api.get('/manifest.webmanifest');
    expect(manifest.headers['cache-control']).toBe('no-cache');
    expect(manifest.headers['content-type']).toMatch(/manifest\+json|application\/json/);
    expect((await api.get('/offline.html')).headers['cache-control']).toBe('no-cache');
    expect((await api.get('/assets/app-123.js')).headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const shell = await api.get('/read/6f1c1b3e-0c2f-4b6e-9d1c-2f6a1d1c1b3e');
    expect(shell.status).toBe(200);
    expect(shell.text).toContain('shell');
    expect(shell.headers['cache-control']).toBe('no-cache');
  });

  it('answers missing files with a 404, not the HTML shell, and keeps API responses uncacheable', async () => {
    const api = await serve();
    for (const p of ['/assets/gone-999.js', '/icons/nope.png', '/robots.txt']) {
      const res = await api.get(p);
      expect(res.status, p).toBe(404);
      expect(res.text, p).not.toContain('shell');
    }
    const authed = await api.get('/api/comics');
    expect(authed.status).toBe(401);
    expect(authed.headers['cache-control']).toBe('no-store');
  });
});
