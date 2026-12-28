import type { Prisma } from "@sokosumi/database";
import {
  containsSokoBotSensitiveMaterial,
  type RuntimeJsonValue,
  redactSokoBotSensitiveText,
  sokoBotSearchInboxInputSchema,
} from "@sokosumi/soko-bot";
import { jsonInput } from "@/helpers/prisma-json";
import { calendarMailboxReferences } from "@/lib/soko-bot/calendar-contact-links";
import { urlsIn } from "@/lib/soko-bot/citations";

// Only the inbox adapter can supply this metadata. Tool input and mail JSON
// cannot set a symbol property, even if they contain a nextPageToken field.
export const PROVIDER_INBOX_PAGE_TOKEN = Symbol("providerInboxPageToken");

const issuedCalendarCursors = new WeakMap<object, string>();

/** Remember the cursor issued for this page. A JSON copy has a different object identity. */
export function markCalendarCursor<T extends { nextCursor?: string }>(
  page: T,
): T {
  if (page.nextCursor !== undefined) {
    issuedCalendarCursors.set(page, page.nextCursor);
  }
  return page;
}

const PERSISTED_VALUE_MAX_DEPTH = 8;
/** What a tool call row keeps whole; past it only a preview. */
export const TOOL_RESULT_MAX_BYTES = 16_384;
const PERSISTED_COLLECTION_MAX_ITEMS = 100;
/** Room kept for the addresses of a result too large to store whole. */
const TRUNCATED_SOURCES_MAX_BYTES = 8_192;

/**
 * Postgres `jsonb` rejects NUL and a lone UTF-16 surrogate, so one such
 * character in a mail failed the whole tool call ("invalid input syntax for
 * type json") and a script paging that mailbox could not get past the page.
 */
function storableText(value: string): string {
  return value.replaceAll("\u0000", "").toWellFormed();
}

/**
 * Redacts secrets and bounds size before anything the model produced or
 * received is written to a durable row. Every Soko Bot persistence path shares
 * this: tool calls, projected events, and the runtime event log all store
 * values the model chose, and a tool input can carry an API key or password.
 */
export function sanitizePersistedValue(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): RuntimeJsonValue {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string")
    return redactSokoBotSensitiveText(storableText(value));
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return String(value);
  if (depth >= PERSISTED_VALUE_MAX_DEPTH || seen.has(value)) {
    return "[Truncated]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    const items: RuntimeJsonValue[] = value
      .slice(0, PERSISTED_COLLECTION_MAX_ITEMS)
      .map((item) => sanitizePersistedValue(item, depth + 1, seen));
    if (value.length > items.length) items.push("[Truncated]");
    return items;
  }

  const result: Record<string, RuntimeJsonValue> = {};
  const entries = Object.entries(value).slice(
    0,
    PERSISTED_COLLECTION_MAX_ITEMS,
  );
  for (const [key, entry] of entries) {
    if (
      key === "nextCursor" &&
      typeof entry === "string" &&
      issuedCalendarCursors.get(value) === entry
    ) {
      result[key] = storableText(entry);
      continue;
    }
    const safeKey = redactSokoBotSensitiveText(key);
    result[safeKey] = containsSokoBotSensitiveMaterial(`${key}: value`)
      ? redactSokoBotSensitiveText(`${key}: value`)
      : sanitizePersistedValue(entry, depth + 1, seen);
  }
  if (Object.keys(value).length > entries.length) result._truncated = true;
  return result;
}

/**
 * Strips NUL bytes and lone UTF-16 surrogates from every string in a JSON
 * payload so Postgres `jsonb` accepts it, without clipping arrays or truncating
 * long fields (unlike `sanitizePersistedValue`).
 */
export function storableJsonValue(
  value: unknown,
  seen = new WeakSet<object>(),
): RuntimeJsonValue {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return storableText(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => storableJsonValue(item, seen));
    seen.delete(value);
    return items;
  }
  const result: Record<string, RuntimeJsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    result[storableText(key)] = storableJsonValue(entry, seen);
  }
  seen.delete(value);
  return result;
}

