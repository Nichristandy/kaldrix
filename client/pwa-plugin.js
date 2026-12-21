import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Pull every built asset URL out of the entry HTML (scripts, styles, preloads). */
export function assetsFromHtml(html) {
  const urls = new Set();
  for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) urls.add(m[1]);
  return [...urls].sort();
}

/** Fill the service worker's markers: a version tied to the build and the precache list. */
export function injectServiceWorker(source, html) {
  const assets = assetsFromHtml(html);
  const version = crypto.createHash('sha256').update(assets.join('\n')).update(source).digest('hex').slice(0, 10);
  if (!source.includes("/*VERSION*/ 'dev'") || !source.includes('/*PRECACHE*/ []')) {
    throw new Error('service-worker.js is missing its VERSION/PRECACHE markers');
  }
  return {
    version,
    assets,
    code: source
      .replace("/*VERSION*/ 'dev'", `'${version}'`)
      .replace('/*PRECACHE*/ []', JSON.stringify(assets)),
  };
}

/** Vite plugin: after the build, precache exactly the files the entry page loads. */
export function pwaPlugin() {
  let outDir;
  return {
    name: 'kaldrix-pwa',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, 'service-worker.js');
      const { code } = injectServiceWorker(fs.readFileSync(swPath, 'utf8'), fs.readFileSync(path.join(outDir, 'index.html'), 'utf8'));
      fs.writeFileSync(swPath, code);
    },
  };
}
