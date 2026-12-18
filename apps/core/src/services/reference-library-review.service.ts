/**
 * People clean the reference library by hand in the admin panel: a deck that
 * leases the next cards to one reviewer at a time, and a grid that pages
 * through each status. A REMOVED image leaves Cuso's search
 * (`findStyleReferences`) and the picture checks; any other status keeps it in.
 */

import { ReferenceImageReviewStatus } from "@sokosumi/database";
import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";

import { getEnv } from "@/config/env";
import { unprocessableEntity } from "@/helpers/error";
import { readCursorPage } from "@/helpers/pagination";
import { privateBlobReadUrls } from "@/lib/blob-read-url";
import prisma from "@/lib/db/prisma";
import type { ReviewFlag } from "@/lib/reference-library/review-priority";
import type {
  AdminReferenceImage,
  AdminReferenceImageSummary,
} from "@/schemas/admin-reference-image.schema";
import { IN_AGENT_LOOP } from "@/services/reference-library.service";

const IMAGE_URL_VALID_MS = 30 * 60_000;
const STATUSES = Object.values(ReferenceImageReviewStatus);
const PRIORITIES = [1, 2, 3, 4] as const;

type CardRow = Omit<AdminReferenceImage, "imageUrl"> & {
  pathname: string;
  reviewOrder: number;
};

/**
 * A card's columns, for a query that names the image `image` and joins its
 * reviewer as `reviewer`; never the embedding.
 */
const CARD_COLUMNS = Prisma.sql`
  image."id"::text AS "id", image."pathname", image."width", image."height",
  image."title", image."maker", image."date", image."source", image."credit",
  image."kind", image."era", image."description", image."technique",
  image."textAmount", image."usable", image."reviewPriority",
  image."reviewOrder", COALESCE(image."reviewFlags", '{}') AS "reviewFlags",
  image."reviewStatus"::text AS "reviewStatus", image."reviewedAt",
  CASE WHEN reviewer."id" IS NULL THEN NULL
    ELSE json_build_object('id', reviewer."id", 'name', reviewer."name")
  END AS "reviewedBy"`;

const reviewerJoin = () =>
  Prisma.sql`LEFT JOIN ${sharedTable("user")} AS reviewer ON reviewer."id" = image."reviewedById"`;

/** The cards as the admin sees them, each with a short-lived signed image URL. */
async function toCards(rows: CardRow[]): Promise<AdminReferenceImage[]> {
  const token = getEnv().REFERENCE_LIBRARY_READ_WRITE_TOKEN;
  const urls = token
    ? await privateBlobReadUrls(
        rows.map((row) => row.pathname),
        token,
        IMAGE_URL_VALID_MS,
      )
    : [];
  return rows.map(
    ({ pathname: _pathname, reviewOrder: _order, ...row }, at) => ({
      ...row,
      imageUrl: urls[at] ?? null,
    }),
  );
}

/**
 * Where a page starts: the last card's own sort key, carried in the cursor,
 * so a card reviewed, restored or undone since does not move or end the list.
 */
function reviewCursor(card: CardRow): string {
  return card.reviewStatus === "PENDING"
    ? `${card.reviewPriority}.${card.reviewOrder}.${card.id}`
    : `${card.reviewedAt?.getTime() ?? 0}.${card.id}`;
}

function afterCursor(pending: boolean, cursor: string) {
  const parts = cursor.split(".");
  const id = parts.at(-1);
  if (pending && parts.length === 3) {
    return Prisma.sql`AND (image."reviewPriority", image."reviewOrder", image."id") >
      (${Number(parts[0])}::int, ${Number(parts[1])}::int, ${id}::uuid)`;
  }
  if (!pending && parts.length === 2) {
    return Prisma.sql`AND (image."reviewedAt", image."id") <
      (${new Date(Number(parts[0]))}::timestamp, ${id}::uuid)`;
  }
  throw unprocessableEntity("This cursor belongs to another status's list.");
}

/**
 * One page of a status. Pending cards come in review order, through the
 * partial index on pending rows; reviewed ones newest review first. A page
 * starts past the cursor's sort key (a row comparison the index can
 * range-scan), not at Prisma's cursor, which scans the table.
 */
export function listReferenceImagesForReview(query: {
  status: ReferenceImageReviewStatus;
  priority?: number;
  kind?: string;
  flag?: ReviewFlag;
  cursor?: string;
  limit: number;
}) {
  const table = sharedTable("reference_image");
  const priority = query.priority ?? null;
  const kind = query.kind ?? null;
  const flag = query.flag ?? null;
  const pending = query.status === "PENDING";
  const where = Prisma.sql`
    WHERE ${
      pending
        ? Prisma.sql`image."reviewStatus" = 'PENDING'`
        : Prisma.sql`image."reviewStatus" = ${query.status}::${sharedType("ReferenceImageReviewStatus")}`
    }
      AND (${priority}::int IS NULL OR image."reviewPriority" = ${priority}::int)
      AND (${kind}::text IS NULL OR image."kind" = ${kind}::text)
      AND (${flag}::text IS NULL OR ${flag}::text = ANY(image."reviewFlags"))`;
  const after = query.cursor
    ? afterCursor(pending, query.cursor)
    : Prisma.empty;
  const order = pending
    ? Prisma.sql`ORDER BY image."reviewPriority", image."reviewOrder", image."id"`
    : Prisma.sql`ORDER BY image."reviewedAt" DESC, image."id" DESC`;
  return readCursorPage(query, {
    read: (take) =>
      prisma.$queryRaw<CardRow[]>(Prisma.sql`
        SELECT ${CARD_COLUMNS}
        FROM ${table} AS image
        ${reviewerJoin()}
        ${where}
        ${after}
        ${order}
        LIMIT ${take}`),
    count: () =>
      prisma
        .$queryRaw<{ count: number }[]>(Prisma.sql`
          SELECT count(*)::int AS count FROM ${table} AS image ${where}`)
        .then(([row]) => row?.count ?? 0),
    encodeNextCursor: reviewCursor,
    mapPage: toCards,
  });
}

