import type { StudioProduct } from "@sokosumi/core-client";
import { isValidHttpUrl } from "@sokosumi/utils";

export const STUDIO_PRODUCT_FIELDS = [
  "name",
  "description",
  "price",
  "url",
  "imageUrl",
] as const;

export type StudioProductField = (typeof STUDIO_PRODUCT_FIELDS)[number];

/** Which Table column (by position) fills each product field. */
export type StudioProductColumns = Record<StudioProductField, number | null>;

/** Core's product field limits. */
const LIMITS = { name: 160, description: 800, price: 80, url: 2_048 };

/** Core's `publicWebsite` rule: http(s), no credentials, at most 2,048 characters. */
function isPublicWebsite(value: string) {
  if (value.length > LIMITS.url || !isValidHttpUrl(value)) return false;
  const url = URL.parse(value);
  return Boolean(url && !url.username && !url.password);
}

/** Image first, so "Image URL" is never taken as the product page. */
const GUESSES: [StudioProductField, string[], RegExp][] = [
  [
    "imageUrl",
    ["image", "photo", "image url", "photo url"],
    /image|photo|picture|img/,
  ],
  ["name", ["name", "product", "title", "product name"], /name|title|product/],
  ["description", ["description", "details"], /descr|detail|summary/],
  ["price", ["price"], /price|cost/],
  [
    "url",
    ["url", "link", "product url", "product page"],
    /url|link|page|website/,
  ],
];

export function guessProductColumns(header: string[]): StudioProductColumns {
  const names = header.map((name) => name.trim().toLowerCase());
  const used = new Set<number>();
  const columns: StudioProductColumns = {
    name: null,
    description: null,
    price: null,
    url: null,
    imageUrl: null,
  };
  for (const exact of [true, false]) {
    for (const [field, words, pattern] of GUESSES) {
      if (columns[field] !== null) continue;
      const index = names.findIndex(
        (name, position) =>
          !used.has(position) &&
          (exact ? words.includes(name) : pattern.test(name)),
      );
      if (index === -1) continue;
      columns[field] = index;
      used.add(index);
    }
  }
  return columns;
}

function cellText(value: unknown): string {
  if (Array.isArray(value)) return value.map(cellText).join(", ");
  return value == null ? "" : String(value).trim();
}

/**
 * Products from a Table's rows (header first). Rows without a name are left
 * out; a link that is not a public web address is left empty.
 */
export function productsFromTableRows(
  rows: unknown[][],
  columns: StudioProductColumns,
  newId: () => string = () => crypto.randomUUID(),
) {
  let withoutName = 0;
  let droppedLinks = 0;
  const products: StudioProduct[] = [];
  for (const row of rows.slice(1)) {
    const text = (field: StudioProductField) => {
      const index = columns[field];
      return index === null ? "" : cellText(row[index]);
    };
    const link = (field: "url" | "imageUrl") => {
      const value = text(field);
      if (!value) return null;
      if (isPublicWebsite(value)) return value;
      droppedLinks += 1;
      return null;
    };
    const name = text("name").slice(0, LIMITS.name);
    if (!name) {
      withoutName += 1;
      continue;
    }
    products.push({
      id: newId(),
      name,
      description: text("description").slice(0, LIMITS.description),
      price: text("price").slice(0, LIMITS.price),
      url: link("url"),
      imageUrl: link("imageUrl"),
    });
  }
  return { products, withoutName, droppedLinks };
}

/**
 * The incoming products a catalog would take: none that repeat a product
 * already there or earlier in the list (same page and name), then only as
 * many as fit under the limit.
 */
export function newCatalogProducts(
  incoming: StudioProduct[],
  existing: StudioProduct[],
  limit: number,
) {
  const keys = new Set(
    existing.map(({ url, name }) => JSON.stringify([url, name])),
  );
  return incoming
    .filter(({ url, name }) => {
      const key = JSON.stringify([url, name]);
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    })
    .slice(0, Math.max(0, limit - existing.length));
}
