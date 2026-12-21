const MAX_CANVAS_PIXELS = 16_000_000; // stay under mobile canvas limits

/**
 * PDF reader backend. pdf.js is loaded on demand (it is large) and reads the
 * authenticated original with range requests; only the current page is rendered.
 */
export async function createPdfBackend({ comic }) {
  const pdfjs = await import('pdfjs-dist/build/pdf.mjs');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

  const task = pdfjs.getDocument({
    url: `/api/comics/${comic.id}/original?v=${encodeURIComponent(comic.updatedAt)}`,
    withCredentials: true,
    isEvalSupported: false,
    verbosity: 0,
  });
  const doc = await task.promise;

  const holder = document.createElement('div');
  holder.className = 'page-pdf';
  let page = null;
  let nat = null;
  let renderTask = null;
  let renderId = 0;

  return {
    element: holder,
    pageCount: doc.numPages,
    stats: () => ({ cached: page ? [page.pageNumber] : [] }),

    async show(n) {
      renderTask?.cancel();
      page?.cleanup();
      page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      nat = { natW: vp.width, natH: vp.height };
      return nat;
    },

    /** Re-render at the new CSS size into a fresh canvas, then swap (no blank flash while zooming). */
    async applySize({ w, h }) {
      if (!page) return;
      const id = ++renderId;
      renderTask?.cancel();
      holder.style.width = `${w}px`;
      holder.style.height = `${h}px`;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      let scale = (w / nat.natW) * dpr;
      const pixels = nat.natW * scale * nat.natH * scale;
      if (pixels > MAX_CANVAS_PIXELS) scale *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      renderTask = page.render({ canvas, viewport });
      try {
        await renderTask.promise;
      } catch (err) {
        if (err?.name === 'RenderingCancelledException') return;
        throw err;
      }
      if (id === renderId) holder.replaceChildren(canvas);
    },

    prefetch() {},

    destroy() {
      renderTask?.cancel();
      page?.cleanup();
      holder.replaceChildren();
      task.destroy();
    },
  };
}
