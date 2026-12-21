const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Natural order: "page2" < "page10", case-insensitive, with a stable fallback. */
export function compareNatural(a, b) {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}