/** The longest prefix of `value` within `maxBytes` of UTF-8. */
export function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(value.slice(0, middle), "utf8") <= maxBytes) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  // Back up before a split surrogate pair instead of replacing with U+FFFD.
  if (
    low > 0 &&
    low < value.length &&
    value.charCodeAt(low - 1) >= 0xd800 &&
    value.charCodeAt(low - 1) <= 0xdbff &&
    value.charCodeAt(low) >= 0xdc00 &&
    value.charCodeAt(low) <= 0xdfff
  ) {
    low -= 1;
  }
  // A cut inside a surrogate pair leaves half of it; Postgres refuses that.
  return value.slice(0, low).toWellFormed();
}

/**
 * The addresses in a result, as far as they fit. A truncated preview cuts
 * them off, and the link check reads stored results: without these a link the
 * bot's own tool returned (a long board read, a Task with many comments) was
 * dropped from its answer as unconfirmed.
 */
function truncatedSources(value: unknown): string[] {
  const sources: string[] = [];
  let bytes = 0;
  for (const url of urlsIn(value)) {
    bytes += Buffer.byteLength(url, "utf8") + 3;
    if (bytes > TRUNCATED_SOURCES_MAX_BYTES) break;
    sources.push(url);
  }
  return sources;
}

const KEPT_WHEN_TRUNCATED = ["projectId", "id", "name", "status"] as const;

// Reserve at least half the audit preview for the original event data.
function compactCalendarReferences(value: unknown) {
  let remainingBytes = TOOL_RESULT_MAX_BYTES / 2;
  const unique = new Set<string>();
  const kept = [];
  for (const ref of calendarMailboxReferences(value)) {
    const encoded = JSON.stringify(ref);
    if (unique.has(encoded)) continue;
    remainingBytes -= Buffer.byteLength(encoded, "utf8") + 1;
    if (remainingBytes < 0) break;
    unique.add(encoded);
    kept.push(ref);
  }
  return kept.length ? { calendarContactReferences: kept } : {};
}

const ELLIPSIS_BYTES = Buffer.byteLength("…", "utf8");
const STRATEGY_RECEIPT_BUDGET_BYTES = 6_400;
const STRATEGY_ID_LIST_CAP = 20;
const STRATEGY_ID_LIST_MAX_BYTES = 1_200;
const STRATEGY_VERSION_ID_MAX_BYTES = 256;
const STRATEGY_NEXT_MAX_BYTES = 1_800;
const STRATEGY_CHANGES_MAX_BYTES = 1_600;

/**
 * Shortens one receipt line to `maxBytes` UTF-8 bytes without cutting off the
 * action prefix, post identifier, or dates at the tail: trims the quoted
 * display title first, and falls back to head+tail preservation when unquoted.
 */
function compactReceiptLine(item: string, maxBytes: number): string {
  if (Buffer.byteLength(item, "utf8") <= maxBytes) return item;
  if (maxBytes <= ELLIPSIS_BYTES) return truncateUtf8(item, maxBytes);
  const open = item.indexOf('"');
  const closeBeforeMeta = open >= 0 ? item.indexOf('" (', open + 1) : -1;
  const close =
    closeBeforeMeta > open
      ? closeBeforeMeta
      : open >= 0
        ? item.lastIndexOf('"')
        : -1;
  if (open >= 0 && close > open) {
    const prefix = item.slice(0, open + 1);
    const title = item.slice(open + 1, close);
    const suffix = item.slice(close);
    const fixedBytes =
      Buffer.byteLength(prefix, "utf8") + Buffer.byteLength(suffix, "utf8");
    if (fixedBytes + ELLIPSIS_BYTES <= maxBytes) {
      const titleBudget = maxBytes - fixedBytes - ELLIPSIS_BYTES;
      const shortTitle = truncateUtf8(title, titleBudget).trimEnd();
      return `${prefix}${shortTitle}…${suffix}`;
    }
  }
  const tailBudget = Math.floor((maxBytes - ELLIPSIS_BYTES) / 2);
  const headBudget = maxBytes - ELLIPSIS_BYTES - tailBudget;
  const head = truncateUtf8(item, headBudget);
  let start = Math.max(0, item.length - tailBudget);
  let tail = item.slice(start).toWellFormed();
  while (Buffer.byteLength(tail, "utf8") > tailBudget && start < item.length) {
    start += Math.max(1, Math.ceil((item.length - start) / 4));
    tail = item.slice(start).toWellFormed();
  }
  return `${head}…${tail}`;
}

