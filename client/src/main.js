import './styles/main.css';
import { getStatus, ApiError } from './services/api.js';
import { loginPage } from './pages/login.js';
import { setupPage } from './pages/setup.js';
import { libraryPage } from './pages/library.js';
import { h } from './utils/dom.js';

const app = document.getElementById('app');
const render = (node) => app.replaceChildren(node);

/** Route guard: the server state decides which screen is allowed. */
async function route() {
  let status;
  try {
    status = await getStatus();
  } catch (err) {
    render(h('main', { class: 'card' }, h('h1', {}, 'Kaldrix'),
      h('p', { class: 'form-error', role: 'alert' }, err instanceof ApiError ? err.message : 'Cannot reach the server.'),
      h('button', { class: 'primary', type: 'button', onclick: route }, 'Try again')));
    return;
  }

  let target = '/';
  if (!status.setupComplete) target = '/setup';
  else if (!status.authenticated) target = '/login';
  if (location.pathname !== target) history.replaceState(null, '', target);

  if (target === '/setup') render(setupPage({ onDone: route }));
  else if (target === '/login') render(loginPage({ onDone: route }));
  else render(libraryPage({ onLogout: route }));
}

addEventListener('popstate', route);
route();
