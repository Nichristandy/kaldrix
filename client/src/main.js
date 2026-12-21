import './styles/main.css';
import { getStatus, ApiError } from './services/api.js';
import { loginPage } from './pages/login.js';
import { setupPage } from './pages/setup.js';
import { libraryPage } from './pages/library.js';
import { readerPage } from './pages/reader.js';
import { navigate, onNavigate } from './router.js';
import { h } from './utils/dom.js';
import { registerServiceWorker } from './pwa.js';

const app = document.getElementById('app');
let destroyCurrent = null;

/** Swap the screen; the previous one gets to clean up (timers, listeners, object URLs). */
function render(node, destroy = null) {
  destroyCurrent?.();
  destroyCurrent = destroy;
  app.replaceChildren(node);
}

const READER_PATH = /^\/read\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Route guard: the server state decides which screen is allowed. */
async function route() {
  let status;
  try {
    status = await getStatus();
  } catch (err) {
    render(h('main', { class: 'card route-error' }, h('h1', {}, 'Kaldrix'),
      h('p', { class: 'form-error', role: 'alert' }, !navigator.onLine
        ? "You're offline. Kaldrix needs a connection to load your library and comics."
        : err instanceof ApiError ? err.message : 'Cannot reach the server.'),
      h('button', { class: 'primary', type: 'button', onclick: route }, 'Try again')));
    return;
  }

  const readerMatch = READER_PATH.exec(location.pathname);
  let target = readerMatch ? location.pathname : '/';
  if (!status.setupComplete) target = '/setup';
  else if (!status.authenticated) target = '/login';
  if (location.pathname !== target) history.replaceState({ internal: true }, '', target);
  document.body.classList.toggle('reading', target.startsWith('/read/'));

  if (target === '/setup') render(setupPage({ onDone: route }));
  else if (target === '/login') render(loginPage({ onDone: route }));
  else if (target.startsWith('/read/')) {
    const reader = readerPage({ comicId: readerMatch[1], onExit: () => navigate('/'), onAuthLost: route });
    render(reader.element, reader.destroy);
  } else render(libraryPage({ onLogout: route }));
}

onNavigate(route);
addEventListener('online', () => { if (document.querySelector('.route-error')) route(); });
route();
registerServiceWorker();
