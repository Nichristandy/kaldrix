import { ProcessingError } from './errors.js';

const TIMEOUT_MS = 60_000;

/**
 * PDFs are rendered in the browser with PDF.js (MVP decision), so the server
 * only validates the file and reads the page count. PDF.js streams from disk
 * with range requests rather than loading the whole file.
 */
export async function getPdfInfo(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ url: file, isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  let timer;
  try {
    const doc = await Promise.race([
      task.promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); }),
    ]);
    const pageCount = doc.numPages;
    if (!(pageCount >= 1)) throw new ProcessingError('The PDF has no pages.');
    return { pageCount };
  } catch (err) {
    if (err instanceof ProcessingError) throw err;
    if (err?.name === 'PasswordException') throw new ProcessingError('The PDF is password-protected.');
    throw new ProcessingError('The PDF is damaged or not a valid PDF.');
  } finally {
    clearTimeout(timer);
    task.destroy().catch(() => {});
  }
}
