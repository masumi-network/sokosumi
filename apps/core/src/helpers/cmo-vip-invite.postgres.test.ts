/** A one-use VIP invite goes to one account, also when several redeem it at once. */
import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import { redeemCmoVipInvite } from "./cmo-waitlist";

const { tableId } = vi.hoisted(() => ({ tableId: crypto.randomUUID() }));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), CMO_WAITLIST_TABLE_ID: tableId }),
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.runIf(enabled)("CMO VIP invite on PostgreSQL", () => {
  const userIds = Array.from({ length: 5 }, () => randomUUID());

  beforeAll(async () => {
    await prisma.user.createMany({
      data: userIds.map((id) => ({
        id,
        name: "Invitee",
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    });
    const workspace = await prisma.workspace.create({
      data: { userId: userIds[0] },
    });
    await prisma.dataTable.create({
      data: {
        id: tableId,
        workspaceId: workspace.id,
        title: "Waitlist",
        createdBy: userIds[0] as string,
      },
    });
    // Adds the waitlist columns once, before the parallel redemptions.
    await expect(
      redeemCmoVipInvite(userIds[0] as string, "none"),
    ).rejects.toThrow("not valid");
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { userId: userIds[0] } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("gives the invite to one account only", async () => {
    const columns = await prisma.tableColumn.findMany({ where: { tableId } });
    const column = (name: string) =>
      columns.find((c) => c.name === name)?.id as string;
    const row = await prisma.tableRow.create({
      data: { tableId, values: { [column("VIP Token")]: "invite-token" } },
    });

    // Holding the row lock lets every redemption read the invite as unclaimed
    // before any of them can write.
    let redemptions!: Promise<PromiseSettledResult<unknown>[]>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM ${sharedTable("table_row")} WHERE "id" = ${row.id}::uuid FOR UPDATE`;
      redemptions = Promise.allSettled(
        userIds.map((id) => redeemCmoVipInvite(id, "invite-token")),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    const results = await redemptions;

    const winners = userIds.filter(
      (_, i) => results[i]?.status === "fulfilled",
    );
    expect(winners).toHaveLength(1);
    const claimed = await prisma.tableRow.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(claimed.values).toMatchObject({
      [column("Claimed User ID")]: winners[0],
    });
    await expect(
      redeemCmoVipInvite(winners[0] as string, "invite-token"),
    ).resolves.toEqual({ redeemed: true, alreadyClaimed: true });
  });
});
