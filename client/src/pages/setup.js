import { authForm } from './authForm.js';
import { setup } from '../services/api.js';

export function setupPage({ onDone }) {
  return authForm({
    title: 'Create your account',
    intro: 'This is the one-time owner account for Kaldrix. It cannot be created again later.',
    submitLabel: 'Create account',
    passwordAutocomplete: 'new-password',
    minPassword: 12,
    onSubmit: async (u, p) => { await setup(u, p); onDone(); },
  });
}
