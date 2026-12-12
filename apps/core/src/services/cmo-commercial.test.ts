import type { SharedDb } from "@sokosumi/database";
import { describe, expect, it, vi } from "vitest";
import { nextCmoCommercial, requireCmoCommercialSlot } from "./cmo-commercial";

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
  const db = {
    polarSubscription: { findFirst: subscription },
    evalLane: { findUnique: lane },
    $queryRaw: vi.fn().mockResolvedValue([{ now: friday }]),
  } as unknown as SharedDb;
  return { db, subscription, lane };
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
      idempotencyKey: key(3),
    });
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

  it("never starts real media in an evaluation workspace", async () => {
    const { db, lane } = workspace("scale");
    lane.mockResolvedValueOnce({ lane: "dev" });
    expect(await nextCmoCommercial(db, "project", friday)).toBeNull();
  });
});
