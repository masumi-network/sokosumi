/** Waitlist rows keep every claim and change when requests overlap. */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  archiveAdminCmoWaitlistEntry,
  claimCmoReferral,
  getOrCreateCmoReferral,
  redeemCmoVipInvite,
  rewardCmoReferrerForPaidOrder,
  updateAdminCmoWaitlistEntry,
} from "./cmo-waitlist";

const { tableId } = vi.hoisted(() => ({ tableId: crypto.randomUUID() }));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), CMO_WAITLIST_TABLE_ID: tableId }),
  };
});
vi.mock("@/lib/db/transaction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/transaction")>();
  return {
    ...actual,
    serializableTransaction: vi.fn(actual.serializableTransaction),
  };
});
vi.mock("@/clients/polar.client", () => ({
  applyPolarSubscriptionFreeMonth: vi.fn(),
  extendPolarSubscriptionBillingPeriod: vi.fn(),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.runIf(enabled)("CMO waitlist on PostgreSQL", () => {
  const userIds: string[] = [];
  let columns: Array<{ id: string; name: string }> = [];

  async function addUser(emailVerified = true) {
    const id = randomUUID();
    userIds.push(id);
    await prisma.user.create({
      data: {
        id,
        name: "Invitee",
        email: `${id}@example.test`,
        emailVerified,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    return { id, email: `${id}@example.test` };
  }

  const toValues = (named: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(named).map(([name, value]) => [
        columns.find((c) => c.name === name)?.id as string,
        value,
      ]),
    );
  const addRow = async (named: Record<string, string>) =>
    (
      await prisma.tableRow.create({
        data: { tableId, values: toValues(named) },
      })
    ).id;

  /** All rows by column name, oldest first. */
  async function readRows() {
    const rows = await prisma.tableRow.findMany({
      where: { tableId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map((row) => {
      const values = row.values as Record<string, unknown>;
      return {
        id: row.id,
        ...Object.fromEntries(columns.map((c) => [c.name, values[c.id]])),
      } as Record<string, unknown>;
    });
  }

  const readRow = async (id: string) =>
    (await readRows()).find((row) => row.id === id);
  const rowsOf = async (userId: string) =>
    (await readRows()).filter((row) => row["Claimed User ID"] === userId);

  /**
   * Starts the requests one after the other while a lock holds back their
   * writes, so each has read the old rows before the first of them writes.
   */
  async function overlap(
    lock: { rowId: string } | "inserts",
    requests: Array<() => Promise<unknown>>,
    meanwhile?: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ) {
    const table = sharedTable("table_row");
    let started: Promise<PromiseSettledResult<unknown>[]> | undefined;
    await prisma.$transaction(async (tx) => {
      if (lock === "inserts") {
        await tx.$executeRaw`LOCK TABLE ${table} IN SHARE MODE`;
      } else {
        await tx.$queryRaw`SELECT "id" FROM ${table} WHERE "id" = ${lock.rowId}::uuid FOR UPDATE`;
      }
      const running: Promise<unknown>[] = [];
      for (const request of requests) {
        running.push(request());
        started = Promise.allSettled(running);
        await vi.waitFor(async () => {
          const [{ waiting } = { waiting: 0 }] = await prisma.$queryRaw<
            Array<{ waiting: number }>
          >`SELECT count(*)::int AS "waiting" FROM pg_stat_activity WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`;
          expect(waiting).toBe(running.length);
        }, 3_000);
      }
      await meanwhile?.(tx);
    });
    return (await started) ?? [];
  }

  beforeAll(async () => {
    const owner = await addUser();
    const workspace = await prisma.workspace.create({
      data: { userId: owner.id },
    });
    await prisma.dataTable.create({
      data: {
        id: tableId,
        workspaceId: workspace.id,
        title: "Waitlist",
        createdBy: owner.id,
      },
    });
    // Adds the waitlist columns once, before the parallel requests.
    await expect(redeemCmoVipInvite(owner.id, "none")).rejects.toThrow(
      "not valid",
    );
    columns = await prisma.tableColumn.findMany({ where: { tableId } });
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { userId: userIds[0] } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("gives the invite to one account only", async () => {
    const users = await Promise.all(Array.from({ length: 5 }, () => addUser()));
    const token = randomUUID();
    const rowId = await addRow({ "VIP Token": token });

    const results = await overlap(
      { rowId },
      users.map((user) => () => redeemCmoVipInvite(user.id, token)),
    );

    const winners = users.filter((_, i) => results[i]?.status === "fulfilled");
    expect(winners).toHaveLength(1);
    const winner = winners[0]?.id as string;
    expect(await readRow(rowId)).toMatchObject({ "Claimed User ID": winner });
    await expect(redeemCmoVipInvite(winner, token)).resolves.toEqual({
      redeemed: true,
      alreadyClaimed: true,
    });
  });

  it("keeps the claim and the admin edit when they overlap", async () => {
    const [bob, other] = [await addUser(), await addUser()];
    const token = randomUUID();
    const rowId = await addRow({ "VIP Token": token });

    const results = await overlap({ rowId }, [
      () => redeemCmoVipInvite(bob.id, token),
      () => updateAdminCmoWaitlistEntry(rowId, { bonusSpots: 7 }),
    ]);

    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await readRow(rowId)).toMatchObject({
      "Claimed User ID": bob.id,
      "Bonus Spots": 7,
    });
    await expect(redeemCmoVipInvite(other.id, token)).rejects.toMatchObject({
      status: 409,
    });
  });

  it.each([
    ["replaced", { generateVipToken: true }],
    ["archived", { status: "archived" as const }],
  ])("refuses a link %s during the redeem", async (_, edit) => {
    const bob = await addUser();
    const token = randomUUID();
    const rowId = await addRow({ "VIP Token": token, Status: "vip_invited" });

    const [edited, redeemed] = await overlap({ rowId }, [
      () => updateAdminCmoWaitlistEntry(rowId, edit),
      () => redeemCmoVipInvite(bob.id, token),
    ]);

    expect(edited?.status).toBe("fulfilled");
    expect(redeemed).toMatchObject({
      status: "rejected",
      reason: { status: 404 },
    });
    expect((await readRow(rowId))?.["Claimed User ID"]).toBeUndefined();
  });

  it.each(["referral read", "referral claim"])(
    "keeps the claim when the invited person's %s overlaps",
    async (kind) => {
      const [alice, bob, referrer] = [
        await addUser(),
        await addUser(),
        await addUser(),
      ];
      const { referralCode } = await getOrCreateCmoReferral(referrer.id);
      const token = randomUUID();
      const rowId = await addRow({ "VIP Token": token, Email: alice.email });

      const results = await overlap({ rowId }, [
        () => redeemCmoVipInvite(bob.id, token),
        () =>
          kind === "referral read"
            ? getOrCreateCmoReferral(alice.id)
            : claimCmoReferral(alice.id, referralCode),
      ]);

      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(await readRow(rowId)).toMatchObject({ "Claimed User ID": bob.id });
      expect(await rowsOf(alice.id)).toHaveLength(1);
    },
  );

  it.each([
    ["claimed by another account", true, true],
    ["for an unverified email", false, false],
  ])("gives a person a new row beside one %s", async (_, verified, claimed) => {
    const [person, referrer] = [await addUser(verified), await addUser()];
    const { referralCode } = await getOrCreateCmoReferral(referrer.id);
    const rowId = await addRow({
      Email: person.email,
      ...(claimed && { "Claimed User ID": referrer.id }),
    });
    const before = await readRow(rowId);

    await claimCmoReferral(person.id, referralCode);
    await getOrCreateCmoReferral(person.id);

    expect(await readRow(rowId)).toEqual(before);
    expect(await rowsOf(person.id)).toEqual([
      expect.objectContaining({ "Referrer User ID": referrer.id }),
    ]);
  });

  it("links an unclaimed row to its verified email", async () => {
    const alice = await addUser();
    const rowId = await addRow({ Email: alice.email });
    await getOrCreateCmoReferral(alice.id);
    expect(await rowsOf(alice.id)).toMatchObject([{ id: rowId }]);
  });

  it("creates one row for parallel first referral reads", async () => {
    const alice = await addUser();
    const results = await overlap(
      "inserts",
      Array.from({ length: 5 }, () => () => getOrCreateCmoReferral(alice.id)),
    );

    const rows = await rowsOf(alice.id);
    expect(rows).toHaveLength(1);
    for (const result of results) {
      expect(result).toMatchObject({
        status: "fulfilled",
        value: { referralCode: rows[0]?.["Referral Code"] },
      });
    }
  });

  it("counts a friend once for parallel referral claims", async () => {
    const [friend, referrer] = [await addUser(), await addUser()];
    const { referralCode } = await getOrCreateCmoReferral(referrer.id);
    const results = await overlap(
      "inserts",
      Array.from(
        { length: 5 },
        () => () => claimCmoReferral(friend.id, referralCode),
      ),
    );

    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await rowsOf(friend.id)).toHaveLength(1);
    await expect(getOrCreateCmoReferral(referrer.id)).resolves.toMatchObject({
      referralsCount: 1,
    });
  });

  it("rewards the referrer once for two first paid orders", async () => {
    const [friend, referrer] = [await addUser(), await addUser()];
    const rowId = await addRow({
      "Claimed User ID": friend.id,
      "Referrer User ID": referrer.id,
    });
    const order = (polarOrderId: string) => () =>
      rewardCmoReferrerForPaidOrder({
        recipientUserId: friend.id,
        polarOrderId,
      });

    const results = await overlap({ rowId }, [order("first"), order("second")]);

    expect(results).toMatchObject([
      { status: "fulfilled", value: { rewarded: true } },
      { status: "fulfilled", value: { rewarded: false } },
    ]);
    expect(await readRow(rowId)).toMatchObject({
      "Referral Rewarded Order ID": "first",
    });
  });

  it("rewards the referrer once for a friend who holds two rows", async () => {
    const [friend, referrer] = [await addUser(), await addUser()];
    const row = {
      "Claimed User ID": friend.id,
      "Referrer User ID": referrer.id,
    };
    await addRow(row);
    await addRow(row);

    const rewarded: boolean[] = [];
    for (const polarOrderId of ["first", "second"]) {
      const result = await rewardCmoReferrerForPaidOrder({
        recipientUserId: friend.id,
        polarOrderId,
      });
      rewarded.push(result.rewarded);
    }
    expect(rewarded).toEqual([true, false]);
  });

  it("keeps a change to the referrer's row when the reward adds its token", async () => {
    const [friend, referrer] = [await addUser(), await addUser()];
    const referrerRow = { "Claimed User ID": referrer.id };
    const rowId = await addRow(referrerRow);
    await addRow({
      "Claimed User ID": friend.id,
      "Referrer User ID": referrer.id,
    });

    const results = await overlap(
      { rowId },
      [
        () =>
          rewardCmoReferrerForPaidOrder({
            recipientUserId: friend.id,
            polarOrderId: "first",
          }),
      ],
      (tx) =>
        tx.tableRow.update({
          where: { id: rowId },
          data: { values: toValues({ ...referrerRow, Name: "Renamed" }) },
        }),
    );

    expect(results).toMatchObject([
      { status: "fulfilled", value: { method: "signup_credit" } },
    ]);
    expect(await readRow(rowId)).toMatchObject({
      Name: "Renamed",
      "VIP Token": expect.stringMatching(/^vip_/),
    });
  });

  it("stores neither the order nor the token when the reward rolls back", async () => {
    const [friend, referrer] = [await addUser(), await addUser()];
    const rowIds = [
      await addRow({ "Claimed User ID": referrer.id }),
      await addRow({
        "Claimed User ID": friend.id,
        "Referrer User ID": referrer.id,
      }),
    ];
    const before = await Promise.all(rowIds.map(readRow));

    const run = vi.mocked(serializableTransaction).getMockImplementation();
    if (!run) throw new Error("serializableTransaction is not mocked");
    vi.mocked(serializableTransaction).mockImplementationOnce(
      (callback, message) =>
        run(async (tx) => {
          await callback(tx);
          throw new Error("timed out");
        }, message),
    );

    await expect(
      rewardCmoReferrerForPaidOrder({
        recipientUserId: friend.id,
        polarOrderId: "first",
      }),
    ).rejects.toThrow("timed out");
    expect(await Promise.all(rowIds.map(readRow))).toEqual(before);
  });

  it("gives no second reward once the rewarded row is archived", async () => {
    const [friend, ...referrers] = [
      await addUser(),
      await addUser(),
      await addUser(),
    ];
    const referrerRowIds: string[] = [];
    for (const { id } of referrers) {
      referrerRowIds.push(await addRow({ "Claimed User ID": id }));
      await addRow({ "Claimed User ID": friend.id, "Referrer User ID": id });
    }
    const reward = (polarOrderId: string) =>
      rewardCmoReferrerForPaidOrder({
        recipientUserId: friend.id,
        polarOrderId,
      });

    await expect(reward("first")).resolves.toMatchObject({ rewarded: true });
    const marked = (await rowsOf(friend.id)).find(
      (row) => row["Referral Rewarded Order ID"] === "first",
    );
    await archiveAdminCmoWaitlistEntry(marked?.id as string);

    await expect(reward("first")).resolves.toEqual({ rewarded: false });
    await expect(reward("second")).resolves.toEqual({ rewarded: false });
    const [first, second] = await Promise.all(referrerRowIds.map(readRow));
    expect(first?.["VIP Token"]).toMatch(/^vip_/);
    expect(second?.["VIP Token"]).toBeUndefined();
  });
});
