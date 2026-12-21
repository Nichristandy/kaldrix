import { h } from '../utils/dom.js';
import { ApiError, getComic, saveProgress } from '../services/api.js';
import { createImageBackend } from '../reader/imageBackend.js';
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP, clampPage, clampZoom, createDebouncer, displaySize, swipeDirection } from '../reader/math.js';

const FIT_KEY = 'kaldrix.reader.fit';
const SAVE_DELAY_MS = 800;

/** Width taken by a classic (non-overlay) vertical scrollbar; 0 on touch devices. */
function measureScrollbar() {
  const probe = h('div', { style: 'position:absolute;top:-999px;width:60px;height:60px;overflow:scroll' });
  document.body.append(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return width;
}

/**
 * Reader screen. Returns { element, destroy }. The backend (images or PDF) only
 * knows how to show a page and size it; navigation, input, zoom and progress
 * live here.
 */
export function readerPage({ comicId, onExit, onAuthLost }) {
  const state = { comic: null, backend: null, page: 1, fit: localStorage.getItem(FIT_KEY) === 'page' ? 'page' : 'width', zoom: 1, nat: null, uiHidden: false, destroyed: false };
  let navToken = 0;
  let lastSaved = null;
  let saveFailed = false;
  const scrollbarWidth = measureScrollbar();
  const cleanups = [];
  const listen = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); cleanups.push(() => target.removeEventListener(type, fn, opts)); };

  // ---- DOM ----
  const title = h('span', { class: 'reader-title' }, 'Loading…');
  const indicator = h('span', { class: 'reader-indicator', 'aria-live': 'polite' });
  const saveNote = h('span', { class: 'reader-save', role: 'status', hidden: true }, 'Progress not saved');
  const back = h('button', { type: 'button', class: 'rbtn', onclick: () => exit() }, '‹ Library');
  const top = h('header', { class: 'reader-bar reader-top' }, back, title, saveNote, indicator);

  const stage = h('div', { class: 'stage', tabindex: '-1' });
  const message = h('div', { class: 'reader-msg', role: 'status', hidden: true });

  const prev = h('button', { type: 'button', class: 'rbtn', 'aria-label': 'Previous page', onclick: () => go(state.page - 1) }, '‹ Prev');
  const next = h('button', { type: 'button', class: 'rbtn', 'aria-label': 'Next page', onclick: () => go(state.page + 1) }, 'Next ›');
  const slider = h('input', { type: 'range', min: '1', max: '1', value: '1', class: 'reader-slider', 'aria-label': 'Go to page' });
  const fitBtn = h('button', { type: 'button', class: 'rbtn', onclick: () => setFit(state.fit === 'width' ? 'page' : 'width') });
  const zoomOut = h('button', { type: 'button', class: 'rbtn', 'aria-label': 'Zoom out', onclick: () => setZoom(state.zoom - ZOOM_STEP) }, '−');
  const zoomIn = h('button', { type: 'button', class: 'rbtn', 'aria-label': 'Zoom in', onclick: () => setZoom(state.zoom + ZOOM_STEP) }, '+');
  const zoomLabel = h('span', { class: 'reader-zoom', 'aria-live': 'polite' });
  const fsBtn = h('button', { type: 'button', class: 'rbtn fs-btn', onclick: () => toggleFullscreen(), hidden: !document.fullscreenEnabled }, 'Fullscreen');
  const bottom = h('footer', { class: 'reader-bar reader-bottom' }, prev, slider, next, fitBtn, zoomOut, zoomLabel, zoomIn, fsBtn);

  const root = h('div', { class: 'reader' }, top, h('div', { class: 'stage-wrap' }, stage, message), bottom);

  // ---- helpers ----
  const show = (text, actions) => { message.replaceChildren(text, ...(actions ?? [])); message.hidden = !text; };
  const authCheck = (err) => { if (err instanceof ApiError && err.status === 401) { onAuthLost(); return true; } return false; };

  function updateUI() {
    const total = state.backend?.pageCount ?? 0;
    indicator.textContent = total ? `${state.page} / ${total}` : '';
    slider.max = String(Math.max(1, total));
    slider.value = String(state.page);
    prev.disabled = state.page <= 1;
    next.disabled = state.page >= total;
    zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
    zoomOut.disabled = state.zoom <= MIN_ZOOM;
    zoomIn.disabled = state.zoom >= MAX_ZOOM;
    fitBtn.textContent = state.fit === 'width' ? 'Fit: width' : 'Fit: page';
    fitBtn.setAttribute('aria-label', `Fit mode: ${state.fit}. Switch to ${state.fit === 'width' ? 'page' : 'width'}`);
    stage.style.touchAction = state.zoom > 1.01 ? 'pan-x pan-y' : 'pan-y';
    stage.classList.toggle('zoomed', state.zoom > 1.01);
    root.classList.toggle('ui-hidden', state.uiHidden);
  }

  /** Size the page for the current fit/zoom; keep the point under `anchor` (client coords) fixed. */
  let layoutRun = 0;
  async function layout(anchor) {
    if (!state.nat || !state.backend) return;
    const run = ++layoutRun;
    const el = state.backend.element;
    const before = el.getBoundingClientRect();
    const sr = stage.getBoundingClientRect();
    const ax = anchor?.x ?? sr.left + sr.width / 2;
    const ay = anchor?.y ?? sr.top + sr.height / 2;
    const fx = before.width ? (ax - before.left) / before.width : 0.5;
    const fy = before.height ? (ay - before.top) / before.height : 0.5;
    // Size against the full box; if the page will be taller than the stage a vertical scrollbar
    // appears and takes space, so fit to the narrower width instead (avoids a horizontal scrollbar).
    const box = { mode: state.fit, zoom: state.zoom, ...state.nat, cw: sr.width, ch: sr.height };
    let size = displaySize(box);
    if (size.h > sr.height) size = displaySize({ ...box, cw: sr.width - scrollbarWidth });
    try {
      await state.backend.applySize(size);
    } catch (err) {
      if (run === layoutRun) show(`This page could not be displayed. ${err.message ?? ''}`);
      return;
    }
    if (run !== layoutRun) return;
    if (anchor || state.zoom > 1) {
      const after = el.getBoundingClientRect();
      stage.scrollLeft += after.left + fx * after.width - ax;
      stage.scrollTop += after.top + fy * after.height - ay;
    }
  }

  function setZoom(z, anchor) {
    const zoom = clampZoom(z);
    if (zoom === state.zoom) return;
    state.zoom = zoom;
    updateUI();
    layout(anchor);
  }

  function setFit(fit) {
    state.fit = fit;
    state.zoom = 1;
    localStorage.setItem(FIT_KEY, fit);
    stage.scrollTo(0, 0);
    updateUI();
    layout();
  }

  // ---- navigation and progress ----
  const saver = createDebouncer((n) => persist(n), SAVE_DELAY_MS);

  async function persist(n, keepalive = false) {
    if (n === lastSaved) return;
    try {
      await saveProgress(state.comic.id, n, { keepalive });
      lastSaved = n;
      saveFailed = false;
    } catch (err) {
      if (authCheck(err)) return;
      saveFailed = true;
    }
    saveNote.hidden = !saveFailed;
  }

  /** Write any pending progress now (tab hidden, page closing, leaving the reader). */
  function flushProgress() {
    if (!state.comic || !saver.pending) return;
    saver.cancel();
    persist(state.page, true);
  }

  async function go(n, { save = true } = {}) {
    if (!state.backend || state.destroyed) return;
    const target = clampPage(n, state.backend.pageCount);
    const token = ++navToken;
    const changed = target !== state.page;
    state.page = target;
    if (changed) { state.zoom = 1; }
    updateUI();
    const slow = setTimeout(() => { if (token === navToken) show('Loading page…'); }, 200);
    try {
      const nat = await state.backend.show(target);
      if (token !== navToken) return;
      state.nat = nat;
      show('');
      stage.scrollTo(0, 0);
      await layout();
    } catch (err) {
      if (token !== navToken || err?.name === 'AbortError') return;
      if (authCheck(err)) return;
      show(err.message || 'This page could not be loaded.', [h('button', { type: 'button', class: 'rbtn', onclick: () => go(target, { save: false }) }, 'Try again')]);
      return;
    } finally {
      clearTimeout(slow);
    }
    state.backend.prefetch(target);
    if (save && changed) saver.call(target);
    updateUI();
  }

  function exit() {
    flushProgress();
    onExit();
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch { /* not allowed right now */ }
  }

  // ---- input: keyboard ----
  listen(document, 'keydown', (e) => {
    if (e.target.closest?.('input, select, textarea') && e.target !== slider) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const keys = {
      ArrowRight: () => go(state.page + 1), PageDown: () => go(state.page + 1),
      ArrowLeft: () => go(state.page - 1), PageUp: () => go(state.page - 1),
      Home: () => go(1), End: () => go(state.backend.pageCount),
      '+': () => setZoom(state.zoom + ZOOM_STEP), '=': () => setZoom(state.zoom + ZOOM_STEP),
      '-': () => setZoom(state.zoom - ZOOM_STEP), '0': () => setZoom(1),
      f: toggleFullscreen,
    };
    const action = keys[e.key];
    if (!action || (e.target === slider && e.key.startsWith('Arrow'))) return; // slider keeps its own arrows
    e.preventDefault();
    action();
  });

  // ---- input: pointer (swipe, pinch, tap, drag-pan) ----
  const pointers = new Map();
  let gesture = null; // { x, y, t, moved, pinched }
  let pinch = null;   // { d0, z0 }
  const dist = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const mid = () => { const [a, b] = [...pointers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  listen(stage, 'pointerdown', (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) gesture = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, pinched: false };
    if (pointers.size === 2) { gesture && (gesture.pinched = true); pinch = { d0: dist(), z0: state.zoom }; }
    if (e.pointerType === 'mouse' && state.zoom > 1.01) stage.setPointerCapture(e.pointerId);
  });
  listen(stage, 'pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (gesture && Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > 10) gesture.moved = true;
    if (pointers.size === 2 && pinch) {
      setZoom(pinch.z0 * (dist() / pinch.d0), mid());
    } else if (e.pointerType === 'mouse' && e.buttons === 1 && state.zoom > 1.01) {
      stage.scrollLeft -= dx;
      stage.scrollTop -= dy;
    }
  });
  const finish = (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const wasPinch = pointers.size >= 2;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!gesture || wasPinch || e.type === 'pointercancel') { if (!pointers.size) gesture = null; return; }
    const g = gesture;
    gesture = null;
    if (e.pointerType !== 'touch' || g.pinched) return;
    const dir = swipeDirection({ dx: e.clientX - g.x, dy: e.clientY - g.y, dt: performance.now() - g.t, zoom: state.zoom, pointers: 1 });
    if (dir) go(state.page + (dir === 'next' ? 1 : -1));
    else if (!g.moved) { state.uiHidden = !state.uiHidden; updateUI(); } // tap toggles the bars
  };
  listen(stage, 'pointerup', finish);
  listen(stage, 'pointercancel', finish);
  listen(stage, 'dblclick', (e) => { if (e.pointerType !== 'touch') setZoom(state.zoom > 1.01 ? 1 : 2, { x: e.clientX, y: e.clientY }); });
  listen(stage, 'wheel', (e) => {
    if (!e.ctrlKey) return; // plain wheel scrolls the page
    e.preventDefault();
    setZoom(state.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), { x: e.clientX, y: e.clientY });
  }, { passive: false });
  listen(slider, 'input', () => { indicator.textContent = `${slider.value} / ${state.backend.pageCount}`; });
  listen(slider, 'change', () => go(Number(slider.value)));

  // ---- lifecycle events ----
  let resizeFrame = 0;
  const resizeObserver = new ResizeObserver(() => { cancelAnimationFrame(resizeFrame); resizeFrame = requestAnimationFrame(() => layout()); });
  resizeObserver.observe(stage);
  cleanups.push(() => resizeObserver.disconnect());
  listen(document, 'visibilitychange', () => { if (document.hidden) flushProgress(); });
  listen(window, 'pagehide', flushProgress);
  listen(window, 'online', () => { if (saveFailed && state.comic) persist(state.page); });
  listen(document, 'fullscreenchange', () => { fsBtn.textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen'; });

  // ---- start ----
  (async () => {
    try {
      state.comic = await getComic(comicId);
    } catch (err) {
      if (authCheck(err)) return;
      title.textContent = 'Comic';
      show(err.status === 404 ? 'This comic was not found.' : err.message);
      return;
    }
    const c = state.comic;
    title.textContent = c.title;
    document.title = `${c.title} · Kaldrix`;
    if (c.status !== 'ready' || !c.pageCount) {
      show(c.status === 'failed' ? 'This comic could not be processed. Retry it from the library.' : 'This comic is still being processed. Try again in a moment.');
      return;
    }
    try {
      show('Loading…');
      if (c.format === 'pdf') {
        const { createPdfBackend } = await import('../reader/pdfBackend.js'); // pdf.js only loads for PDFs
        state.backend = await createPdfBackend({ comic: c });
      } else {
        state.backend = createImageBackend({ comic: c });
      }
    } catch (err) {
      if (authCheck(err)) return;
      show(c.format === 'pdf' ? 'The PDF could not be opened.' : 'The reader could not start.');
      return;
    }
    if (state.destroyed) { state.backend.destroy(); return; }
    stage.replaceChildren(state.backend.element);
    const start = clampPage(c.progress?.currentPage ?? 1, state.backend.pageCount);
    lastSaved = c.progress?.currentPage ?? null;
    state.page = start;
    updateUI();
    await go(start, { save: false });
    stage.focus({ preventScroll: true });
  })();

  updateUI();
  return {
    element: root,
    destroy() {
      flushProgress();
      state.destroyed = true;
      navToken++;
      saver.cancel();
      cleanups.forEach((fn) => fn());
      state.backend?.destroy();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      document.title = 'Kaldrix';
    },
  };
}
