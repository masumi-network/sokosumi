/**
 * Pure helpers that turn a JSON job result into a short, readable summary.
 * Returns null for anything that is not a JSON object/array worth summarising,
 * so callers fall back to the markdown path.
 */

const MAX_PARSE_CHARS = 10_000_000;
const MAX_LIST_ITEMS = 500;
const MAX_COUNTS = 3;
const LONG_TEXT_CHARS = 160;
const FALLBACK_TITLE_FIELDS = 3;

const ENVELOPE_META_KEYS = [
  "status",
  "code",
  "msg",
  "message",
  "success",
  "ok",
  "error",
];
const ENVELOPE_PAYLOAD_KEYS = [
  "data",
  "result",
  "results",
  "items",
  "response",
];
const GENERIC_LIST_KEYS = new Set(ENVELOPE_PAYLOAD_KEYS);
const TITLE_KEYS = [
  "text",
  "title",
  "name",
  "headline",
  "summary",
  "description",
  "content",
];
const DATE_KEYS = [
  "createdAt",
  "created_at",
  "date",
  "publishedAt",
  "published_at",
  "timestamp",
];
const URL_KEYS = ["url", "link", "href"];

type PlainObject = Record<string, unknown>;

export interface ResultSummaryItem {
  title: string | null;
  /** Raw date value; the view formats it with the viewer's locale. */
  date: string | number | null;
  counts: { label: string; value: number }[];
  url: string | null;
}

export interface ResultSummaryField {
  key: string;
  label: string;
  value: string;
  /** Long or multi-line text; the view renders it as markdown. */
  long: boolean;
}

export type ResultSummary = {
  sizeBytes: number;
  /** Pretty-printed JSON for the raw-response disclosure. */
  pretty: string;
} & (
  | {
      kind: "list";
      label: string;
      total: number;
      items: ResultSummaryItem[];
      /** Scalar fields next to the list, so a report text is not hidden. */
      fields: ResultSummaryField[];
    }
  | { kind: "fields"; fields: ResultSummaryField[] }
);

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectArray(value: unknown): value is PlainObject[] {
  return Array.isArray(value) && value.length > 0 && value.every(isPlainObject);
}

export function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase();
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : key;
}

function pluralize(word: string): string {
  if (word.endsWith("s")) return word;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

function countLabel(key: string): string | null {
  const match = /^(.*?)(?:_count|Count)$/.exec(key);
  if (!match || !match[1]) return null;
  return pluralize(humanizeKey(match[1]).toLowerCase());
}

function unwrapEnvelope(value: unknown): { value: unknown; viaKey?: string } {
  if (!isPlainObject(value)) return { value };
  for (const key of ENVELOPE_PAYLOAD_KEYS) {
    const inner = value[key];
    if (!Array.isArray(inner) && !isPlainObject(inner)) continue;
    // Unwrap only a real envelope: every other key is status metadata.
    const onlyMeta = Object.keys(value).every(
      (other) => other === key || ENVELOPE_META_KEYS.includes(other),
    );
    return onlyMeta ? { value: inner, viaKey: key } : { value };
  }
  return { value };
}

function pickMainList(
  value: unknown,
  viaKey: string | undefined,
): { name: string; rows: PlainObject[] } | null {
  if (isObjectArray(value)) {
    return {
      name: viaKey && !GENERIC_LIST_KEYS.has(viaKey) ? viaKey : "items",
      rows: value,
    };
  }
  if (!isPlainObject(value)) return null;
  let best: { name: string; rows: PlainObject[] } | null = null;
  for (const [name, inner] of Object.entries(value)) {
    if (isObjectArray(inner) && (!best || inner.length > best.rows.length)) {
      best = { name, rows: inner };
    }
  }
  return best;
}

function firstString(row: PlainObject, keys: string[]): string | null {
  for (const key of keys) {
    const v = row[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function safeUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function summarizeRow(row: PlainObject): ResultSummaryItem {
  let date: string | number | null = null;
  for (const key of DATE_KEYS) {
    const v = row[key];
    if (typeof v === "string" && v.trim()) {
      date = v;
      break;
    }
    if (typeof v === "number" && Number.isFinite(v)) {
      date = v;
      break;
    }
  }

  const counts: ResultSummaryItem["counts"] = [];
  for (const [key, v] of Object.entries(row)) {
    if (counts.length >= MAX_COUNTS) break;
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const label = countLabel(key);
    if (label) counts.push({ label, value: v });
  }

  let title = firstString(row, TITLE_KEYS);
  const url = safeUrl(firstString(row, URL_KEYS));
  if (!title && date === null && counts.length === 0 && !url) {
    // No known keys: show the first few scalar fields instead of a blank card.
    title =
      scalarFields(row)
        .slice(0, FALLBACK_TITLE_FIELDS)
        .map((field) => `${field.label}: ${field.value}`)
        .join(" · ") || null;
  }

  return {
    title,
    date,
    counts,
    url,
  };
}

function scalarFields(value: PlainObject): ResultSummaryField[] {
  const fields: ResultSummaryField[] = [];
  for (const [key, v] of Object.entries(value)) {
    if (v === null) {
      fields.push({ key, label: humanizeKey(key), value: "-", long: false });
    } else if (
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean"
    ) {
      const text = String(v);
      fields.push({
        key,
        label: humanizeKey(key),
        value: text,
        long: text.length > LONG_TEXT_CHARS || text.includes("\n"),
      });
    }
  }
  return fields;
}

export function parseResultSummary(raw: string): ResultSummary | null {
  if (!raw || raw.length > MAX_PARSE_CHARS) return null;
  const trimmed = raw.trim();
  if (trimmed[0] !== "{" && trimmed[0] !== "[") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) && !isPlainObject(parsed)) return null;

  const base = {
    sizeBytes: new TextEncoder().encode(raw).length,
    pretty: JSON.stringify(parsed, null, 2),
  };

  const { value, viaKey } = unwrapEnvelope(parsed);
  const list = pickMainList(value, viaKey);
  if (list) {
    return {
      ...base,
      kind: "list",
      label: humanizeKey(list.name),
      total: list.rows.length,
      items: list.rows.slice(0, MAX_LIST_ITEMS).map(summarizeRow),
      fields: isPlainObject(value) ? scalarFields(value) : [],
    };
  }

  if (isPlainObject(value)) {
    const fields = scalarFields(value);
    if (fields.length > 0) return { ...base, kind: "fields", fields };
  }
  return null;
}
