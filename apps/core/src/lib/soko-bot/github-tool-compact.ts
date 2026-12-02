import { TOOL_RESULT_MAX_CHARS } from "./tool-result-fit";

const GITHUB_SEARCH_SLUGS: ReadonlySet<string> = new Set([
  "GITHUB_FIND_PULL_REQUESTS",
  "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS",
  "GITHUB_SEARCH_COMMITS",
  "GITHUB_SEARCH_ISSUES",
]);

const GITHUB_PR_LIST_SLUG = "GITHUB_LIST_PULL_REQUESTS";

const GITHUB_PR_SEARCH_SLUGS: ReadonlySet<string> = new Set([
  "GITHUB_FIND_PULL_REQUESTS",
  "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS",
]);

const GITHUB_COMMIT_LIST_SLUG = "GITHUB_LIST_COMMITS";

const SEARCH_QUERY_ARG_KEYS = ["q", "query"] as const;

const PR_LIST_CONTAINER_KEYS = [
  "details",
  "items",
  "pull_requests",
  "data",
] as const;

const PR_SEARCH_CONTAINER_KEYS = [
  "items",
  "details",
  "data",
  "pull_requests",
] as const;

const COMMIT_LIST_CONTAINER_KEYS = [
  "details",
  "items",
  "commits",
  "data",
] as const;

const NESTED_WRAPPER_KEYS = ["details", "data"] as const;

const BODY_PREVIEW_MAX_CHARS = 200;
const COMMIT_MESSAGE_MAX_CHARS = 240;
const COMMIT_MESSAGE_SHORT_CHARS = 120;
const COMMIT_MESSAGE_MINIMAL_CHARS = 100;
const TITLE_MINIMAL_MAX_CHARS = 120;

const QUERY_SEGMENT_RE = /"(?:\\.|[^"\\])*"|[^"\s()]+/g;

const DATE_QUALIFIER_TOKEN_RE =
  /^(-?(?:merged|created|updated|closed|pushed|committer-date|author-date):)(.+)$/i;

const COMPARISON_PREFIX_RE = /^(>=|<=|>|<)?(.+)$/;

const ISO_OFFSET_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?([+-])(\d{2}):?(\d{2})$/;

type PrCompactionTier = "full" | "no_body" | "compact" | "minimal";
type CommitCompactionTier = "full" | "short_message" | "minimal";

const PR_COMPACTION_TIERS: readonly PrCompactionTier[] = [
  "full",
  "no_body",
  "compact",
  "minimal",
];

const COMMIT_COMPACTION_TIERS: readonly CommitCompactionTier[] = [
  "full",
  "short_message",
  "minimal",
];

function normalizeSlug(slug: string): string {
  return slug.trim().toUpperCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function collapseAndClip(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const collapsed = value.trim().replace(/\s+/g, " ");
  if (collapsed.length === 0) return undefined;
  if (collapsed.length <= maxChars) return collapsed;
  const cut = Math.max(0, maxChars - 3);
  return `${collapsed.slice(0, cut).toWellFormed().trimEnd()}...`;
}

function jsonLength(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0;
}

function convertOffsetTimestampToUtc(raw: string): string {
  const match = ISO_OFFSET_TIMESTAMP_RE.exec(raw);
  if (!match) return raw;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const sign = match[7];
  const offsetHour = Number(match[8]);
  const offsetMinute = Number(match[9]);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59 ||
    offsetHour < 0 ||
    offsetHour > 23 ||
    offsetMinute < 0 ||
    offsetMinute > 59
  ) {
    return raw;
  }

  // Reject impossible calendar dates (e.g. 2026-02-31) that Date.UTC silently rolls over.
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(calendarDate.getTime()) ||
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return raw;
  }

  const offsetMinutes =
    (sign === "+" ? 1 : -1) * (offsetHour * 60 + offsetMinute);
  const utcDate = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second) -
      offsetMinutes * 60_000,
  );
  if (
    Number.isNaN(utcDate.getTime()) ||
    utcDate.getUTCFullYear() < 0 ||
    utcDate.getUTCFullYear() > 9999
  ) {
    return raw;
  }

  return utcDate.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function normalizeQualifierValue(rawValue: string): string {
  if (rawValue.includes("..")) {
    const bounds = rawValue.split("..");
    if (bounds.length !== 2) return rawValue;
    return `${convertOffsetTimestampToUtc(bounds[0])}..${convertOffsetTimestampToUtc(bounds[1])}`;
  }
  const comparison = COMPARISON_PREFIX_RE.exec(rawValue);
  if (!comparison) return rawValue;
  const operator = comparison[1] ?? "";
  const candidate = comparison[2];
  return `${operator}${convertOffsetTimestampToUtc(candidate)}`;
}