function compactStringArrayWithinBudget(
  items: unknown,
  maxBytes: number,
  itemMaxBytes = 400,
): { kept: string[]; omitted: number } {
  if (!Array.isArray(items)) return { kept: [], omitted: 0 };
  const kept: string[] = [];
  let omitted = 0;
  let bytes = 2; // "[]"
  let budgetFull = false;
  for (const item of items) {
    if (typeof item !== "string") continue;
    if (item === "[Truncated]") {
      omitted += 1;
      continue;
    }
    if (budgetFull || maxBytes < 2) {
      omitted += 1;
      continue;
    }
    const trimmed = compactReceiptLine(item, itemMaxBytes);
    const encodedBytes = Buffer.byteLength(JSON.stringify(trimmed), "utf8") + 1;
    if (bytes + encodedBytes > maxBytes) {
      budgetFull = true;
      omitted += 1;
      continue;
    }
    bytes += encodedBytes;
    kept.push(trimmed);
  }
  return { kept, omitted };
}

function compactIdArray(
  items: unknown,
  cap = STRATEGY_ID_LIST_CAP,
  maxBytes = STRATEGY_ID_LIST_MAX_BYTES,
): { ids: string[]; omitted: number } {
  if (!Array.isArray(items)) return { ids: [], omitted: 0 };
  const ids: string[] = [];
  let omitted = 0;
  let bytes = 2;
  for (const item of items) {
    if (item === "[Truncated]") {
      omitted += 1;
      continue;
    }
    const rawId =
      typeof item === "string"
        ? item
        : item && typeof item === "object" && !Array.isArray(item)
          ? (item as { id?: unknown }).id
          : undefined;
    if (typeof rawId !== "string" || rawId.length === 0) continue;
    if (ids.length >= cap) {
      omitted += 1;
      continue;
    }
    // Never slice an ID mid-string: keep whole lookup keys or omit and count.
    const encodedBytes = Buffer.byteLength(JSON.stringify(rawId), "utf8") + 1;
    if (bytes + encodedBytes > maxBytes) {
      omitted += 1;
      continue;
    }
    bytes += encodedBytes;
    ids.push(rawId);
  }
  return { ids, omitted };
}

function positiveInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function compactStrategyChanges(
  raw: unknown,
  budgetBytes: number,
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as {
    fields?: unknown;
    updates?: unknown;
    calendar?: unknown;
  };
  const compact: Record<string, unknown> = {};
  if (Array.isArray(record.fields)) {
    const fields = record.fields
      .filter((item): item is string => typeof item === "string")
      .map((item) => truncateUtf8(item, 80))
      .filter(Boolean)
      .slice(0, 25);
    if (fields.length > 0) compact.fields = fields;
  }
  if (
    record.calendar &&
    typeof record.calendar === "object" &&
    !Array.isArray(record.calendar)
  ) {
    const cal = record.calendar as Record<string, unknown>;
    if (
      typeof cal.added === "number" &&
      typeof cal.modified === "number" &&
      typeof cal.removedOrSkipped === "number"
    ) {
      compact.calendar = {
        added: cal.added,
        modified: cal.modified,
        removedOrSkipped: cal.removedOrSkipped,
      };
    }
  }
  if (
    record.updates &&
    typeof record.updates === "object" &&
    !Array.isArray(record.updates)
  ) {
    const keptUpdates: Record<string, { from: string; to: string }> = {};
    for (const [key, diff] of Object.entries(record.updates)) {
      if (!diff || typeof diff !== "object" || Array.isArray(diff)) continue;
      const entry = diff as { from?: unknown; to?: unknown };
      const from =
        typeof entry.from === "string" ? truncateUtf8(entry.from, 200) : "";
      const to =
        typeof entry.to === "string" ? truncateUtf8(entry.to, 200) : "";
      const nextUpdates = {
        ...keptUpdates,
        [truncateUtf8(key, 60)]: { from, to },
      };
      if (
        Buffer.byteLength(
          JSON.stringify({ ...compact, updates: nextUpdates }),
          "utf8",
        ) > budgetBytes
      ) {
        break;
      }
      keptUpdates[truncateUtf8(key, 60)] = { from, to };
    }
    if (Object.keys(keptUpdates).length > 0) {
      compact.updates = keptUpdates;
    }
  }
  if (Object.keys(compact).length === 0) return undefined;
  return Buffer.byteLength(JSON.stringify(compact), "utf8") <= budgetBytes
    ? compact
    : undefined;
}

