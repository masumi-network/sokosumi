import type { CmoOverview } from "@sokosumi/core-client";

/**
 * The parts of the overview that grow with the month: the plans with their
 * calendars, each piece's picture or video and each post's revision. An
 * 882-post month is about 1.4 MB of them, so the app's poll sends them only
 * when they changed.
 */
const MONTH_KEYS = [
  "strategy",
  "approvedStrategy",
  "media",
  "postRevisions",
] as const;

type Month = Pick<CmoOverview, (typeof MONTH_KEYS)[number]>;

/**
 * The overview as the poll sends it: the month is left out while the page
 * holds the one `monthRevision` names. Without a revision the page holds no
 * month it can name, and its next poll asks for the whole one.
 */
export type PolledOverview = Omit<CmoOverview, keyof Month> &
  Partial<Month> & { monthRevision?: string };

function monthOf(overview: Month): Month {
  return Object.fromEntries(
    MONTH_KEYS.map((key) => [key, overview[key]]),
  ) as Month;
}

/** A short name for the month's content: equal months, equal names. */
export async function monthRevision(overview: Month): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(monthOf(overview)));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Leaves the month out when the page already holds the `known` one. */
export async function withoutHeldMonth(
  overview: CmoOverview,
  known: string | undefined,
): Promise<PolledOverview> {
  const revision = await monthRevision(overview);
  if (revision !== known) return { ...overview, monthRevision: revision };
  const rest: PolledOverview = { ...overview, monthRevision: revision };
  for (const key of MONTH_KEYS) delete rest[key];
  return rest;
}

/** The whole overview: a poll's month where it sent one, else the held one. */
export function withHeldMonth(
  polled: PolledOverview,
  held: CmoOverview,
): CmoOverview {
  return { ...monthOf(held), ...polled };
}
