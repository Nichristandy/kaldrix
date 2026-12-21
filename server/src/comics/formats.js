export const EXTENSION_FORMATS = new Map([
  ['.cbz', 'cbz'],
  ['.cbr', 'cbr'],
  ['.pdf', 'pdf'],
]);
export const FORMATS = ['cbr', 'cbz', 'pdf'];
export const STATUSES = ['uploading', 'queued', 'processing', 'ready', 'failed'];

const startsWith = (buf, bytes) => buf.length >= bytes.length && bytes.every((b, i) => buf[i] === b);

/**
 * Detect the real format from file content (never trust the extension alone).
 * Returns 'cbz' (ZIP), 'cbr' (RAR4/RAR5), 'pdf', or null.
 */
export function detectFormat(head) {
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) return 'cbz';
  if (startsWith(head, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])) return 'cbr'; // RAR 4.x
  if (startsWith(head, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])) return 'cbr'; // RAR 5
  if (head.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  return null;
}