/**
 * Keeps compact strategy save receipts, bounded post/entry IDs, remaining
 * counts, and continuation guidance top-level when a large `write_strategy` or
 * `save_strategy` result (for example one carrying many multi-byte
 * `outsidePlanPosts` excerpts) exceeds the 16 KB audit limit, so reply-claim
 * checks (`confirmedChanges` / `RECORDED_SAVES`) and completed-call retries
 * never lose required follow-up details.
 */
function compactStrategySaveReceipts(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const hasNotChanged =
    Array.isArray(record.postsNotChanged) && record.postsNotChanged.length > 0;
  const changedBudget = hasNotChanged
    ? Math.floor(STRATEGY_RECEIPT_BUDGET_BYTES * 0.7)
    : STRATEGY_RECEIPT_BUDGET_BYTES;
  const postsChanged = compactStringArrayWithinBudget(
    record.postsChanged,
    changedBudget,
  );
  const usedByChanged = Buffer.byteLength(
    JSON.stringify(postsChanged.kept),
    "utf8",
  );
  const postsNotChanged = compactStringArrayWithinBudget(
    record.postsNotChanged,
    Math.max(0, STRATEGY_RECEIPT_BUDGET_BYTES - usedByChanged),
  );
  const postsChangedMore =
    positiveInt(record.postsChangedMore) + postsChanged.omitted;
  const postsNotChangedMore =
    positiveInt(record.postsNotChangedMore) + postsNotChanged.omitted;

  const outsideFromList = compactIdArray(
    Array.isArray(record.outsidePlanPosts)
      ? record.outsidePlanPosts
      : record.outsidePlanPostIds,
  );
  const outsidePlanPostsMore =
    positiveInt(record.outsidePlanPostsMore) + outsideFromList.omitted;
  const clippedPosts = compactIdArray(record.clippedPostIds);
  const clippedPostIdsMore =
    positiveInt(record.clippedPostIdsMore) + clippedPosts.omitted;
  const clippedEntries = compactIdArray(record.clippedEntryIds);
  const clippedEntryIdsMore =
    positiveInt(record.clippedEntryIdsMore) + clippedEntries.omitted;

  const versionId =
    typeof record.versionId === "string" &&
    Buffer.byteLength(record.versionId, "utf8") <= STRATEGY_VERSION_ID_MAX_BYTES
      ? record.versionId
      : undefined;
  const calendarReadCall = versionId
    ? `read_calendar({ versionId: ${JSON.stringify(versionId)} })`
    : "read_calendar";

  const extraNotes: string[] = [];
  if (
    outsideFromList.ids.length > 0 &&
    Array.isArray(record.outsidePlanPosts)
  ) {
    extraNotes.push(
      outsidePlanPostsMore > 0
        ? `Full outsidePlanPosts excerpts were omitted from this stored copy; inspect outsidePlanPostIds with get_social_post and the remaining ${outsidePlanPostsMore} posts with list_social_posts.`
        : "Full outsidePlanPosts excerpts were omitted from this stored copy; inspect outsidePlanPostIds with get_social_post or list_social_posts.",
    );
  }
  if (clippedEntries.omitted > 0) {
    extraNotes.push(
      `Some clipped plan-only entry IDs were omitted from this stored copy (${clippedEntryIdsMore} remaining); call ${calendarReadCall} to inspect them.`,
    );
  }
  if (clippedPosts.omitted > 0) {
    extraNotes.push(
      `Some clipped Social post IDs were omitted from this stored copy (${clippedPostIdsMore} remaining); call list_social_posts to inspect them.`,
    );
  }
  if (postsChangedMore > 0 || postsNotChangedMore > 0) {
    extraNotes.push(
      `Additional post-change receipts were omitted from this stored copy (${postsChangedMore} changed, ${postsNotChangedMore} refused); call ${calendarReadCall} or list_social_posts to verify the rest.`,
    );
  }
  const rawNext = typeof record.next === "string" ? record.next : "";
  const extraSuffix = extraNotes.length > 0 ? ` ${extraNotes.join(" ")}` : "";
  const next =
    rawNext || extraSuffix
      ? extraSuffix
        ? `${truncateUtf8(rawNext, Math.max(0, STRATEGY_NEXT_MAX_BYTES - Buffer.byteLength(extraSuffix, "utf8"))).trimEnd()}${extraSuffix}`.trim()
        : truncateUtf8(rawNext, STRATEGY_NEXT_MAX_BYTES)
      : "";
  const strategyChanges = compactStrategyChanges(
    record.strategyChanges,
    STRATEGY_CHANGES_MAX_BYTES,
  );

  return {
    ...(typeof record.written === "boolean" ? { written: record.written } : {}),
    ...(versionId ? { versionId } : {}),
    ...(typeof record.approved === "boolean"
      ? { approved: record.approved }
      : {}),
    ...(typeof record.notApplied === "string"
      ? { notApplied: truncateUtf8(record.notApplied, 300) }
      : {}),
    ...(typeof record.upcomingPosts === "string"
      ? { upcomingPosts: truncateUtf8(record.upcomingPosts, 300) }
      : {}),
    ...(strategyChanges ? { strategyChanges } : {}),
    ...(typeof record.toOwner === "string"
      ? { toOwner: truncateUtf8(record.toOwner, 300) }
      : {}),
    ...(Array.isArray(record.postsChanged)
      ? { postsChanged: postsChanged.kept }
      : {}),
    ...(postsChangedMore > 0 ? { postsChangedMore } : {}),
    ...(postsNotChanged.kept.length > 0
      ? { postsNotChanged: postsNotChanged.kept }
      : {}),
    ...(postsNotChangedMore > 0 ? { postsNotChangedMore } : {}),
    ...(outsideFromList.ids.length > 0
      ? { outsidePlanPostIds: outsideFromList.ids }
      : {}),
    ...(outsidePlanPostsMore > 0 ? { outsidePlanPostsMore } : {}),
    ...(record.outsidePlanPostsIncomplete === true
      ? { outsidePlanPostsIncomplete: true }
      : {}),
    ...(record.calendarDetailsTruncated === true
      ? { calendarDetailsTruncated: true }
      : {}),
    ...(clippedPosts.ids.length > 0
      ? { clippedPostIds: clippedPosts.ids }
      : {}),
    ...(clippedPostIdsMore > 0 ? { clippedPostIdsMore } : {}),
    ...(clippedEntries.ids.length > 0
      ? { clippedEntryIds: clippedEntries.ids }
      : {}),
    ...(clippedEntryIdsMore > 0 ? { clippedEntryIdsMore } : {}),
    ...(next ? { next } : {}),
  };
}