function normalizeGitHubSearchQuery(query: string): string {
  return query.replace(QUERY_SEGMENT_RE, (segment) => {
    if (segment.startsWith('"')) return segment;
    const qualifier = DATE_QUALIFIER_TOKEN_RE.exec(segment);
    if (!qualifier) return segment;
    return `${qualifier[1]}${normalizeQualifierValue(qualifier[2])}`;
  });
}

/**
 * Rewrites explicit ISO-8601 `±HH:MM` / `±HHMM` offsets inside GitHub search
 * date qualifiers into UTC `Z` timestamps so Composio query encoding does not
 * turn `+` into a space. Returns a shallow copy without mutating `args`.
 */
export function normalizeGitHubSearchArgs(
  slug: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!GITHUB_SEARCH_SLUGS.has(normalizeSlug(slug))) {
    return args;
  }
  const copied: Record<string, unknown> = { ...args };
  for (const key of SEARCH_QUERY_ARG_KEYS) {
    const value = copied[key];
    if (typeof value === "string") {
      copied[key] = normalizeGitHubSearchQuery(value);
    }
  }
  return copied;
}

function isGitHubPullOrIssue(item: unknown): item is Record<string, unknown> {
  if (!isRecord(item)) return false;
  if (typeof item.number !== "number") return false;
  return (
    typeof item.title === "string" ||
    typeof item.state === "string" ||
    typeof item.html_url === "string" ||
    isRecord(item.pull_request) ||
    isRecord(item.head) ||
    isRecord(item.base)
  );
}

function extractLabels(rawLabels: unknown): string[] {
  if (!Array.isArray(rawLabels)) return [];
  const names: string[] = [];
  for (const label of rawLabels) {
    const name =
      typeof label === "string"
        ? nonEmptyString(label)
        : nonEmptyString(asRecord(label)?.name);
    if (name) names.push(name);
  }
  return names;
}

function compactPullOrIssue(item: unknown, tier: PrCompactionTier): unknown {
  if (!isGitHubPullOrIssue(item)) return item;

  const pullRequest = asRecord(item.pull_request);
  const author =
    nonEmptyString(asRecord(item.user)?.login) ?? nonEmptyString(item.author);
  const mergedAt =
    nonEmptyString(item.merged_at) ?? nonEmptyString(pullRequest?.merged_at);
  const createdAt = nonEmptyString(item.created_at);
  const updatedAt = nonEmptyString(item.updated_at);
  const closedAt = nonEmptyString(item.closed_at);
  const htmlUrl = nonEmptyString(item.html_url);
  const isPullRequest = Boolean(pullRequest) || item.isPullRequest === true;

  const compact: Record<string, unknown> = {
    number: item.number,
  };

  const rawTitle = nonEmptyString(item.title);
  if (rawTitle) {
    compact.title =
      tier === "minimal"
        ? collapseAndClip(rawTitle, TITLE_MINIMAL_MAX_CHARS)
        : rawTitle;
  }

  const state = nonEmptyString(item.state);
  if (state) compact.state = state;

  if (typeof item.draft === "boolean") {
    if (tier === "full" || tier === "no_body" || item.draft) {
      compact.draft = item.draft;
    }
  }

  if (author) compact.author = author;

  if (tier === "full" || tier === "no_body") {
    if (mergedAt) compact.merged_at = mergedAt;
    if (createdAt) compact.created_at = createdAt;
    if (updatedAt) compact.updated_at = updatedAt;
    if (closedAt) compact.closed_at = closedAt;
    if (htmlUrl) compact.html_url = htmlUrl;

    const labels = extractLabels(item.labels);
    if (labels.length > 0) compact.labels = labels;

    const base =
      nonEmptyString(asRecord(item.base)?.ref) ?? nonEmptyString(item.base);
    if (base) compact.base = base;

    const head =
      nonEmptyString(asRecord(item.head)?.ref) ?? nonEmptyString(item.head);
    if (head) compact.head = head;

    if (tier === "full") {
      const bodyPreview =
        collapseAndClip(item.body, BODY_PREVIEW_MAX_CHARS) ??
        collapseAndClip(item.bodyPreview, BODY_PREVIEW_MAX_CHARS);
      if (bodyPreview) compact.bodyPreview = bodyPreview;
    }
  } else {
    if (mergedAt) {
      compact.merged_at = mergedAt;
    } else if (closedAt) {
      compact.closed_at = closedAt;
    } else if (updatedAt) {
      compact.updated_at = updatedAt;
    } else if (createdAt) {
      compact.created_at = createdAt;
    }
    if (tier === "compact" && htmlUrl) {
      compact.html_url = htmlUrl;
    }
  }

  if (isPullRequest) compact.isPullRequest = true;

  return compact;
}

function isGitHubCommit(item: unknown): item is Record<string, unknown> {
  if (!isRecord(item)) return false;
  if (!nonEmptyString(item.sha)) return false;
  return (
    isRecord(item.commit) ||
    typeof item.message === "string" ||
    typeof item.html_url === "string"
  );
}

