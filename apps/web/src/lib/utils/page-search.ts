interface SearchFields {
  primary: readonly (string | null | undefined)[];
  secondary?: readonly (string | null | undefined)[];
}

/** Keep the page's own ordering within each group of equally relevant hits. */
export function rankPageItems<T>(
  items: readonly T[],
  query: string,
  fieldsFor: (item: T) => SearchFields,
): T[] {
  const words = query.trim().toLowerCase().split(/\s+/);
  if (!words[0]) return [...items];

  const primaryHits: T[] = [];
  const secondaryHits: T[] = [];
  for (const item of items) {
    const fields = fieldsFor(item);
    const primary = fields.primary.join(" ").toLowerCase();
    if (words.every((word) => primary.includes(word))) {
      primaryHits.push(item);
      continue;
    }
    const secondary = fields.secondary?.join(" ").toLowerCase() ?? "";
    if (
      words.every((word) => primary.includes(word) || secondary.includes(word))
    ) {
      secondaryHits.push(item);
    }
  }
  return primaryHits.concat(secondaryHits);
}

/**
 * While a server search for `query` is still running, narrow the rows already
 * loaded so typing answers at once. Rows keep their order, and the server's
 * answer replaces the preview once `stale` turns false.
 */
export function previewSearchHits<T>(
  items: T[],
  query: string,
  stale: boolean,
  fieldsFor: (item: T) => SearchFields,
): T[] {
  if (!stale || !query.trim()) return items;
  const hits = new Set(rankPageItems(items, query, fieldsFor));
  return items.filter((item) => hits.has(item));
}