export interface PersistedToolResultOptions {
  /** Pre-clip digest of the canonical input, kept on truncated audit rows. */
  canonicalInputHash?: string;
}

/**
 * The month writer's handed-back piece ids, kept whole when its receipt is
 * cut: its next call reads them to move past those pieces.
 */
function handedBackIds(value: unknown): { handedBack?: string[] } {
  const ids =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as { handedBack?: unknown }).handedBack
      : undefined;
  if (!Array.isArray(ids)) return {};
  let remainingBytes = TOOL_RESULT_MAX_BYTES / 2;
  const kept: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    remainingBytes -= Buffer.byteLength(JSON.stringify(id), "utf8") + 1;
    if (remainingBytes < 0) break;
    kept.push(id);
  }
  return { handedBack: kept };
}

/**
 * A tool input or result as stored on its row: sanitized, and at most 16 KB,
 * plus the addresses of one that had to be cut.
 */
export function persistedToolResult(
  value: object,
  capability?: string,
  options?: PersistedToolResultOptions,
): Prisma.InputJsonValue;
export function persistedToolResult(
  value: unknown,
  capability?: string,
  options?: PersistedToolResultOptions,
): Prisma.InputJsonValue | typeof Prisma.JsonNull;
export function persistedToolResult(
  value: unknown,
  capability?: string,
  options?: PersistedToolResultOptions,
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  const sanitized = sanitizePersistedValue(value);
  const cursor =
    capability === "search_inbox" &&
    value !== null &&
    typeof value === "object" &&
    PROVIDER_INBOX_PAGE_TOKEN in value
      ? value[PROVIDER_INBOX_PAGE_TOKEN]
      : undefined;
  // Keep only a cursor the next search can actually use, including when a
  // large page is stored as a preview. Null marks the last page.
  const pagination =
    cursor === null ||
    (typeof cursor === "string" &&
      sokoBotSearchInboxInputSchema.shape.pageToken.safeParse(cursor).success)
      ? { nextPageToken: cursor === null ? null : storableText(cursor) }
      : {};
  if (sanitized && typeof sanitized === "object" && !Array.isArray(sanitized))
    Object.assign(sanitized, pagination);
  const serialized = JSON.stringify(sanitized);
  if (Buffer.byteLength(serialized, "utf8") <= TOOL_RESULT_MAX_BYTES) {
    return jsonInput(sanitized);
  }
  const sources = truncatedSources(sanitized);
  // A long Social post or thread passes the cap; result cards and post links
  // still read its projectId back. A Task with a long comment thread keeps
  // its name and status, so the reply can still say what the bot read.
  const fields =
    sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
      ? Object.fromEntries(
          KEPT_WHEN_TRUNCATED.flatMap((key) => {
            const field = sanitized[key];
            return typeof field === "string"
              ? [[key, field.slice(0, 200)]]
              : [];
          }),
        )
      : {};
  const kept = {
    ...fields,
    ...pagination,
    ...(capability === "list_calendar_events" &&
      compactCalendarReferences(sanitized)),
    ...((capability === "write_strategy" || capability === "save_strategy") &&
      compactStrategySaveReceipts(sanitized)),
    ...(options?.canonicalInputHash
      ? { canonicalInputHash: options.canonicalInputHash }
      : {}),
    ...(capability === "write_month_pieces" && handedBackIds(sanitized)),
  };
  const emptyWrapper = JSON.stringify({
    truncated: true,
    ...kept,
    preview: "",
  });
  let preview = truncateUtf8(
    serialized,
    TOOL_RESULT_MAX_BYTES - Buffer.byteLength(emptyWrapper, "utf8"),
  );
  let wrapper = { truncated: true, ...kept, preview };
  while (
    preview.length > 0 &&
    Buffer.byteLength(JSON.stringify(wrapper), "utf8") > TOOL_RESULT_MAX_BYTES
  ) {
    const excess =
      Buffer.byteLength(JSON.stringify(wrapper), "utf8") -
      TOOL_RESULT_MAX_BYTES;
    preview = truncateUtf8(
      preview,
      Math.max(0, Buffer.byteLength(preview, "utf8") - excess - 1),
    );
    wrapper = { truncated: true, ...kept, preview };
  }
  return jsonInput(sources.length ? { ...wrapper, sources } : wrapper);
}
