import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";

import type { AwayStretch } from "@/lib/types/coworker";

/**
 * Members on leave, by account, from Calendar `leave` entries of one day.
 * Overlapping leave (a holiday and a sick day) joins into the widest stretch.
 */
export function awayByUser(
  entries: readonly WorkspaceCalendarEntry[],
): Map<string, AwayStretch> {
  const away = new Map<string, AwayStretch>();
  for (const entry of entries) {
    if (entry.kind !== "companyLeave" || !entry.userId) continue;
    const seen = away.get(entry.userId);
    away.set(entry.userId, {
      from: seen && seen.from < entry.from ? seen.from : entry.from,
      to: seen && seen.to > entry.to ? seen.to : entry.to,
    });
  }
  return away;
}

/** Marks member options with the leave they are on. */
export function withAway<T extends { id: string; kind?: string }>(
  options: T[],
  away: ReadonlyMap<string, AwayStretch>,
): (T & { away?: AwayStretch })[] {
  return options.map((option) => {
    const stretch = option.kind === "user" ? away.get(option.id) : undefined;
    return stretch ? { ...option, away: stretch } : option;
  });
}
