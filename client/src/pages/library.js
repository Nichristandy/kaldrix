import { h } from '../utils/dom.js';
import { logout } from '../services/api.js';

/** Placeholder until the library lands in Phase 2. */
export function libraryPage({ onLogout }) {
  const btn = h('button', { type: 'button', class: 'ghost', onclick: async () => {
    btn.disabled = true;
    try { await logout(); } finally { onLogout(); }
  } }, 'Log out');
  return h('div', {},
    h('header', { class: 'bar' }, h('strong', {}, 'Kaldrix'), btn),
    h('main', { class: 'empty' }, h('h1', {}, 'Your library'), h('p', { class: 'muted' }, 'Upload and reading arrive in the next phases.')));
}
