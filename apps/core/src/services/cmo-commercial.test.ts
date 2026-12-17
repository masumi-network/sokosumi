import type { SharedDb } from "@sokosumi/database";
import { describe, expect, it, vi } from "vitest";
import {
  nextCmoCommercial,
  parseCmoCommercialKey,
  requireCmoCommercialSlot,
  summarizeCmoCommercialJob,
} from "./cmo-commercial";

const monday = "2026-12-07";
const slotDate = (slot: number) =>
  new Date(Date.parse(monday) + (slot - 1) * 2 * 86_400_000);
const friday = new Date("2026-12-11T00:00:00Z");
const key = (index: number) => `cmo-commercial:${monday}:${index}`;

function workspace(tier: string, used: string[] = []) {
  const subscription = vi.fn().mockResolvedValue({
    tier,
    project: {
      workspaceId: "workspace",
      imageJobs: used.map((idempotencyKey) => ({ idempotencyKey })),
    },
  });
  const lane = vi.fn().mockResolvedValue(null);
  const retire = vi.fn().mockResolvedValue({ count: 1 });
  const db = {
    projectImageJob: { updateMany: retire },
    polarSubscription: { findFirst: subscription },
    evalLane: { findUnique: lane },
    $queryRaw: vi.fn().mockResolvedValue([{ now: friday }]),
  } as unknown as SharedDb;
  return { db, subscription, lane, retire };
}

