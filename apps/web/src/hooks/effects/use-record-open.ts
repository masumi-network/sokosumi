"use client";

import { useEffect } from "react";

import { type RecentOpen, recordOpen } from "@/hooks/use-recent-opens";

/**
 * Writes a Document, Table or file to the reader's per-user/per-workspace
 * open log in `localStorage` once the session user is known.
 */
export function useRecordOpen(
  { kind, id, name }: Omit<RecentOpen, "openedAt">,
  userId: string | undefined,
  organizationId: string | null,
): void {
  useEffect(() => {
    if (!userId) return;
    recordOpen({ kind, id, name }, { userId, organizationId });
  }, [kind, id, name, userId, organizationId]);
}
