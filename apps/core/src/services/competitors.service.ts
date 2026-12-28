import type { Prisma } from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import { instagramHandle } from "@/lib/competitors/instagram";
import { discoverCompetitorFromHomepage } from "@/lib/competitors/page-read";
import prisma from "@/lib/db/prisma";
import { trySyncCompetitorTrendSources } from "@/services/trend-watchlist.service";

/**
 * The competitors a Project watches: the list members keep, and whether the
 * weekly check is on. Any Project can watch competitors; CMO fills a Cuso's
 * list from his Brand Brain on top (`cmo-competitors.service`).
 */

/** How many competitors a Project watches at once. */
export const MAX_TRACKED_COMPETITORS = 5;

export const TRACKED_COMPETITOR_SELECT = {
  id: true,
  memberEditedAt: true,
  createdAt: true,
  projectId: true,
  name: true,
  websiteUrl: true,
  pricingUrl: true,
  instagramHandle: true,
  facebookHandle: true,
  source: true,
} as const satisfies Prisma.TrackedCompetitorSelect;

export type TrackedCompetitorRow = Prisma.TrackedCompetitorGetPayload<{
  select: typeof TRACKED_COMPETITOR_SELECT;
}>;

/** One row per competitor, however its name is spelled: "Cal.com" and "cal com". */
export function competitorNameKey(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The competitors a Project watches now, in the order they were added. */
export function listTrackedCompetitors(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<TrackedCompetitorRow[]> {
  return db.trackedCompetitor.findMany({
    where: { projectId, removedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: TRACKED_COMPETITOR_SELECT,
  });
}

/**
 * Holds the Project's competitor list while a write checks and changes it,
 * so two writes never take the list past the cap or share a name, and two
 * runs never both start a check.
 */
export async function lockCompetitors(
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${projectId}::uuid FOR NO KEY UPDATE`;
}

/** A write that lost a name race to another: the same answer as the check. */
export async function inLockedCompetitorList(
  projectId: string,
  write: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await lockCompetitors(tx, projectId);
      await write(tx);
    });
  } catch (error) {
    if (isPrismaUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}

function nameTaken() {
  return conflict("You already track this competitor", {
    kind: CORE_API_ERROR_KINDS.COMPETITOR_NAME_TAKEN,
  });
}

/** Refuses a write that would take the list past the cap. */
async function requireRoom(tx: Prisma.TransactionClient, projectId: string) {
  const live = await tx.trackedCompetitor.count({
    where: { projectId, removedAt: null },
  });
  if (live >= MAX_TRACKED_COMPETITORS)
    throw conflict(
      `You can track ${MAX_TRACKED_COMPETITORS} competitors. Remove one first.`,
      { kind: CORE_API_ERROR_KINDS.COMPETITOR_LIMIT_REACHED },
    );
}

/** What a member may set on a competitor; null clears a field. */
export interface TrackedCompetitorInput {
  name?: string;
  websiteUrl?: string | null;
  pricingUrl?: string | null;
  instagramHandle?: string | null;
  facebookHandle?: string | null;
}

function webAddress(value: string | null | undefined, field: string) {
  if (value === undefined) return undefined;
  if (value === null || !value.trim()) return null;
  const url = URL.parse(
    /^https?:\/\//i.test(value.trim())
      ? value.trim()
      : `https://${value.trim()}`,
  );
  if (!url || !url.hostname.includes("."))
    throw unprocessableEntity(`${field} is not a web address`);
  return url.href;
}

/** "@Acme", a facebook.com address or a bare Page name, as the handle. */
export function facebookHandle(value: string): string | null {
  const trimmed = value.trim();
  const fromUrl = /(?:facebook|fb)\.com\/([^/?#]+)/i.exec(trimmed)?.[1];
  const handle = (fromUrl ?? trimmed).replace(/^@/, "");
  return /^[a-z0-9.-]{2,80}$/i.test(handle) ? handle.toLowerCase() : null;
}

function handle(
  value: string | null | undefined,
  read: (value: string) => string | null,
  network: string,
) {
  if (value === undefined) return undefined;
  if (value === null || !value.trim()) return null;
  const parsed = read(value);
  if (!parsed) throw unprocessableEntity(`That is not ${network} account`);
  return parsed;
}

function memberFields(input: TrackedCompetitorInput) {
  const websiteUrl = webAddress(input.websiteUrl, "The website");
  const pricingUrl = webAddress(input.pricingUrl, "The pricing page");
  const instagram = handle(
    input.instagramHandle,
    instagramHandle,
    "an Instagram",
  );
  const facebook = handle(input.facebookHandle, facebookHandle, "a Facebook");
  return {
    ...(websiteUrl !== undefined ? { websiteUrl } : {}),
    ...(pricingUrl !== undefined ? { pricingUrl } : {}),
    ...(instagram !== undefined ? { instagramHandle: instagram } : {}),
    ...(facebook !== undefined ? { facebookHandle: facebook } : {}),
  };
}

/** The row holding a name: refused while tracked, returned when removed. */
async function requireFreeName(
  tx: Prisma.TransactionClient,
  projectId: string,
  nameKey: string,
): Promise<{ id: string } | null> {
  const taken = await tx.trackedCompetitor.findUnique({
    where: { projectId_nameKey: { projectId, nameKey } },
    select: { id: true, removedAt: true },
  });
  if (taken && !taken.removedAt) throw nameTaken();
  return taken;
}

/**
 * A member adds a competitor. One the member removed before comes back as
 * the same row, so its earlier signals stay with it. One picked from the
 * suggestions (`suggested`) keeps its empty fields open for the weekly check
 * to fill from its homepage.
 */
export async function addTrackedCompetitor(
  projectId: string,
  input: TrackedCompetitorInput & { name: string; suggested?: boolean },
): Promise<void> {
  const name = input.name.trim();
  const nameKey = competitorNameKey(name);
  if (!nameKey) throw unprocessableEntity("Give the competitor a name");
  const fields = memberFields(input);
  let competitorId = "";
  await inLockedCompetitorList(projectId, async (tx) => {
    await requireRoom(tx, projectId);
    const removed = await requireFreeName(tx, projectId, nameKey);
    const data = {
      name,
      ...fields,
      // A picked suggestion is nobody's typing: the check may still fill it.
      memberEditedAt: input.suggested ? null : new Date(),
      removedAt: null,
    };
    if (removed) {
      await tx.trackedCompetitor.update({ where: { id: removed.id }, data });
      competitorId = removed.id;
    } else {
      const created = await tx.trackedCompetitor.create({
        data: { projectId, nameKey, source: "MEMBER", ...data },
        select: { id: true },
      });
      competitorId = created.id;
    }
  });
  if (competitorId && fields.websiteUrl) {
    await fillEmptyCompetitorFieldsFromHomepage(
      competitorId,
      fields.websiteUrl,
      fields,
    );
  }
  if (competitorId) {
    await trySyncCompetitorTrendSources(projectId, competitorId);
  }
}

/**
 * Populates pricing page and social accounts from a newly added competitor's
 * homepage into any columns left blank, without overwriting member-typed values.
 */
async function fillEmptyCompetitorFieldsFromHomepage(
  competitorId: string,
  websiteUrl: string,
  submitted: ReturnType<typeof memberFields>,
): Promise<void> {
  const discovered = await discoverCompetitorFromHomepage(websiteUrl);
  const candidateData = {
    ...(!submitted.pricingUrl && discovered.pricingUrl
      ? { pricingUrl: discovered.pricingUrl }
      : {}),
    ...(!submitted.instagramHandle && discovered.instagramHandle
      ? { instagramHandle: discovered.instagramHandle }
      : {}),
    ...(!submitted.facebookHandle && discovered.facebookHandle
      ? { facebookHandle: discovered.facebookHandle }
      : {}),
    ...(discovered.tiktokHandle
      ? { tiktokHandle: discovered.tiktokHandle }
      : {}),
    ...(discovered.xHandle ? { xHandle: discovered.xHandle } : {}),
    ...(discovered.linkedinHandle
      ? { linkedinHandle: discovered.linkedinHandle }
      : {}),
    ...(discovered.youtubeHandle
      ? { youtubeHandle: discovered.youtubeHandle }
      : {}),
  };
  if (Object.keys(candidateData).length === 0) return;

  const current = await prisma.trackedCompetitor.findUnique({
    where: { id: competitorId },
    select: {
      removedAt: true,
      pricingUrl: true,
      instagramHandle: true,
      facebookHandle: true,
      tiktokHandle: true,
      xHandle: true,
      linkedinHandle: true,
      youtubeHandle: true,
    },
  });
  if (!current || current.removedAt !== null) return;
  const data = {
    ...(!current.pricingUrl && candidateData.pricingUrl
      ? { pricingUrl: candidateData.pricingUrl }
      : {}),
    ...(!current.instagramHandle && candidateData.instagramHandle
      ? { instagramHandle: candidateData.instagramHandle }
      : {}),
    ...(!current.facebookHandle && candidateData.facebookHandle
      ? { facebookHandle: candidateData.facebookHandle }
      : {}),
    ...(!current.tiktokHandle && candidateData.tiktokHandle
      ? { tiktokHandle: candidateData.tiktokHandle }
      : {}),
    ...(!current.xHandle && candidateData.xHandle
      ? { xHandle: candidateData.xHandle }
      : {}),
    ...(!current.linkedinHandle && candidateData.linkedinHandle
      ? { linkedinHandle: candidateData.linkedinHandle }
      : {}),
    ...(!current.youtubeHandle && candidateData.youtubeHandle
      ? { youtubeHandle: candidateData.youtubeHandle }
      : {}),
  };
  if (Object.keys(data).length === 0) return;
  await prisma.trackedCompetitor.updateMany({
    where: { id: competitorId, removedAt: null },
    data,
  });
}

async function requireTracked(
  tx: Prisma.TransactionClient,
  projectId: string,
  id: string,
) {
  const competitor = await tx.trackedCompetitor.findFirst({
    where: { id, projectId, removedAt: null },
    select: { id: true, nameKey: true },
  });
  if (!competitor) throw notFound("Competitor not found");
  return competitor;
}

/** A member changes a competitor; from then on research leaves it alone. */
export async function updateTrackedCompetitor(
  projectId: string,
  id: string,
  input: TrackedCompetitorInput,
): Promise<void> {
  const name = input.name?.trim();
  const nameKey = name === undefined ? undefined : competitorNameKey(name);
  if (nameKey === "") throw unprocessableEntity("Give the competitor a name");
  const fields = memberFields(input);
  await inLockedCompetitorList(projectId, async (tx) => {
    const competitor = await requireTracked(tx, projectId, id);
    if (nameKey && nameKey !== competitor.nameKey) {
      const removed = await requireFreeName(tx, projectId, nameKey);
      // A removed row gives up the name and keeps its signals.
      if (removed)
        await tx.trackedCompetitor.update({
          where: { id: removed.id },
          data: { nameKey: `${nameKey}~${removed.id}` },
        });
    }
    await tx.trackedCompetitor.update({
      where: { id },
      data: {
        ...(name && nameKey ? { name, nameKey } : {}),
        ...fields,
        memberEditedAt: new Date(),
      },
    });
  });
  await trySyncCompetitorTrendSources(projectId, id);
}

/**
 * A member stops tracking a competitor; research does not add it back. The
 * answer is this removal's number, counted under the list lock, which names
 * it for `restoreTrackedCompetitor`. Whether a member touched it stays as it
 * was, for an Undo to keep.
 */
export async function removeTrackedCompetitor(
  projectId: string,
  id: string,
): Promise<number> {
  let removal = 0;
  await inLockedCompetitorList(projectId, async (tx) => {
    await requireTracked(tx, projectId, id);
    ({ removals: removal } = await tx.trackedCompetitor.update({
      where: { id },
      data: { removedAt: new Date(), removals: { increment: 1 } },
      select: { removals: true },
    }));
  });
  await trySyncCompetitorTrendSources(projectId, id);
  return removal;
}

/**
 * Undoes one removal: the competitor comes back as it was stored, with its
 * signals and whether a member touched it. Refused once that removal is no
 * longer its latest change (brought back, added again or removed again
 * since), once another competitor holds its name, and at the cap.
 */
export async function restoreTrackedCompetitor(
  projectId: string,
  id: string,
  removal: number,
): Promise<void> {
  await inLockedCompetitorList(projectId, async (tx) => {
    const removed = await tx.trackedCompetitor.findFirst({
      where: { id, projectId, removedAt: { not: null }, removals: removal },
      select: { name: true, nameKey: true },
    });
    if (!removed)
      throw conflict("That removal can no longer be undone", {
        kind: CORE_API_ERROR_KINDS.COMPETITOR_REMOVAL_STALE,
      });
    // A rename that took the name moved this row's key aside.
    if (removed.nameKey !== competitorNameKey(removed.name)) throw nameTaken();
    await requireRoom(tx, projectId);
    await tx.trackedCompetitor.update({
      where: { id },
      data: { removedAt: null },
    });
  });
  await trySyncCompetitorTrendSources(projectId, id);
}

/**
 * Whether a bot may be offered the competitor tools: its own Project's
 * weekly check is on, or, for a bot that works across Projects, the check
 * of any open Project in its workspace.
 */
export async function competitorChecksOnFor(bot: {
  projectId: string | null;
  workspaceId: string;
}): Promise<boolean> {
  const project = await prisma.project.findFirst({
    where: {
      ...(bot.projectId ? { id: bot.projectId } : {}),
      workspaceId: bot.workspaceId,
      closedAt: null,
      competitorChecksSince: { not: null },
    },
    select: { id: true },
  });
  return project !== null;
}

/**
 * A member turns the weekly check on or off for a Project. On keeps the day
 * it was first turned on; off stops the checks and keeps what they found.
 */
export async function setCompetitorChecks(
  projectId: string,
  on: boolean,
): Promise<void> {
  if (!on) {
    await prisma.project.update({
      where: { id: projectId },
      data: { competitorChecksSince: null },
    });
    return;
  }
  await prisma.project.updateMany({
    where: { id: projectId, competitorChecksSince: null },
    data: { competitorChecksSince: new Date() },
  });
}
