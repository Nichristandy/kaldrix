import { fetchPageBlob } from '../services/api.js';
import { pageWindow, prefetchOrder } from './math.js';

/**
 * Image reader backend (CBZ/CBR). Pages are fetched as Blobs and shown through
 * object URLs. Only a small window around the current page is kept; everything
 * else is aborted and its URL revoked, so a 300-page book never sits in memory.
 */
export function createImageBackend({ comic }) {
  const total = comic.pageCount;
  const version = encodeURIComponent(comic.updatedAt);
  const small = matchMedia('(max-width: 768px)').matches || navigator.connection?.saveData;
  const opts = { ahead: small ? 1 : 2, behind: 1 };
  const cache = new Map(); // page -> { controller, url, promise }
  const img = document.createElement('img');
  img.className = 'page-image';
  img.draggable = false;

  function load(n) {
    const hit = cache.get(n);
    if (hit) return hit.promise;
    const entry = { controller: new AbortController(), url: null };
    entry.promise = fetchPageBlob(comic.id, n, { version, signal: entry.controller.signal }).then((blob) => {
      entry.url = URL.createObjectURL(blob);
      return entry.url;
    });
    entry.promise.catch(() => { if (cache.get(n) === entry) cache.delete(n); });
    cache.set(n, entry);
    return entry.promise;
  }

  function evictOutside(keep) {
    for (const [n, entry] of cache) {
      if (keep.has(n)) continue;
      entry.controller.abort();
      if (entry.url) URL.revokeObjectURL(entry.url);
      cache.delete(n);
    }
  }

  return {
    element: img,
    pageCount: total,
    stats: () => ({ cached: [...cache.keys()].sort((a, b) => a - b) }),

    /** Load, decode, then swap the visible page (no blank flash). Returns natural size. */
    async show(n) {
      const url = await load(n);
      const probe = new Image();
      probe.src = url;
      await probe.decode();
      img.src = url;
      img.alt = `Page ${n} of ${total}`;
      return { natW: probe.naturalWidth, natH: probe.naturalHeight };
    },

    async applySize({ w, h }) {
      img.style.width = `${w}px`;
      img.style.height = `${h}px`;
    },

    /** Evict what left the window, then warm the neighbours (next pages first). */
    prefetch(current) {
      evictOutside(new Set(pageWindow(current, total, opts)));
      for (const n of prefetchOrder(current, total, opts)) load(n).catch(() => {});
    },

    destroy() {
      evictOutside(new Set());
      img.removeAttribute('src');
    },
  };
}
