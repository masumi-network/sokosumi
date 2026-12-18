/**
 * Real-Postgres proof of the review deck's lease: two reviewers never get
 * the same card, a lapsed lease frees its cards, a reviewer's own cards come
 * back first, and images already out of the agent loop stay out of the deck.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter @sokosumi/core exec vitest run src/services/reference-library-review.service.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterEach, describe, expect, it } from "vitest";

import prisma from "@/lib/db/prisma";
import {
  claimReferenceImagesForReview,
  listReferenceImagesForReview,
  reviewReferenceImages,
} from "@/services/reference-library-review.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const created: string[] = [];

async function seed(
  kind: string,
  cards: { priority: number; order: number }[],
): Promise<string[]> {
  const paths = cards.map(() => `test/${randomUUID()}.jpg`);
  const rows = await prisma.referenceImage.createManyAndReturn({
    data: cards.map(({ priority, order }, at) => ({
      libraryPath: paths[at] ?? "",
      pathname: `library/test/${randomUUID()}.jpg`,
      width: 1200,
      height: 1600,
      title: "Poster",
      maker: "Unknown",
      date: "1950",
      source: "test",
      credit: "test",
      kind,
      era: "1950s",
      description: "A bold poster.",
      subjects: [],
      technique: "lithograph",
      layout: "central figure",
      lettering: "slab serif",
      palette: [],
      mood: [],
      suits: ["promo"],
      textAmount: "little",
      usable: 4,
      reviewPriority: priority,
      reviewOrder: order,
    })),
    select: { id: true, libraryPath: true },
  });
  const idByPath = new Map(rows.map((row) => [row.libraryPath, row.id]));
  const ids = paths.map((path) => idByPath.get(path) ?? "");
  created.push(...ids);
  return ids;
}

afterEach(async () => {
  await prisma.referenceImage.deleteMany({ where: { id: { in: created } } });
  created.length = 0;
});

describe.skipIf(!enabled)("claiming review cards", () => {
  it("gives two reviewers claiming at once disjoint cards", async () => {
    const kind = `test-${randomUUID()}`;
    const ids = await seed(
      kind,
      Array.from({ length: 6 }, (_, at) => ({ priority: 1, order: at })),
    );
    const [first, second] = await Promise.all([
      claimReferenceImagesForReview({ userId: "reviewer-a", limit: 3, kind }),
      claimReferenceImagesForReview({ userId: "reviewer-b", limit: 3, kind }),
    ]);
    const a = first.map((card) => card.id);
    const b = second.map((card) => card.id);
    expect(a).toHaveLength(3);
    expect(b).toHaveLength(3);
    expect(a.filter((id) => b.includes(id))).toEqual([]);
    expect([...a, ...b].sort()).toEqual([...ids].sort());
    // Nothing is left for a third reviewer while both leases hold.
    await expect(
      claimReferenceImagesForReview({ userId: "reviewer-c", limit: 3, kind }),
    ).resolves.toEqual([]);
  });

  it("skips cards another reviewer's claim is writing instead of waiting for them", async () => {
    const kind = `test-${randomUUID()}`;
    const ids = await seed(
      kind,
      Array.from({ length: 4 }, (_, at) => ({ priority: 1, order: at })),
    );
    const held = ids.slice(0, 2);
    // The first two rows stay locked, as by a claim that has not committed yet.
    const claimed = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT 1 FROM ${sharedTable("reference_image")}
        WHERE "id" = ANY(${held}::uuid[]) FOR UPDATE`;
      return claimReferenceImagesForReview({
        userId: "reviewer-b",
        limit: 2,
        kind,
      });
    });
    expect(claimed.map((card) => card.id)).toEqual(ids.slice(2));
  });

  it("frees the cards of a lease older than 15 minutes", async () => {
    const kind = `test-${randomUUID()}`;
    const ids = await seed(kind, [
      { priority: 1, order: 0 },
      { priority: 1, order: 1 },
    ]);
    await claimReferenceImagesForReview({
      userId: "reviewer-a",
      limit: 2,
      kind,
    });
    await prisma.referenceImage.updateMany({
      where: { id: ids[0] },
      data: { reviewClaimedAt: new Date(Date.now() - 16 * 60_000) },
    });
    const claimed = await claimReferenceImagesForReview({
      userId: "reviewer-b",
      limit: 2,
      kind,
    });
    expect(claimed.map((card) => card.id)).toEqual([ids[0]]);
    const lease = await prisma.referenceImage.findUniqueOrThrow({
      where: { id: ids[0] },
      select: { reviewClaimedById: true },
    });
    expect(lease.reviewClaimedById).toBe("reviewer-b");
  });

  it("gives a reviewer their own unexpired cards first, then the next ones", async () => {
    const kind = `test-${randomUUID()}`;
    const ids = await seed(kind, [
      { priority: 1, order: 0 },
      { priority: 1, order: 1 },
      { priority: 1, order: 2 },
      { priority: 2, order: 0 },
    ]);
    await claimReferenceImagesForReview({
      userId: "reviewer-a",
      limit: 1,
      kind,
    });
    // A later card the reviewer also holds comes before an earlier free one.
    await prisma.referenceImage.update({
      where: { id: ids[2] },
      data: {
        reviewClaimedById: "reviewer-a",
        reviewClaimedAt: new Date(),
      },
    });
    const claimed = await claimReferenceImagesForReview({
      userId: "reviewer-a",
      limit: 3,
      kind,
    });
    expect(claimed.map((card) => card.id)).toEqual([ids[0], ids[2], ids[1]]);
    expect(claimed[0]).toMatchObject({
      reviewStatus: "PENDING",
      reviewPriority: 1,
      reviewedBy: null,
      imageUrl: null,
    });
  });

  it("leaves reviewed cards and priority 4 out by default", async () => {
    const kind = `test-${randomUUID()}`;
    const [outOfLoop, kept, pending] = await seed(kind, [
      { priority: 4, order: 0 },
      { priority: 1, order: 1 },
      { priority: 3, order: 2 },
    ]);
    await prisma.referenceImage.update({
      where: { id: kept },
      data: { reviewStatus: "KEPT" },
    });
    const claimed = await claimReferenceImagesForReview({
      userId: "reviewer-a",
      limit: 10,
      kind,
    });
    expect(claimed.map((card) => card.id)).toEqual([pending]);
    const all = await claimReferenceImagesForReview({
      userId: "reviewer-b",
      limit: 10,
      kind,
      priorities: [4],
    });
    expect(all.map((card) => card.id)).toEqual([outOfLoop]);
  });
});

describe.skipIf(!enabled)("listing review cards", () => {
  it("pages pending cards in review order past a cursor, and reviewed ones newest first with the reviewer", async () => {
    const kind = `test-${randomUUID()}`;
    const ids = await seed(kind, [
      { priority: 2, order: 5 },
      { priority: 1, order: 9 },
      { priority: 1, order: 3 },
      { priority: 2, order: 5 },
      { priority: 3, order: 0 },
    ]);
    const reviewer = await prisma.user.create({
      data: {
        name: "Alexa",
        email: `${randomUUID()}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      select: { id: true },
    });
    try {
      // Equal priority and order fall back to the id.
      const tied = [ids[0] ?? "", ids[3] ?? ""].sort();
      const expected = [ids[2], ids[1], ...tied, ids[4]];
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await listReferenceImagesForReview({
          status: "PENDING",
          kind,
          limit: 2,
          cursor,
        });
        expect(page.pagination.total).toBe(5);
        seen.push(...page.data.map((card) => card.id));
        cursor = page.pagination.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toEqual(expected);

      const onlyPriority = await listReferenceImagesForReview({
        status: "PENDING",
        kind,
        priority: 2,
        limit: 24,
      });
      expect(onlyPriority.data.map((card) => card.id)).toEqual(tied);

      await reviewReferenceImages({
        userId: reviewer.id,
        ids: [ids[1] ?? ""],
        status: "REMOVED",
      });
      await reviewReferenceImages({
        userId: reviewer.id,
        ids: [ids[4] ?? ""],
        status: "REMOVED",
      });
      const removed = await listReferenceImagesForReview({
        status: "REMOVED",
        kind,
        limit: 1,
      });
      expect(removed.pagination.total).toBe(2);
      expect(removed.data[0]).toMatchObject({
        id: ids[4],
        reviewStatus: "REMOVED",
        reviewedBy: { id: reviewer.id, name: "Alexa" },
      });
      // Restoring the page's last card does not end the list.
      await reviewReferenceImages({
        userId: reviewer.id,
        ids: [ids[4] ?? ""],
        status: "PENDING",
      });
      const next = await listReferenceImagesForReview({
        status: "REMOVED",
        kind,
        limit: 1,
        cursor: removed.pagination.nextCursor ?? undefined,
      });
      expect(next.data.map((card) => card.id)).toEqual([ids[1]]);
    } finally {
      await prisma.referenceImage.updateMany({
        where: { id: { in: ids } },
        data: { reviewedById: null },
      });
      await prisma.user.delete({ where: { id: reviewer.id } });
    }
  });
});
