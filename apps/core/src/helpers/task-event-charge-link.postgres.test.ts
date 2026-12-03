/**
 * `linkTaskEventCharge` alone, on a real transaction of a real PostgreSQL, on
 * both layouts (ticket 54, slice 2): the one statement it sends and the row
 * it writes, and what the database refuses, each with its SQLSTATE and with
 * the transaction aborted afterwards, so nothing of it commits.
 *
 * This file holds the helper to the statement `@/test/charge-link` finds in
 * every other recording by its digest.
 *
 * Before the first case the database holds charged events of the shape
 * releases before the link wrote (`seedChargesWithoutLinks`): no tag and no
 * link, tagged `mainnet` and no link. On the split layout every debit and
 * every event id of a case is also a debit's id on the other Network.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/helpers/task-event-charge-link.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// fixtures load the `/v1` router, which needs it on the ones
// `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  await useHistoricalTaskEventDatabase();
});

// Before any import reads the environment: Preprod is on in the split run only.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
});

vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  const { observePool } = await import("@/test/spend-comparison");
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      observePool(pool);
      actual.attachDatabasePool(pool);
    },
  };
});

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import {
  assertCurrentChargeLinks,
  chargeLinkDigest,
  chargeLinkNetwork,
  chargeLinksOf,
  LINK_NETWORKS,
  seedChargesWithoutLinks,
} from "@/test/charge-link";
import {
  observing,
  statementDigest,
  statements,
} from "@/test/spend-comparison";
import { onSplitLayout } from "@/test/split-layout";
import {
  coworkerOf,
  made,
  networkDb,
  owner,
  removeMade,
  task,
} from "@/test-fixtures/preprod-task-payment";

import { linkTaskEventCharge } from "./task-event-charge.js";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const record = made();
let payer: { id: string; workspaceId: string };
let taskId: string;
let started: Date;
let unlinked: Awaited<ReturnType<typeof seedChargesWithoutLinks>>;

const NO_LINKS = Object.fromEntries(
  LINK_NETWORKS.map((network) => [network, []]),
);
const other = (network: Network): Network =>
  network === "mainnet" ? "preprod" : "mainnet";

/** A debit under `id` on each of the Networks. */
async function debit(id: string, networks: readonly Network[]) {
  for (const network of networks) {
    await networkDb(network).transaction.create({
      data: { id, amount: -1n, userId: payer.id },
    });
  }
  return id;
}

/**
 * A charged Task event with the tag, its debit on the Network in its column.
 * On the split layout the other Network holds a debit under the same id, and
 * both hold a debit under the event's id. `before` makes it a day old, as a
 * charge written before the link existed.
 */
async function charged(
  tag: Network | null,
  network: Network,
  age: "new" | "before" = "new",
) {
  const transactionId = await debit(randomUUID(), [
    ...new Set([network, ...LINK_NETWORKS]),
  ]);
  const event = await prisma.taskEvent.create({
    data: {
      taskId,
      network: tag,
      ...(age === "before" && {
        createdAt: new Date(Date.now() - 86_400_000),
      }),
    },
    select: { id: true },
  });
  if (onSplitLayout) await debit(event.id, LINK_NETWORKS);
  return { taskEventId: event.id, transactionId };
}

const sqlState = (error: unknown) =>
  (
    error as {
      meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
    } | null
  )?.meta?.driverAdapterError?.cause?.originalCode ?? null;

/**
 * The link attempted after an earlier write of the same transaction: the
 * SQLSTATE that refused it, the SQLSTATE of the statement after it, and
 * whether the earlier write or any link of the event was committed.
 */
