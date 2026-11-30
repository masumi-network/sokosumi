import "@hono/zod-openapi";
import { describe, expect, it, vi } from "vitest";
import * as config from "@/config/env";
import { withTaskEventTransactions } from "@/helpers/task-event-transactions";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { onSplitLayout } from "@/test/split-layout";
import {
  postgres,
  readerFixture,
  readerStates,
  readers,
} from "@/test-fixtures/task-event-charge-readers";

await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv("NETWORK_PREPROD_ENABLED", String(isSplitLayout(process.env)));
});

// Every run includes unlinked and disagreeing columns, historical cents, a
// deleted debit, two events of one debit and equal ids on the split Networks.
describe.runIf(postgres)("Task charge readers on PostgreSQL", () => {
  const fixture = readerFixture();
  it.each(readerStates())(
    "reads the event's linked debit for %s",
    async (state) => {
      const w = fixture();
      const run = readers(w, state);
      const tag = "worker-" + state;
      const charged = [
        "agree",
        "disagree",
        "shared",
        "historical",
        "preprod",
      ].includes(state);
      const suffix = state === "disagree" ? "-B" : "-A";
      const transactionId = charged ? tag + suffix : null;
      const units =
        charged && state !== "preprod" ? (state === "disagree" ? 250 : 100) : 0;
      const credits = units * (state === "shared" ? 2 : 1);
      const taskId = w.tasks.get(tag);
      const expected = { comment: tag + "-0", transactionId };
      for (const read of [run.events, run.worker]) {
        expect(JSON.parse(await read()).data).toEqual(
          expect.arrayContaining([expect.objectContaining(expected)]),
        );
      }
      const botLabel = "bot-" + state;
      expect(JSON.parse(await run.bot()).data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            comment: botLabel + "-0",
            transactionId: charged ? botLabel + suffix : null,
          }),
        ]),
      );
      for (const read of [run.detail, run.patch]) {
        const { data } = JSON.parse(await read());
        expect(data).toMatchObject({
          credits,
          events: expect.arrayContaining([expect.objectContaining(expected)]),
        });
        if (state === "disagree")
          expect(data.jobs).toMatchObject([{ name: "Linked Task job" }]);
        expect(data.events[0]).not.toHaveProperty("charge");
      }
      const share = JSON.parse(await run.share()).data.task;
      expect(share.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ...expected,
            credits: state === "free" ? null : state === "disagree" ? 250 : 100,
          }),
        ]),
      );
      const header = JSON.parse(await run.list()).data.find(
        (row: { id: string }) => row.id === taskId,
      );
      expect(header).toMatchObject({ name: tag });
      const csv = await run.csv();
      expect(csv).toContain(",total,Spent," + (units ? -units : 0));
      if (units) expect(csv).toContain(",task," + tag + "," + -units);
      const { data: ledger } = JSON.parse(await run.ledger());
      expect(ledger).toMatchObject(
        units
          ? [{ id: transactionId, kind: "task", taskId, credits: units }]
          : [],
      );
      if (units)
        expect(ledger[0].taskEventId).toBe(
          JSON.parse(await run.events()).data[0].id,
        );
      expect(JSON.parse(await run.taskCredits())).toEqual(
        credits ? [credits] : [],
      );
      const bill = JSON.parse(await run.billing()).data.billing.find(
        (row: { taskId: string }) => row.taskId === taskId,
      );
      expect(bill.chargedCredits).toBe(units || null);
      if (state === "disagree") expect(bill.status).toBe("settled");
      if (state === "stale") {
        expect(bill.status).toBe("retrying");
        expect(JSON.parse(await run.alerts()).data.items).toContainEqual(
          expect.objectContaining({
            taskId,
            reasons: expect.arrayContaining(["priceRetry"]),
          }),
        );
      }
      if (state === "preprod" && onSplitLayout) {
        const response = await w.request(
          "/transactions?scope=workspace&taskId=" + taskId,
          w.preprodKey,
        );
        expect(JSON.parse(response).data).toMatchObject([
          { id: transactionId, network: "preprod" },
        ]);
      }
    },
    60_000,
  );
  it("counts the linked amounts in the bot’s activity window", async () => {
    const { coworkerCredits } = JSON.parse(
      await readers(fixture(), "agree").activity(),
    );
    expect(coworkerCredits).toEqual(
      expect.arrayContaining([
        { name: "Fixture", credits: 650 },
        { name: "Unassigned", credits: 650 },
      ]),
    );
  });

  it.runIf(onSplitLayout)(
    "keeps a tagged receipt shared while Preprod is off",
    async () => {
      const w = fixture();
      const event = await prisma.taskEvent.findFirstOrThrow({
        where: { taskId: w.tasks.get("worker-preprod")! },
      });
      const env = config.getEnv();
      const preprodLinks =
        createNetworkScope("preprod").networkTable("task_event_charge");
      const off = vi
        .spyOn(config, "getEnv")
        .mockReturnValue({ ...env, NETWORK_PREPROD_ENABLED: false });
      try {
        await prisma
          .$transaction(async (tx) => {
            await tx.$executeRaw`ALTER TABLE ${preprodLinks} RENAME TO charge_reader_off`;
            const [result] = await withTaskEventTransactions(tx, [event]);
            expect(result).toMatchObject({
              transactionId: null,
              transaction: null,
            });
            // Rollback restores the table name.
            throw new Error("restore fixture table");
          })
          .catch((error) => {
            expect(error.message).toBe("restore fixture table");
          });
        expect(
          JSON.parse(await readers(w, "preprod").events()).data[0]
            .transactionId,
        ).toBeNull();
      } finally {
        off.mockRestore();
      }
    },
  );
  it.runIf(onSplitLayout)(
    "selects only the ledger event eligible on the billing Network",
    async () => {
      const w = fixture();
      const id = w.tasks.get("worker-preprod")!;
      const event = await prisma.taskEvent.findFirstOrThrow({
        where: { taskId: id },
      });
      const main = createNetworkScope("mainnet");
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`INSERT INTO ${main.networkTable("task_event_charge")} ("taskEventId",network,"transactionId") VALUES (${event.id},'mainnet',${event.transactionId})`;
      });
      try {
        expect(JSON.parse(await readers(w, "preprod").ledger()).data).toEqual(
          [],
        );
      } finally {
        await main.networkDb.taskEventCharge.deleteMany({
          where: { taskEventId: event.id },
        });
      }
    },
  );
  it("the rollback rule", async () => {
    const w = fixture();
    expect(
      JSON.parse(await readers(w, "old").events()).data[0].transactionId,
    ).toBeNull();
  });
});
