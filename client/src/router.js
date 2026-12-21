/** Tiny History API router: links with `data-link` navigate without a page load. */
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());

export function onNavigate(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function navigate(path, { replace = false } = {}) {
  if (path === location.pathname + location.search) return notify();
  history[replace ? 'replaceState' : 'pushState']({ internal: true }, '', path);
  notify();
}

/** Go back if the previous entry is ours, otherwise to `fallback`. */
export function goBack(fallback = '/') {
  if (history.state?.internal) history.back();
  else navigate(fallback);
}

addEventListener('popstate', notify);
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[data-link]');
  if (!a || a.origin !== location.origin) return;
  e.preventDefault();
  navigate(a.pathname + a.search);
});