async function refusal(
  network: Network,
  link: { taskEventId: string; transactionId: string },
) {
  const scope = createNetworkScope(network);
  const earlier = `charge-link-${randomUUID()}`;
  const outcome = { link: null as unknown, next: null as unknown };
  try {
    await prisma
      .$transaction(async (tx) => {
        await tx.syncMetadata.create({
          data: { key: earlier, lastSyncedAt: new Date() },
        });
        outcome.link = await linkTaskEventCharge({ scope, tx, ...link }).then(
          () => "written",
          sqlState,
        );
        outcome.next = await tx.$queryRaw`SELECT 1`.then(
          () => "answered",
          sqlState,
        );
      })
      .catch(() => undefined);
    return {
      ...outcome,
      earlierWriteCommitted: await prisma.syncMetadata.count({
        where: { key: earlier },
      }),
    };
  } finally {
    await prisma.syncMetadata.deleteMany({ where: { key: earlier } });
  }
}

describe.runIf(enabled)("linkTaskEventCharge", () => {
  beforeAll(async () => {
    const coworker = await coworkerOf(record);
    payer = await owner(record, 0);
    taskId = await task(record, payer, coworker.id);
    unlinked = await seedChargesWithoutLinks(taskId, payer.id);
    record.removals.push(unlinked.remove);
    started = new Date();
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    await removeMade(record);
  }, SETUP_TIMEOUT);

  it.each(LINK_NETWORKS)(
    "sends one statement and writes one row on %s: the event's id, the scope's Network and the debit",
    async (network) => {
      const link = await charged(network, network);
      const scope = createNetworkScope(network);
      const { outcome, log } = await observing(() =>
        prisma.$transaction((tx) =>
          linkTaskEventCharge({ scope, tx, ...link }),
        ),
      );
      expect(outcome).toBeUndefined();
      const sent = statements(log, { asSent: true });
      expect(sent.outsideTransactions).toEqual([]);
      expect(sent.transactions).toHaveLength(1);
      const [transaction] = sent.transactions;
      expect(
        transaction?.map(({ sql }) =>
          chargeLinkNetwork(sql) ? statementDigest(sql) : sql,
        ),
      ).toEqual(["BEGIN", chargeLinkDigest(network), "COMMIT"]);
      expect(transaction?.[1]?.values).toEqual([
        link.taskEventId,
        network,
        link.transactionId,
      ]);
      // Its own Network's table only, also where the other Network holds the
      // same debit id and a debit under the event's id.
      expect(await chargeLinksOf([link.taskEventId])).toEqual({
        ...NO_LINKS,
        [network]: [link],
      });
    },
  );

  it.each(LINK_NETWORKS)(
    "is refused on %s for an event without a tag, an event of the other Network, a missing debit and a second link, and aborts the transaction",
    async (network) => {
      const untagged = await charged(null, network, "before");
      const otherNetworks = await charged(other(network), network, "before");
      const noDebit = {
        ...(await charged(network, network, "before")),
        transactionId: randomUUID(),
      };
      const twice = await charged(network, network);
      const scope = createNetworkScope(network);
      await prisma.$transaction((tx) =>
        linkTaskEventCharge({ scope, tx, ...twice }),
      );

      const foreignKey = {
        link: "23503",
        next: "25P02",
        earlierWriteCommitted: 0,
      };
      expect({
        untagged: await refusal(network, untagged),
        otherNetworks: await refusal(network, otherNetworks),
        noDebit: await refusal(network, noDebit),
        twice: await refusal(network, twice),
      }).toEqual({
        untagged: foreignKey,
        otherNetworks: foreignKey,
        noDebit: foreignKey,
        twice: { ...foreignKey, link: "23505" },
      });
      expect(
        await chargeLinksOf(
          [untagged, otherNetworks, noDebit, twice].map(
            (link) => link.taskEventId,
          ),
        ),
      ).toEqual({ ...NO_LINKS, [network]: [twice] });
    },
  );

  it("leaves every link equal to its event, and the charges of earlier releases unlinked", async () => {
    await assertCurrentChargeLinks(started, record.taskIds);
    expect(await chargeLinksOf(unlinked.eventIds)).toEqual(NO_LINKS);
  });
});
