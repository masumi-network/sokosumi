"use client";

import { useRecordOpen } from "@/hooks/effects/use-record-open";
import type { RecentOpen } from "@/hooks/use-recent-opens";

/**
 * Writes this Document, Table or file to the reader's open log, which is how
 * Home's Continue list knows what they were working on. Renders nothing.
 */
export function RecordOpen({
  userId,
  organizationId,
  ...open
}: Omit<RecentOpen, "openedAt"> & {
  userId: string | undefined;
  organizationId: string | null;
}) {
  useRecordOpen(open, userId, organizationId);
  return null;
}