function compactCommit(item: unknown, tier: CommitCompactionTier): unknown {
  if (!isGitHubCommit(item)) return item;

  const commit = asRecord(item.commit);
  const commitAuthor = asRecord(commit?.author);
  const commitCommitter = asRecord(commit?.committer);

  const maxMessageChars =
    tier === "full"
      ? COMMIT_MESSAGE_MAX_CHARS
      : tier === "short_message"
        ? COMMIT_MESSAGE_SHORT_CHARS
        : COMMIT_MESSAGE_MINIMAL_CHARS;

  const compact: Record<string, unknown> = {
    sha: nonEmptyString(item.sha),
  };

  const message =
    collapseAndClip(commit?.message, maxMessageChars) ??
    collapseAndClip(item.message, maxMessageChars);
  if (message) compact.message = message;

  const author =
    nonEmptyString(asRecord(item.author)?.login) ??
    nonEmptyString(commitAuthor?.name) ??
    nonEmptyString(item.author);
  if (author) compact.author = author;

  const date =
    nonEmptyString(commitAuthor?.date) ??
    nonEmptyString(commitCommitter?.date) ??
    nonEmptyString(item.date);
  if (date) compact.date = date;

  if (tier !== "minimal") {
    const htmlUrl = nonEmptyString(item.html_url);
    if (htmlUrl) compact.html_url = htmlUrl;
  }

  return compact;
}

function compactRecordContainer(
  record: Record<string, unknown>,
  arrayKeys: readonly string[],
  compactItem: (item: unknown) => unknown,
  allowNestedWrapper: boolean,
): { value: Record<string, unknown>; matched: boolean } {
  let matched = false;
  let copied: Record<string, unknown> | null = null;

  for (const key of arrayKeys) {
    const candidate = record[key];
    if (Array.isArray(candidate)) {
      if (!copied) copied = { ...record };
      copied[key] = candidate.map(compactItem);
      matched = true;
    }
  }

  if (!matched && allowNestedWrapper) {
    for (const wrapperKey of NESTED_WRAPPER_KEYS) {
      const nested = asRecord(record[wrapperKey]);
      if (!nested) continue;
      const inner = compactRecordContainer(
        nested,
        arrayKeys,
        compactItem,
        false,
      );
      if (inner.matched) {
        if (!copied) copied = { ...record };
        copied[wrapperKey] = inner.value;
        matched = true;
      }
    }
  }

  return { value: copied ?? record, matched };
}

function compactWithTiers<TTier>(
  data: unknown,
  arrayKeys: readonly string[],
  tiers: readonly TTier[],
  compactItem: (item: unknown, tier: TTier) => unknown,
): unknown {
  let lastCandidate = data;
  for (const tier of tiers) {
    if (Array.isArray(data)) {
      const candidate = data.map((item) => compactItem(item, tier));
      lastCandidate = candidate;
      if (jsonLength(candidate) <= TOOL_RESULT_MAX_CHARS) return candidate;
      continue;
    }
    if (!isRecord(data)) return data;
    const { value, matched } = compactRecordContainer(
      data,
      arrayKeys,
      (item) => compactItem(item, tier),
      true,
    );
    if (!matched) return data;
    lastCandidate = value;
    if (jsonLength(value) <= TOOL_RESULT_MAX_CHARS) return value;
  }
  return lastCandidate;
}

/**
 * Strips high-volume GitHub REST metadata from list/search tool responses so
 * large PR and commit pages stay within `TOOL_RESULT_MAX_CHARS` without dropping
 * records. Single-PR reads (`GITHUB_GET_A_PULL_REQUEST`) and unrelated tools
 * are returned untouched.
 */
export function compactGitHubToolResult(
  slug: string,
  data: unknown[],
): unknown[];
export function compactGitHubToolResult(
  slug: string,
  data: Record<string, unknown>,
): Record<string, unknown>;
export function compactGitHubToolResult(slug: string, data: unknown): unknown;
export function compactGitHubToolResult(slug: string, data: unknown): unknown {
  const normalized = normalizeSlug(slug);
  if (normalized === GITHUB_PR_LIST_SLUG) {
    return compactWithTiers(
      data,
      PR_LIST_CONTAINER_KEYS,
      PR_COMPACTION_TIERS,
      compactPullOrIssue,
    );
  }
  if (GITHUB_PR_SEARCH_SLUGS.has(normalized)) {
    return compactWithTiers(
      data,
      PR_SEARCH_CONTAINER_KEYS,
      PR_COMPACTION_TIERS,
      compactPullOrIssue,
    );
  }
  if (normalized === GITHUB_COMMIT_LIST_SLUG) {
    return compactWithTiers(
      data,
      COMMIT_LIST_CONTAINER_KEYS,
      COMMIT_COMPACTION_TIERS,
      compactCommit,
    );
  }
  return data;
}