/**
 * Leases the next pending cards to one reviewer for 15 minutes. Their own
 * unexpired cards come back first (a reload keeps the deck), then free or
 * lapsed ones in review order; a card another reviewer holds is skipped,
 * also while their claim is still being written.
 */
export async function claimReferenceImagesForReview(input: {
  userId: string;
  limit?: number;
  priorities?: readonly number[];
  kind?: string;
}): Promise<AdminReferenceImage[]> {
  const limit = input.limit ?? 20;
  const priorities = [...(input.priorities ?? [1, 2, 3])];
  const kind = input.kind ?? null;
  const table = sharedTable("reference_image");
  const pendingCards = Prisma.sql`
    "reviewStatus" = 'PENDING'
    AND "reviewPriority" = ANY(${priorities}::int[])
    AND (${kind}::text IS NULL OR "kind" = ${kind}::text)`;
  // Two index reads, each in review order: the reviewer's own unexpired
  // cards (the partial index on held cards), then free or lapsed ones. The
  // outer SELECT reads the rows as they were before the lease, which changes
  // none of a card's columns.
  const rows = await prisma.$queryRaw<CardRow[]>`
    WITH own AS (
      SELECT "id", true AS own, "reviewPriority", "reviewOrder"
      FROM ${table}
      WHERE ${pendingCards}
        AND "reviewClaimedById" = ${input.userId}
        AND "reviewClaimedAt" >= now() - interval '15 minutes'
      ORDER BY "reviewPriority", "reviewOrder", "id"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    ), free AS (
      SELECT "id", false AS own, "reviewPriority", "reviewOrder"
      FROM ${table}
      WHERE ${pendingCards}
        AND ("reviewClaimedAt" IS NULL
          OR "reviewClaimedAt" < now() - interval '15 minutes')
      ORDER BY "reviewPriority", "reviewOrder", "id"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    ), candidates AS (
      SELECT "id", own FROM (SELECT * FROM own UNION ALL SELECT * FROM free) AS cards
      ORDER BY own DESC, "reviewPriority", "reviewOrder", "id"
      LIMIT ${limit}
    ), claimed AS (
      UPDATE ${table} AS leased
      SET "reviewClaimedById" = ${input.userId}, "reviewClaimedAt" = now()
      FROM candidates
      WHERE leased."id" = candidates."id"
      RETURNING leased."id", candidates.own
    )
    SELECT ${CARD_COLUMNS}
    FROM claimed
    JOIN ${table} AS image ON image."id" = claimed."id"
    ${reviewerJoin()}
    ORDER BY claimed.own DESC, image."reviewPriority", image."reviewOrder", image."id"`;
  return toCards(rows);
}

/**
 * Sets one status on many cards (keep, remove, unsure, undo to pending,
 * restore). Last write wins; it records who and when, except on PENDING,
 * and frees the card's lease.
 */
export async function reviewReferenceImages(input: {
  userId: string;
  ids: readonly string[];
  status: ReferenceImageReviewStatus;
}): Promise<{ status: ReferenceImageReviewStatus; updated: number }> {
  const pending = input.status === "PENDING";
  const { count } = await prisma.referenceImage.updateMany({
    where: { id: { in: [...input.ids] } },
    data: {
      reviewStatus: input.status,
      reviewedById: pending ? null : input.userId,
      reviewedAt: pending ? null : new Date(),
      reviewClaimedById: null,
      reviewClaimedAt: null,
    },
  });
  return { status: input.status, updated: count };
}

type StatusCounts = Record<ReferenceImageReviewStatus, number>;

const noCounts = (): StatusCounts =>
  Object.fromEntries(STATUSES.map((status) => [status, 0])) as StatusCounts;

/** How far the review is, and how often each priority's reviewed cards were removed. */
export async function summarizeReferenceImageReview(): Promise<AdminReferenceImageSummary> {
  const rows = await prisma.$queryRaw<
    {
      priority: number;
      status: ReferenceImageReviewStatus;
      count: number;
      inLoop: number;
    }[]
  >`
    SELECT "reviewPriority" AS priority, "reviewStatus"::text AS status,
      count(*)::int AS count,
      (count(*) FILTER (WHERE ${IN_AGENT_LOOP}))::int AS "inLoop"
    FROM ${sharedTable("reference_image")}
    GROUP BY 1, 2`;
  const byStatus = noCounts();
  const byPriority = new Map<number, StatusCounts>(
    PRIORITIES.map((priority) => [priority, noCounts()]),
  );
  let total = 0;
  let inLoop = 0;
  for (const row of rows) {
    total += row.count;
    inLoop += row.inLoop;
    byStatus[row.status] += row.count;
    const counts = byPriority.get(row.priority) ?? noCounts();
    counts[row.status] += row.count;
    byPriority.set(row.priority, counts);
  }
  return {
    total,
    inLoop,
    byStatus,
    byPriority: [...byPriority.entries()]
      .sort(([a], [b]) => a - b)
      .map(([priority, counts]) => {
        const reviewed = counts.KEPT + counts.UNSURE + counts.REMOVED;
        return {
          priority,
          counts,
          removalRate: reviewed > 0 ? counts.REMOVED / reviewed : null,
        };
      }),
  };
}
