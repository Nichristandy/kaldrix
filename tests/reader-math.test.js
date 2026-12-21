import { describe, it, expect, vi } from 'vitest';
import {
  baseScale, clampPage, clampZoom, createDebouncer, displaySize, pageWindow, prefetchOrder, swipeDirection,
} from '../client/src/reader/math.js';

describe('layout', () => {
  it('fit-width scales to the viewport width; fit-page also respects the height', () => {
    const page = { natW: 1000, natH: 2000, cw: 500, ch: 800 };
    expect(baseScale({ mode: 'width', ...page })).toBe(0.5);
    expect(baseScale({ mode: 'page', ...page })).toBe(0.4); // height-bound
    expect(displaySize({ mode: 'width', zoom: 2, ...page })).toEqual({ w: 1000, h: 2000 });
    expect(displaySize({ mode: 'page', zoom: 1, ...page })).toEqual({ w: 400, h: 800 });
    expect(baseScale({ mode: 'page', natW: 2000, natH: 1000, cw: 500, ch: 800 })).toBe(0.25); // wide spread
  });

  it('clamps zoom and page numbers', () => {
    expect(clampZoom(0.2)).toBe(1);
    expect(clampZoom(9)).toBe(4);
    expect(clampZoom(1.2345)).toBe(1.23);
    expect(clampPage(0, 10)).toBe(1);
    expect(clampPage(11, 10)).toBe(10);
    expect(clampPage('7', 10)).toBe(7);
    expect(clampPage(NaN, 10)).toBe(1);
    expect(clampPage(5, 0)).toBe(1);
  });
});

describe('page window', () => {
  it('keeps only a few pages around the current one, never the whole book', () => {
    expect(pageWindow(50, 300)).toEqual([49, 50, 51, 52]);
    expect(pageWindow(1, 300)).toEqual([1, 2, 3]);
    expect(pageWindow(300, 300)).toEqual([299, 300]);
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(50, 300, { ahead: 1, behind: 0 })).toEqual([50, 51]);
    expect(pageWindow(5, 1000).length).toBeLessThanOrEqual(4);
  });

  it('prefetches the next pages before the previous one', () => {
    expect(prefetchOrder(50, 300)).toEqual([51, 52, 49]);
    expect(prefetchOrder(300, 300)).toEqual([299]);
  });
});

describe('swipe', () => {
  const swipe = (o) => swipeDirection({ dx: 0, dy: 0, dt: 200, zoom: 1, pointers: 1, ...o });
  it('turns pages on clear horizontal swipes only', () => {
    expect(swipe({ dx: -120 })).toBe('next');
    expect(swipe({ dx: 120 })).toBe('prev');
    expect(swipe({ dx: -30 })).toBeNull(); // too short
    expect(swipe({ dx: -100, dy: 90 })).toBeNull(); // mostly vertical
    expect(swipe({ dx: -120, dt: 1500 })).toBeNull(); // slow drag
  });

  it('never turns the page while zoomed or pinching', () => {
    expect(swipe({ dx: -200, zoom: 2 })).toBeNull();
    expect(swipe({ dx: -200, pointers: 2 })).toBeNull();
  });
});

describe('debouncer', () => {
  it('does not call timer functions as methods of another object (browser "Illegal invocation")', () => {
    const calls = [];
    // Mimic a browser: the timer throws unless it is called without a receiver.
    const strict = (name) => function strictTimer() {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      calls.push(name);
      return name === 'set' ? 1 : undefined;
    };
    const orig = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    globalThis.setTimeout = strict('set');
    globalThis.clearTimeout = strict('clear');
    try {
      const d = createDebouncer(() => {}, 10);
      d.call(1);
      d.call(2);
      d.cancel();
    } finally {
      Object.assign(globalThis, orig);
    }
    expect(calls).toEqual(['set', 'clear', 'set', 'clear']);
  });

  it('fires once with the latest value, and can flush or cancel', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = createDebouncer(fn, 800);
    d.call(1); d.call(2); d.call(3);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(799);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(3);

    d.call(4);
    d.flush(); // e.g. on page exit
    expect(fn).toHaveBeenLastCalledWith(4);
    vi.advanceTimersByTime(2000);
    expect(fn).toHaveBeenCalledTimes(2); // no double fire

    d.call(5);
    d.cancel();
    vi.advanceTimersByTime(2000);
    expect(fn).toHaveBeenCalledTimes(2);
    d.flush(); // nothing pending
    expect(fn).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
