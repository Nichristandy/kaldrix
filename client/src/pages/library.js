import { h } from '../utils/dom.js';
import { listComics, logout, rebuildCache } from '../services/api.js';
import { createUploadDialog } from '../components/uploadDialog.js';
import { STATUS_LABELS, formatBytes } from '../utils/format.js';

const PAGE_SIZE = 24;
const ACTIVE = new Set(['uploading', 'queued', 'processing']);

function comicCard(c, { onRetry }) {
  const meta = [c.format.toUpperCase(), c.pageCount ? `${c.pageCount} pages` : null, formatBytes(c.sizeBytes)].filter(Boolean).join(' · ');
  const cover = h('div', { class: 'cover', 'aria-hidden': 'true' },
    c.hasCover ? h('img', { src: `/api/comics/${c.id}/cover?v=${encodeURIComponent(c.updatedAt)}`, alt: '', loading: 'lazy', decoding: 'async' }) : c.format.toUpperCase());
  const heading = h('h3', { class: 'comic-title', title: c.title }, c.title);
  // Only finished comics can be opened; the link wraps the cover and title.
  const opener = c.status === 'ready' && c.pageCount
    ? h('a', { class: 'comic-link', href: `/read/${c.id}`, 'data-link': true, 'aria-label': `${c.progress ? 'Continue' : 'Read'} ${c.title}` }, cover, heading)
    : h('div', {}, cover, heading);
  return h('li', { class: 'comic' },
    opener,
    h('p', { class: 'muted small' }, meta),
    c.status !== 'ready' && h('span', { class: `badge badge-${c.status}` }, STATUS_LABELS[c.status] + (c.status === 'failed' ? ' ✕' : c.status === 'queued' || c.status === 'processing' ? ' …' : '')),
    c.status === 'failed' && c.processingError && h('p', { class: 'form-error small' }, c.processingError),
    c.status === 'failed' && h('button', { type: 'button', class: 'ghost small-btn', onclick: (e) => onRetry(c, e.currentTarget) }, 'Retry processing'),
    c.progress && c.pageCount && h('p', { class: 'muted small' }, `Last read: page ${c.progress.currentPage} of ${c.pageCount}`));
}

export function libraryPage({ onLogout }) {
  const state = { q: '', status: '', format: '', sort: 'createdAt', order: undefined, page: 1, items: [], total: 0, limits: null, loading: true, error: '' };
  let pollTimer = null;
  let uploadDialog = null;
  let loadId = 0;

  const root = h('div', {});
  const grid = h('ul', { class: 'grid' });
  const message = h('div', { class: 'empty' });
  const more = h('button', { type: 'button', class: 'ghost', onclick: () => load({ append: true }) }, 'Load more');
  const count = h('p', { class: 'muted small', role: 'status' });

  const select = (label, key, options) => {
    const el = h('select', { id: `f-${key}`, onchange: () => { state[key] = el.value; load(); } },
      options.map(([v, text]) => h('option', { value: v }, text)));
    el.value = state[key];
    return h('div', { class: 'filter' }, h('label', { for: `f-${key}` }, label), el);
  };

  let searchTimer;
  const search = h('input', { id: 'search', type: 'search', placeholder: 'Search titles', autocomplete: 'off',
    oninput: () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.q = search.value.trim(); load(); }, 250); } });
  const uploadBtn = h('button', { type: 'button', class: 'primary inline', disabled: true, onclick: () => uploadDialog?.open() }, 'Upload');
  const logoutBtn = h('button', { type: 'button', class: 'ghost', onclick: async () => {
    logoutBtn.disabled = true;
    try { await logout(); } finally { onLogout(); }
  } }, 'Log out');

  async function load({ append = false, quiet = false } = {}) {
    const id = ++loadId;
    if (!append) state.page = 1; else state.page += 1;
    if (!quiet) { state.loading = true; render(); }
    try {
      const data = await listComics({ q: state.q, status: state.status, format: state.format, sort: state.sort, order: state.order, page: state.page, limit: PAGE_SIZE });
      if (id !== loadId) return; // a newer request superseded this one
      state.items = append ? [...state.items, ...data.items] : data.items;
      state.total = data.total;
      state.limits = data.limits;
      state.error = '';
      if (!uploadDialog) {
        uploadDialog = createUploadDialog({ limits: data.limits, onUploaded: () => load() });
        root.append(uploadDialog.element);
        uploadBtn.disabled = false;
      }
    } catch (err) {
      if (id !== loadId) return;
      if (err.status === 401) return onLogout();
      state.error = err.message;
      if (append) state.page -= 1;
    }
    state.loading = false;
    render();
    schedulePoll();
  }

  async function retry(comic, button) {
    button.disabled = true;
    try {
      await rebuildCache(comic.id);
    } catch (err) {
      if (err.status === 401) return onLogout();
      state.error = err.message;
    }
    load({ quiet: true });
  }

  /** Re-fetch while anything is still in flight, but never while the tab is hidden. */
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!state.items.some((c) => ACTIVE.has(c.status))) return;
    pollTimer = setTimeout(() => {
      if (!root.isConnected) return;
      if (document.hidden || state.page > 1) return schedulePoll();
      load({ quiet: true });
    }, 5_000);
  }

  function render() {
    grid.replaceChildren(...state.items.map((c) => comicCard(c, { onRetry: retry })));
    const filtered = state.q || state.status || state.format;
    if (state.error) {
      message.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, state.error), h('button', { type: 'button', class: 'primary inline', onclick: () => load() }, 'Try again'));
    } else if (state.loading && !state.items.length) {
      message.replaceChildren(h('p', { class: 'muted', role: 'status' }, 'Loading your library…'));
    } else if (!state.items.length) {
      const nodes = filtered
        ? [h('p', { class: 'muted' }, 'No comics match these filters.')]
        : [h('h2', {}, 'Your library is empty'), h('p', { class: 'muted' }, 'Upload a CBZ, CBR or PDF to get started.'),
          h('button', { type: 'button', class: 'primary inline', disabled: !uploadDialog, onclick: () => uploadDialog?.open() }, 'Upload a comic')];
      message.replaceChildren(...nodes);
    } else message.replaceChildren();
    message.hidden = !message.childNodes.length;
    more.hidden = state.items.length >= state.total;
    count.textContent = state.items.length ? `Showing ${state.items.length} of ${state.total}` : '';
  }

  root.append(
    h('header', { class: 'bar' }, h('strong', {}, 'Kaldrix'),
      h('div', { class: 'bar-actions' }, uploadBtn, logoutBtn)),
    h('main', { class: 'library' },
      h('div', { class: 'toolbar' },
        h('div', { class: 'filter grow' }, h('label', { for: 'search' }, 'Search'), search),
        select('Sort', 'sort', [['createdAt', 'Date added'], ['title', 'Title'], ['lastRead', 'Last read']]),
        select('Status', 'status', [['', 'All'], ['ready', 'Ready'], ['queued', 'Queued'], ['processing', 'Processing'], ['failed', 'Failed']]),
        select('Type', 'format', [['', 'All'], ['cbz', 'CBZ'], ['cbr', 'CBR'], ['pdf', 'PDF']])),
      message, grid, count, more));

  render();
  load();
  return root;
}
