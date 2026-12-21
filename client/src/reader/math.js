/** Pure reader logic (no DOM) so it can be unit tested. */

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
export const ZOOM_STEP = 0.25;

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
export const clampZoom = (z) => clamp(Math.round(z * 100) / 100, MIN_ZOOM, MAX_ZOOM);
export const clampPage = (n, total) => clamp(Math.trunc(Number(n)) || 1, 1, Math.max(1, total));

/** Scale that makes a page fit the viewport: full width, or the whole page. */
export function baseScale({ mode, natW, natH, cw, ch }) {
  const byWidth = cw / natW;
  return mode === 'page' ? Math.min(byWidth, ch / natH) : byWidth;
}

/** CSS size of the displayed page at a fit mode and zoom. */
export function displaySize({ mode, zoom, natW, natH, cw, ch }) {
  const s = baseScale({ mode, natW, natH, cw, ch }) * zoom;
  return { w: Math.max(1, Math.round(natW * s)), h: Math.max(1, Math.round(natH * s)) };
}

/** Pages worth keeping in memory around `current`: a few ahead, one behind. */
export function pageWindow(current, total, { ahead = 2, behind = 1 } = {}) {
  const pages = [];
  for (let p = current - behind; p <= current + ahead; p++) if (p >= 1 && p <= total) pages.push(p);
  return pages;
}

/** Order to prefetch: the next pages first, then the previous one. */
export function prefetchOrder(current, total, opts = {}) {
  const { ahead = 2, behind = 1 } = opts;
  return pageWindow(current, total, { ahead, behind }).filter((p) => p !== current)
    .sort((a, b) => (a > current ? a - current : 100 + current - a) - (b > current ? b - current : 100 + current - b));
}

/**
 * Decide whether a finished touch gesture is a page-turning swipe. Swipes are
 * ignored while zoomed (the user is panning) and for mostly-vertical moves.
 */
export function swipeDirection({ dx, dy, dt, zoom, pointers = 1 }) {
  if (pointers !== 1 || zoom > 1.01 || dt > 800) return null;
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? 'next' : 'prev'; // swipe left = next page (left-to-right reading)
}

/** Trailing debounce with flush/cancel; `fn` receives the latest argument. */
export function createDebouncer(fn, delay, timers = {}) {
  // Wrapped, not stored as methods: browsers throw "Illegal invocation" if setTimeout is called with `this` = another object.
  const setTimer = timers.set ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = timers.clear ?? ((id) => clearTimeout(id));
  let handle = null;
  let pending = null;
  const run = () => {
    handle = null;
    const args = pending;
    pending = null;
    if (args) fn(...args);
  };
  return {
    call(...args) {
      pending = args;
      if (handle !== null) clearTimer(handle);
      handle = setTimer(run, delay);
    },
    flush() {
      if (handle !== null) clearTimer(handle);
      run();
    },
    cancel() {
      if (handle !== null) clearTimer(handle);
      handle = null;
      pending = null;
    },
    get pending() {
      return pending !== null;
    },
  };
}
