import { h } from '../utils/dom.js';
import { uploadComic } from '../services/api.js';
import { formatBytes } from '../utils/format.js';

/**
 * Modal upload dialog: drag-and-drop on desktop, file picker on mobile.
 * Upload progress is real; processing progress is not measurable, so it is
 * only described as "queued".
 */
export function createUploadDialog({ limits, onUploaded }) {
  const accept = limits.extensions.join(',');
  let controller = null;
  let lastFile = null;

  const status = h('p', { class: 'muted', role: 'status' });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const bar = h('progress', { max: '100', value: '0', hidden: true, 'aria-label': 'Upload progress' });
  const retry = h('button', { type: 'button', class: 'primary', hidden: true, onclick: () => start(lastFile) }, 'Retry upload');
  const input = h('input', { type: 'file', accept, hidden: true, onchange: () => input.files[0] && start(input.files[0]) });
  const pick = h('button', { type: 'button', class: 'primary', onclick: () => input.click() }, 'Choose file');
  const drop = h('div', { class: 'dropzone' },
    h('p', {}, 'Drag a comic here, or choose a file.'),
    h('p', { class: 'muted' }, `Accepted: CBZ, CBR, PDF · up to ${formatBytes(limits.maxUploadBytes)}`),
    pick, input);
  const close = h('button', { type: 'button', class: 'ghost', onclick: () => dialog.close() }, 'Close');
  const dialog = h('dialog', { class: 'dialog', 'aria-labelledby': 'upload-title' },
    h('h2', { id: 'upload-title' }, 'Upload a comic'), drop, bar, status, error, retry, close);

  const setBusy = (busy) => { pick.disabled = busy; input.disabled = busy; };
  const show = (el, text) => { el.textContent = text ?? ''; el.hidden = !text; };

  async function start(file) {
    lastFile = file;
    show(error, ''); retry.hidden = true;
    const ext = `.${file.name.split('.').pop().toLowerCase()}`;
    if (!limits.extensions.includes(ext)) return show(error, 'Only CBZ, CBR and PDF files are supported.');
    if (file.size > limits.maxUploadBytes) return show(error, `That file is ${formatBytes(file.size)}; the limit is ${formatBytes(limits.maxUploadBytes)}.`);

    setBusy(true);
    bar.hidden = false; bar.value = 0;
    show(status, `Uploading ${file.name}…`);
    controller = new AbortController();
    try {
      const comic = await uploadComic(file, { signal: controller.signal, onProgress: (f) => { bar.value = Math.round(f * 100); } });
      bar.hidden = true;
      show(status, `"${comic.title}" uploaded. It is queued for processing.`);
      onUploaded(comic);
    } catch (err) {
      bar.hidden = true; show(status, '');
      show(error, err.message);
      // Retrying only helps for dropped connections and server errors, not for rejected files.
      retry.hidden = err.code === 'ABORTED' || !(err.code === 'NETWORK' || err.status >= 500);
    } finally {
      setBusy(false); controller = null; input.value = '';
    }
  }

  for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add('over'); });
  for (const type of ['dragleave', 'drop']) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.remove('over'); });
  drop.addEventListener('drop', (e) => { const f = e.dataTransfer?.files?.[0]; if (f && !pick.disabled) start(f); });
  dialog.addEventListener('close', () => { controller?.abort(); show(status, ''); show(error, ''); bar.hidden = true; retry.hidden = true; });

  return { element: dialog, open: () => dialog.showModal() };
}
