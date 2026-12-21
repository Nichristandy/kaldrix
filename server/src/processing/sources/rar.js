import fs from 'node:fs/promises';
import path from 'node:path';
import { createExtractorFromFile } from 'node-unrar-js';
import { ProcessingError } from '../errors.js';
import { planPages, rawName } from '../safety.js';

function mapError(err) {
  if (err instanceof ProcessingError) return err;
  const reason = err?.reason;
  if (reason === 'ERAR_MISSING_PASSWORD' || reason === 'ERAR_BAD_PASSWORD') {
    return new ProcessingError('The archive is password-protected.');
  }
  if (reason === 'ERAR_NO_MEMORY') return new ProcessingError('The archive needs more memory than is available.');
  return new ProcessingError('The RAR archive is damaged or uses an unsupported feature.');
}

/**
 * Open a CBR. File names are mapped to generated names via `filenameTransform`
 * before anything touches the disk, so entry names never become paths.
 * Extraction is lazy: one page is written, handed to `onPage`, then the next.
 */
export async function openRarSource(file, rawDir, limits) {
  try {
    const nameMap = new Map(); // archive name -> generated file name
    const extractor = await createExtractorFromFile({
      filepath: file,
      targetPath: rawDir,
      filenameTransform: (name) => nameMap.get(name) ?? `unexpected-${nameMap.size}.bin`,
    });
    const { arcHeader, fileHeaders } = extractor.getFileList();
    if (arcHeader.flags.headerEncrypted) throw new ProcessingError('The archive is password-protected.');
    if (arcHeader.flags.volume) throw new ProcessingError('Multi-volume archives are not supported.');

    const pages = planPages(
      [...fileHeaders].map((h) => ({
        key: h.name,
        name: h.name,
        size: h.unpSize,
        isDirectory: h.flags.directory,
        isEncrypted: h.flags.encrypted,
        isSymlink: false, // the extractor's symlink hook is a no-op; outputs are lstat-checked below
      })),
      limits,
    );
    const indexByKey = new Map();
    pages.forEach((p, i) => {
      indexByKey.set(p.key, i);
      nameMap.set(p.key, rawName(i, p.ext));
    });

    return {
      pages,
      async iterate(onPage) {
        let seen = 0;
        const { files } = extractor.extract({ files: (h) => indexByKey.has(h.name) });
        try {
          for (const file of files) {
            const index = indexByKey.get(file.fileHeader.name);
            const rawPath = path.join(rawDir, rawName(index, pages[index].ext));
            const stat = await fs.lstat(rawPath);
            if (!stat.isFile() || stat.size > limits.maxPageBytes) {
              throw new ProcessingError('The archive contains an unsafe or oversized file.');
            }
            seen++;
            await onPage({ index, rawPath, ext: pages[index].ext });
          }
        } catch (err) {
          throw mapError(err);
        }
        if (seen !== pages.length) throw new ProcessingError('The RAR archive is damaged or incomplete.');
      },
      close: () => {},
    };
  } catch (err) {
    throw mapError(err);
  }
}
