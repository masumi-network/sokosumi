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

/**
 * Every heavy overview slice omitted by `/shell` polls until its revision
 * changes (`calendarRevision`, `updatesRevision`, or `brandBrainUpdatedAt`).
 */
const HELD_KEYS = [
  ...MONTH_KEYS,
  "strategyShort",
  "strategyCalendarIncomplete",
  "strategyVersions",
  "updates",
  "brandBrain",
  "brandMedia",
  "upNext",
  "production",
] as const;

type Month = Pick<CmoOverview, (typeof MONTH_KEYS)[number]>;
type HeldSlices = Pick<CmoOverview, (typeof HELD_KEYS)[number]>;

/**
 * The overview as the poll sends it: heavy slices are left out while the page
 * holds the revisions `monthRevision` / `updatesRevision` name. Without a
 * revision the page holds no month it can name, and its next poll asks for it.
 */
export type PolledOverview = Omit<CmoOverview, keyof HeldSlices> &
  Partial<HeldSlices> & {
    monthRevision?: string;
    updatesRevision?: string;
  };

/**
 * What the app's page opens without and reads in parts after its first frame:
 * the month from `/calendar`, Cuso's reports from `/updates` and the Brand
 * Brain, with the revisions the next poll names.
 */
export type MonthParts = Omit<HeldSlices, "brandMedia"> &
  Pick<CmoOverview, "strategyVersion" | "brandBrainUpdatedAt"> & {
    calendarRevision: string;
    monthRevision: string;
    updatesRevision: string;
  };

/**
 * Stands in for the parts until they are in. Nothing reads these as Cuso's
 * month: the app shows the parts' loading state in their place.
 */
export const NO_PARTS: HeldSlices = {
  strategy: null,
  approvedStrategy: null,
  strategyShort: null,
  strategyCalendarIncomplete: false,
  strategyVersions: [],
  media: [],
  postRevisions: {},
  updates: [],
  brandBrain: null,
  brandMedia: null,
  upNext: [],
  production: {
    state: "waiting",
    ready: 0,
    total: 0,
    written: 0,
    pictured: 0,
    needPictures: 0,
    finishedAt: null,
    pillars: null,
    level: "steady",
    beyondPlan: [],
    withoutPicture: [],
    retryAt: null,
    writerFailed: false,
    floor: null,
  },
};

function monthOf(overview: Month): Month {
  return Object.fromEntries(
    MONTH_KEYS.map((key) => [key, overview[key]]),
  ) as Month;
}

function heldOf(overview: CmoOverview): HeldSlices {
  return Object.fromEntries(
    HELD_KEYS.map((key) => [key, overview[key]]),
  ) as HeldSlices;
}

/**
 * A short name for the month's content: prefers Core's server-computed
 * `calendarRevision` (avoiding JSON.stringify + SHA-256 over the full month),
 * falling back to a SHA-256 hash when absent.
 */
export async function monthRevision(
  overview: Month & { calendarRevision?: string },
): Promise<string> {
  if (overview.calendarRevision) return overview.calendarRevision;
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

/** The whole overview: a poll's slices where it sent them, else the held ones. */
export function withHeldMonth(
  polled: PolledOverview,
  held: CmoOverview,
): CmoOverview {
  return { ...heldOf(held), ...polled };
}
