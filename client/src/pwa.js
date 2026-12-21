import { h } from './utils/dom.js';

const UPDATE_CHECK_MS = 60 * 60 * 1000;

/** Small, non-blocking banner: the user picks when to switch to the new version. */
function showUpdateBanner(worker) {
  if (document.getElementById('update-banner')) return;
  const banner = h('div', { id: 'update-banner', class: 'update-banner', role: 'status' },
    h('span', {}, 'A new version of Kaldrix is available.'),
    h('button', { type: 'button', class: 'rbtn', onclick: () => { banner.querySelector('button').disabled = true; worker.postMessage({ type: 'SKIP_WAITING' }); } }, 'Refresh'),
    h('button', { type: 'button', class: 'rbtn ghost', 'aria-label': 'Dismiss', onclick: () => banner.remove() }, 'Later'));
  document.body.append(banner);
}

/** Register the service worker in production builds only (never in `npm run dev`). */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });

  addEventListener('load', async () => {
    let registration;
    try {
      registration = await navigator.serviceWorker.register('/service-worker.js', { scope: '/' });
    } catch {
      return; // the app works fine without it
    }
    const watch = (worker) => worker.addEventListener('statechange', () => {
      // "installed" while a controller exists means an update is waiting (not the first install).
      if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(worker);
    });
    if (registration.waiting && navigator.serviceWorker.controller) showUpdateBanner(registration.waiting);
    if (registration.installing) watch(registration.installing);
    registration.addEventListener('updatefound', () => registration.installing && watch(registration.installing));

    const check = () => registration.update().catch(() => {});
    setInterval(check, UPDATE_CHECK_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  });
}
