import path from 'node:path';

/** Resolve `relative` under `root`, refusing anything that escapes it. */
export function resolveInside(root, relative) {
  const base = path.resolve(root);
  const abs = path.resolve(base, relative);
  if (abs !== base && !abs.startsWith(base + path.sep)) {
    throw new Error('Path escapes storage root');
  }
  return abs;
}
