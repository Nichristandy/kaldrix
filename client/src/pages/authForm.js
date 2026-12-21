import { h } from '../utils/dom.js';

/**
 * Shared login/setup form. Visible labels, blur-first validation, show/hide password.
 * `onSubmit(username, password)` should throw an Error with a user-facing message.
 */
export function authForm({ title, intro, submitLabel, passwordAutocomplete, minPassword = 1, onSubmit }) {
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const userInput = h('input', { id: 'username', name: 'username', type: 'text', autocomplete: 'username', required: true, autocapitalize: 'none', spellcheck: 'false' });
  const passInput = h('input', { id: 'password', name: 'password', type: 'password', autocomplete: passwordAutocomplete, required: true, minlength: minPassword });
  const userHint = h('p', { class: 'field-error', hidden: true });
  const passHint = h('p', { class: 'field-error', hidden: true });
  const toggle = h('button', {
    type: 'button', class: 'ghost', 'aria-pressed': 'false',
    onclick: () => {
      const show = passInput.type === 'password';
      passInput.type = show ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(show));
      toggle.textContent = show ? 'Hide password' : 'Show password';
    },
  }, 'Show password');
  const submit = h('button', { type: 'submit', class: 'primary' }, submitLabel);

  const show = (el, msg) => { el.textContent = msg ?? ''; el.hidden = !msg; };
  const checkUser = () => show(userHint, userInput.validity.valueMissing ? 'Enter your username.' : '');
  const checkPass = () => show(passHint, passInput.validity.valueMissing ? 'Enter your password.' : passInput.validity.tooShort ? `Use at least ${minPassword} characters.` : '');
  userInput.addEventListener('blur', checkUser);
  passInput.addEventListener('blur', checkPass);
  userInput.addEventListener('input', () => { if (!userHint.hidden) checkUser(); });
  passInput.addEventListener('input', () => { if (!passHint.hidden) checkPass(); });

  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      checkUser(); checkPass();
      show(error, '');
      if (!userInput.checkValidity() || !passInput.checkValidity()) return;
      submit.disabled = true;
      try {
        await onSubmit(userInput.value.trim(), passInput.value);
      } catch (err) {
        show(error, err.message);
        submit.disabled = false;
      }
    },
  },
  h('h1', {}, title),
  intro && h('p', { class: 'muted' }, intro),
  h('div', { class: 'field' }, h('label', { for: 'username' }, 'Username'), userInput, userHint),
  h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'), passInput, passHint, toggle),
  error, submit);

  return h('main', { class: 'card' }, form);
}
