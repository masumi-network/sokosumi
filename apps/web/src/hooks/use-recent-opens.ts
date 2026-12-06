"use client";

import { createVisitLog, type VisitLogScope } from "./visit-log";

export const RECENT_OPEN_KINDS = ["document", "table", "file"] as const;
export type RecentOpenKind = (typeof RECENT_OPEN_KINDS)[number];

/**
 * No title: Home reads it from Core with the reader's access each time, so a
 * renamed, deleted or no longer shared item never shows a stale name.
 */
export interface RecentOpen {
  kind: RecentOpenKind;
  id: string;
  /** ISO time of the last open. */
  openedAt: string;
}

function parseRecentOpen(item: unknown): RecentOpen | null {
  if (typeof item !== "object" || item === null) return null;
  const { kind, id, openedAt } = item as Record<string, unknown>;
  const knownKind = RECENT_OPEN_KINDS.find((known) => known === kind);
  if (
    !knownKind ||
    typeof id !== "string" ||
    typeof openedAt !== "string" ||
    Number.isNaN(Date.parse(openedAt))
  ) {
    return null;
  }
  return { kind: knownKind, id, openedAt };
}

/**
 * The Documents, Tables and files this reader opened, newest first, per
 * browser, user and workspace. Home's Continue list reads it; the Document,
 * Table and file pages record into it.
 */
const recentOpens = createVisitLog<RecentOpen>({
  prefix: "sokosumi.home.recent-opens.v1",
  /** Home shows five; a few more stand in for ones the reader lost. */
  cap: 8,
  parseItem: parseRecentOpen,
  keyOf: (open) => `${open.kind}:${open.id}`,
});

export const recentOpensStorageKey = recentOpens.storageKey;
export const useRecentOpens = recentOpens.useLog;

export function recordOpen(
  open: Omit<RecentOpen, "openedAt">,
  scope: VisitLogScope,
  now: Date = new Date(),
): void {
  recentOpens.record({ ...open, openedAt: now.toISOString() }, scope);
}

export function recentOpenHref({ kind, id }: RecentOpen): string {
  const path = { document: "documents", table: "tables", file: "drive/files" }[
    kind
  ];
  return `/${path}/${encodeURIComponent(id)}`;
}
