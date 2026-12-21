import { authForm } from './authForm.js';
import { login } from '../services/api.js';

export function loginPage({ onDone }) {
  return authForm({
    title: 'Kaldrix',
    intro: 'Sign in to your library.',
    submitLabel: 'Sign in',
    passwordAutocomplete: 'current-password',
    onSubmit: async (u, p) => { await login(u, p); onDone(); },
  });
}