describe("Cuso's commercial week", () => {
  it("only buys on a live plan with approval and a capable active Cuso", async () => {
    const { db, subscription } = workspace("starter");
    subscription.mockResolvedValueOnce(null);
    expect(await nextCmoCommercial(db, "project", friday)).toBeNull();
    const { where, select, orderBy } = subscription.mock.calls[0]![0];
    expect(orderBy).toEqual([{ currentPeriodEnd: "desc" }, { id: "desc" }]);
    expect(where).toMatchObject({
      projectId: "project",
      endedAt: null,
      status: { in: ["active", "trialing"] },
      OR: [{ cancelAtPeriodEnd: false }, { currentPeriodEnd: { gt: friday } }],
      project: {
        testCopyOfProjectId: null,
        marketingStrategies: { some: { approvedAt: { not: null } } },
        sokoBots: {
          some: {
            archivedAt: null,
            deletedAt: null,
            status: { in: ["IDLE", "RUNNING"] },
          },
        },
      },
    });
    expect(where.project.sokoBots.some.versionId.in).toContain("cmo-v35");
    expect(where.project.sokoBots.some.versionId.in).not.toContain("cmo-v34");
    expect(select.project.select.imageJobs.where).toEqual({
      idempotencyKey: { startsWith: `cmo-commercial:${monday}:` },
    });
  });

  it("grants mid-week Starter and Growth signups their weekly commercial without backfilling", async () => {
    // Starter signed up on Friday still gets its 1/week commercial (slot 1).
    expect(
      await nextCmoCommercial(workspace("starter").db, "project", friday),
    ).toMatchObject({ index: 0, idempotencyKey: key(1) });
    // Once slot 1 exists, Starter gets no second commercial that week.
    expect(
      await nextCmoCommercial(
        workspace("starter", [key(1)]).db,
        "project",
        friday,
      ),
    ).toBeNull();
    // Growth signed up on Friday gets slot 2 (does not backfill slot 1).
    expect(
      await nextCmoCommercial(workspace("growth").db, "project", friday),
    ).toMatchObject({ index: 1, idempotencyKey: key(2) });
    expect(
      await nextCmoCommercial(
        workspace("growth", [key(2)]).db,
        "project",
        friday,
      ),
    ).toBeNull();
    // Downgrading Scale -> Growth after slot 3 ran does not backfill slot 2.
    expect(
      await nextCmoCommercial(
        workspace("growth", [key(3)]).db,
        "project",
        friday,
      ),
    ).toBeNull();
  });

  it.each([
    ["Starter", 1],
    [" growth ", 2],
    ["scale", 3],
    ["unknown", 0],
  ] as const)(
    "%s grants %i automatic jobs, counting all attempts and no explicit requests",
    async (tier, allowance) => {
      const used = ["commercial:owner-1", "soko-bot:turn:call"];
      for (let slot = 1; slot <= allowance; slot++) {
        const { db } = workspace(tier, used);
        const next = await nextCmoCommercial(db, "project", slotDate(slot));
        expect(next?.idempotencyKey).toBe(key(slot));
        used.push(key(slot));
      }
      expect(
        await nextCmoCommercial(workspace(tier, used).db, "project", friday),
      ).toBeNull();
    },
  );

  it("starts only Friday's slot when Scale is activated on Friday", async () => {
    const activated = workspace("scale");
    expect(
      await nextCmoCommercial(activated.db, "project", friday),
    ).toMatchObject({
      index: 2,
      idempotencyKey: key(3),
    });
    expect(
      await nextCmoCommercial(
        workspace("scale", [key(3)]).db,
        "project",
        friday,
      ),
    ).toBeNull();
    expect(
      await nextCmoCommercial(
        workspace("scale", [key(1)]).db,
        "project",
        friday,
      ),
    ).toMatchObject({ index: 2 });
    await expect(
      requireCmoCommercialSlot(activated.db, "project", key(1)),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      requireCmoCommercialSlot(activated.db, "project", key(2)),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("stages the week's slots and rolls over at midnight Monday UTC", async () => {
    const due = (when: string, ...existing: number[]) =>
      nextCmoCommercial(
        workspace("scale", existing.map(key)).db,
        "project",
        new Date(when),
      );
    expect(await due("2026-12-08T23:59:59Z", 1)).toBeNull();
    expect((await due("2026-12-09T00:00:00Z", 1))?.idempotencyKey).toBe(key(2));
    expect(await due("2026-12-10T23:59:59Z", 1, 2)).toBeNull();
    expect((await due("2026-12-13T23:59:59Z", 1, 2))?.idempotencyKey).toBe(
      key(3),
    );
    expect((await due("2026-12-14T00:00:00Z", 1, 2, 3))?.idempotencyKey).toBe(
      "cmo-commercial:2026-12-14:1",
    );
  });

  it("rechecks the plan and week on the reservation transaction", async () => {
    const { db, subscription } = workspace("scale", [key(1)]);
    await expect(
      requireCmoCommercialSlot(db, "project", key(3)),
    ).resolves.toBeUndefined();
    await expect(
      requireCmoCommercialSlot(db, "project", "cmo-commercial:2026-11-30:2"),
    ).rejects.toMatchObject({ status: 409 });
    const downgraded = workspace("starter", [key(1)]);
    await expect(
      requireCmoCommercialSlot(downgraded.db, "project", key(3)),
    ).rejects.toMatchObject({ status: 409 });
    subscription.mockResolvedValueOnce(null);
    await expect(
      requireCmoCommercialSlot(db, "project", key(3)),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("only an explicit retry can replace an earlier failed slot and it cannot replace a newer attempt", async () => {
    const { db, retire } = workspace("scale", [key(1), key(2), key(3)]);
    await expect(
      requireCmoCommercialSlot(db, "project", key(1)),
    ).rejects.toMatchObject({ status: 409 });
    expect(retire).not.toHaveBeenCalled();
    await requireCmoCommercialSlot(db, "project", key(1), "original");
    expect(retire).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: "original",
        projectId: "project",
        idempotencyKey: key(1),
        kind: "TALKING_VIDEO",
        status: { in: ["FAILED", "CANCELED"] },
      },
      data: { idempotencyKey: `retired:cmo-commercial:original:${key(1)}` },
    });
    retire.mockResolvedValueOnce({ count: 0 });
    await expect(
      requireCmoCommercialSlot(db, "project", key(1), "original"),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("rechecks plan, eligibility and weekly key before replacing a failed job", async () => {
    const { db, subscription, lane, retire } = workspace("starter", [key(1)]);
    for (const invalid of ["soko-bot:turn:call", key(2)]) {
      await expect(
        requireCmoCommercialSlot(db, "project", invalid, "original"),
      ).rejects.toMatchObject({ status: 409 });
    }
    lane.mockResolvedValueOnce({ lane: "dev" });
    await expect(
      requireCmoCommercialSlot(db, "project", key(1), "original"),
    ).rejects.toMatchObject({ status: 409 });
    subscription.mockResolvedValueOnce(null);
    await expect(
      requireCmoCommercialSlot(db, "project", key(1), "original"),
    ).rejects.toMatchObject({ status: 409 });
    expect(retire).not.toHaveBeenCalled();
  });

  it("never starts real media in an evaluation workspace", async () => {
    const { db, lane } = workspace("scale");
    lane.mockResolvedValueOnce({ lane: "dev" });
    expect(await nextCmoCommercial(db, "project", friday)).toBeNull();
  });

  it("parses weekly commercial keys into Mon/Wed/Fri UTC scheduled dates", () => {
    expect(parseCmoCommercialKey("cmo-commercial:2026-12-07:1")).toEqual({
      week: "2026-12-07",
      slotIndex: 0,
      scheduledDate: "2026-12-07",
    });
    expect(parseCmoCommercialKey("cmo-commercial:2026-12-07:2")).toEqual({
      week: "2026-12-07",
      slotIndex: 1,
      scheduledDate: "2026-12-09",
    });
    expect(parseCmoCommercialKey("cmo-commercial:2026-12-07:3")).toEqual({
      week: "2026-12-07",
      slotIndex: 2,
      scheduledDate: "2026-12-11",
    });
    expect(parseCmoCommercialKey("cmo-commercial:2026-12-07:4")).toBeNull();
    expect(parseCmoCommercialKey("soko-bot:turn:call")).toBeNull();
  });

  it("summarizes commercial pillar, angle, duration, and aspect ratio", () => {
    expect(
      summarizeCmoCommercialJob({
        prompt:
          "Make a commercial for Acme.\nFocus on Launch stories.\nFounders shipping fast.",
        settings: {
          aspectRatio: "9:16",
          commercialBrief: {
            angle: "Open on the result.",
            durationSeconds: 30,
            aspectRatio: "9:16",
          },
        },
        assetDurationSeconds: 29.8,
      }),
    ).toEqual({
      title: "Commercial: Launch stories",
      pillar: "Launch stories",
      angle: "Open on the result.",
      durationSeconds: 30,
      aspectRatio: "9:16",
    });

    expect(
      summarizeCmoCommercialJob({
        prompt: "Make a commercial for Acme.",
        settings: {},
      }),
    ).toEqual({
      title: "Weekly commercial",
      pillar: null,
      angle: null,
      durationSeconds: null,
      aspectRatio: null,
    });
  });

  it("allows skipped-subscription Tester-credit projects to run weekly commercials at Scale cadence", async () => {
    const projectFind = vi.fn().mockResolvedValue({
      workspaceId: "workspace",
      imageJobs: [],
    });
    const subscription = vi.fn().mockResolvedValue(null);
    const lane = vi.fn().mockResolvedValue(null);
    const creditBucketFindMany = vi.fn().mockResolvedValue([
      {
        amount: 50_000n,
        consumptions: [{ amount: 1_000n }],
      },
    ]);
    const queryRaw = vi.fn().mockResolvedValue([{ id: "bucket-1" }]);
    const db = {
      polarSubscription: { findFirst: subscription },
      project: { findFirst: projectFind },
      evalLane: { findUnique: lane },
      creditBucket: { findMany: creditBucketFindMany },
      $queryRaw: queryRaw,
    } as unknown as SharedDb;

    const slot = await nextCmoCommercial(db, "project", friday);
    expect(slot).toMatchObject({ index: 2, idempotencyKey: key(3) });

    // Exhausted tester credits with no Polar subscription return null on both shared and split schemas.
    creditBucketFindMany.mockResolvedValueOnce([
      {
        amount: 50_000n,
        consumptions: [{ amount: 50_000n }],
      },
    ]);
    queryRaw.mockResolvedValueOnce([]);
    expect(await nextCmoCommercial(db, "project", friday)).toBeNull();
  });
});
