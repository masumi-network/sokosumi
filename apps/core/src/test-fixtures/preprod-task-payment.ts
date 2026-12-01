/**
 * Fixtures of the Preprod Task payment tests (ticket 29, slice 3c): a
 * Coworker, payers and Tasks, a Cardano payment, Preprod's pause and
 * generation rows, each Network's money rows of a payer, and a watcher that
 * waits until PostgreSQL reports a session blocked by another. PostgreSQL
 * test files only, on the split layout.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { TaskVisibility } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { convertCreditsToCents } from "@sokosumi/utils";
import { Client } from "pg";
import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { NETWORK_HEADER } from "@/middleware/network-scope";
import { fixtureChargeIds } from "@/test/charge-link";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  type createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

export const NETWORKS = ["mainnet", "preprod"] as const satisfies Network[];
/** The Networks Core may open in this run: Preprod is off on today's layout. */
const OPEN: readonly Network[] = onSplitLayout ? NETWORKS : ["mainnet"];
export const credits = (value: number) => convertCreditsToCents(value);
/** One unit of the payment's asset costs 1 credit on Mainnet and 3 on Preprod. */
export const RATE = { mainnet: credits(1), preprod: credits(3) };
const DAY = 86_400_000;

export const networkDb = (network: Network) =>
  createNetworkScope(network).networkDb;

/** What a file made, removed by `removeMade`. */
export function made() {
  return {
    userIds: [] as string[],
    vendorIds: [] as string[],
    taskIds: [] as string[],
    removals: [] as (() => Promise<unknown>)[],
  };
}
type Made = ReturnType<typeof made>;

/** A whitelisted Coworker that works on Tasks, with its key. */
export async function coworkerOf(record: Made) {
  const key = await createCoworkerKey();
  record.vendorIds.push(key.vendorId);
  const row = await prisma.coworker.findFirstOrThrow({
    where: { vendorId: key.vendorId },
  });
  await prisma.coworker.update({
    where: { id: row.id },
    data: { capabilities: ["tasks"], isWhitelisted: true },
  });
  return { id: row.id, token: key.token };
}

/** A credit cost on each Network for a unit, a new one unless given, each its own rate. */
export async function creditCosts(
  record: Made,
  networks: readonly Network[] = NETWORKS,
  unit = randomBytes(30).toString("hex"),
) {
  for (const network of networks) {
    const scope = createNetworkScope(network);
    const id = randomUUID();
    const write = (remove: boolean) =>
      scope.netTransaction(async (tx) => {
        // shortcut: the unit trigger calls `public.canonical_credit_cost_unit`,
        // which the split layout moved to `shared`; drop this line with ticket 19.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        if (remove) await tx.creditCost.deleteMany({ where: { id } });
        else
          await tx.creditCost.create({
            data: { id, unit, centsPerUnit: RATE[network] },
          });
      }, "Fixture conflict");
    record.removals.push(() => write(true));
    await write(false);
  }
  return unit;
}

/** A person with Preprod access and Mainnet credits, in a personal workspace. */
export async function owner(record: Made, mainnetCredits = 10) {
  const user = await createPasswordUser("Preprod Task payment fixture");
  record.userIds.push(user.id);
  await prisma.user.update({
    where: { id: user.id },
    data: { preprodEnabled: true },
  });
  const workspace = await createPersonalWorkspace(user.id);
  for (const network of OPEN) {
    await networkDb(network).creditBucket.deleteMany({
      where: { userId: user.id },
    });
    await networkDb(network).transaction.deleteMany({
      where: { userId: user.id },
    });
  }
  if (mainnetCredits > 0) {
    const cents = credits(mainnetCredits);
    await networkDb("mainnet").transaction.create({
      data: {
        amount: cents,
        userId: user.id,
        sourceCreditBucket: {
          create: {
            amount: cents,
            userId: user.id,
            expiresAt: new Date(Date.now() + 10 * DAY),
          },
        },
      },
    });
  }
  return { id: user.id, workspaceId: workspace.id };
}

export async function task(
  record: Made,
  payer: { id: string; workspaceId: string },
  coworkerId: string,
  status: "RUNNING" | "COMPLETED" = "RUNNING",
) {
  const created = await prisma.task.create({
    data: {
      ownerId: payer.id,
      creatorUserId: payer.id,
      workspaceId: payer.workspaceId,
      assigneeId: coworkerId,
      name: "Preprod Task payment fixture",
      status,
      visibility: TaskVisibility.PUBLIC,
    },
  });
  record.taskIds.push(created.id);
  return created.id;
}

/** A Cardano V1 payment of one unit, optionally naming its Network. */
export function payment(
  unit: string,
  source?: "Mainnet" | "Preprod",
  reference?: string,
) {
  return {
    blockchainIdentifier: reference ?? randomBytes(20).toString("hex"),
    identifierFromPurchaser: "aabbccddeeff00112233",
    agentIdentifier:
      "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f7773756d6d617279426f74",
    sellerVkey: "0bde475ace6b116298363b268309fa62172f7208625a9a83eeaffdbd",
    submitResultTime: "1775681853000",
    payByTime: "1775737949000",
    unlockTime: "1775763149000",
    externalDisputeUnlockTime: "1775784749000",
    inputHash:
      "3b2d456a720bf5b3e2cc2cebaea9f9a937cd8b4d64267da3271bca937cb56af1",
    Amounts: [{ amount: "1", unit }],
    ...(source && {
      PaymentSource: {
        network: source,
        policyId: "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f77",
        smartContractAddress:
          source === "Mainnet"
            ? "addr1_fixture_contract"
            : "addr_test1_fixture_contract",
      },
    }),
  };
}

export interface Answer {
  status: number;
  body: { data?: Record<string, unknown>; kind?: string; message?: string };
}

/** Sends one Task event of the Coworker; its background work is the caller's. */
export async function send(
  app: ReturnType<typeof createCoreApp>,
  token: string,
  taskId: string,
  body: unknown,
  network?: Network,
  mode = "",
): Promise<Answer> {
  const response = await app.request(
    `${ORIGIN}/v1/tasks/${taskId}/events${mode}`,
    {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...(network && { [NETWORK_HEADER]: network }),
      },
      body: JSON.stringify(body),
    },
  );
  return { status: response.status, body: await response.json() };
}

/** Preprod's pause and generation rows as given; `null` removes a row. */
export async function setControl(
  pause: string | null,
  generation: string | null,
) {
  for (const [key, value] of [
    [PREPROD_PAUSE_KEY, pause],
    [PREPROD_GENERATION_KEY, generation],
  ] as const) {
    if (value === null) {
      await prisma.syncMetadata.deleteMany({ where: { key } });
      continue;
    }
    await prisma.syncMetadata.upsert({
      where: { key },
      create: { key, cursorId: value, lastSyncedAt: new Date() },
      update: { cursorId: value },
    });
  }
}

/** Puts both control rows back as they were, after the file. */
export async function keepControl(record: Made) {
  const kept = await prisma.syncMetadata.findMany({
    where: { key: { in: [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY] } },
  });
  record.removals.push(async () => {
    await prisma.syncMetadata.deleteMany({
      where: { key: { in: [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY] } },
    });
    for (const row of kept) await prisma.syncMetadata.create({ data: row });
  });
}

/** Every money row of a payer on one Network, every column. */
export async function rows(network: Network, userId: string) {
  const db = networkDb(network);
  return {
    transactions: await db.transaction.findMany({
      where: { userId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    buckets: await db.creditBucket.findMany({ where: { userId } }),
    consumptions: await db.creditConsumption.findMany({
      where: { transaction: { userId } },
    }),
    claims: await db.taskPaymentClaim.findMany({
      where: { transaction: { userId } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  };
}

/** A Task with its events, and the payer's rows on both Networks. */
export async function world(userId: string, taskId: string) {
  return {
    task: await prisma.task.findUniqueOrThrow({ where: { id: taskId } }),
    events: await fixtureChargeIds(
      await prisma.taskEvent.findMany({
        where: { taskId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    ),
    mainnet: await rows("mainnet", userId),
    // Today's layout has no Preprod tables of its own: nothing to read.
    preprod: onSplitLayout
      ? await rows("preprod", userId)
      : { transactions: [], buckets: [], consumptions: [], claims: [] },
  };
}

/** Rows a reference has in either Network's claim table (raw SQL, every column). */
export async function claimsOf(reference: string) {
  const out: Record<string, unknown[]> = {};
  for (const network of NETWORKS) {
    out[network] = await prisma.$queryRaw`
      SELECT * FROM ${createNetworkScope(network).networkTable("task_payment_claim")}
      WHERE "blockchainIdentifier" = ${reference.toLowerCase()}`;
  }
  return out;
}

/** The id of the PostgreSQL transaction that wrote a row (`xmin`). */
export async function writerOf(
  table: "Transaction" | "task_payment_claim" | "taskEvent",
  id: string,
  network: Network,
) {
  const name =
    table === "taskEvent"
      ? sharedTable("taskEvent")
      : createNetworkScope(network).networkTable(table);
  const [row] = await prisma.$queryRaw<{ xmin: string }[]>`
    SELECT xmin::text AS xmin FROM ${name} WHERE id = ${id}`;
  if (!row) throw new Error(`No ${table} row ${id}`);
  return row.xmin;
}

/** A client of its own, outside Core's pool. */
export async function client() {
  const connection = new Client({ connectionString: process.env.DATABASE_URL });
  await connection.connect();
  return connection;
}

/**
 * Waits until PostgreSQL reports a session blocked by `holder`; the time it
 * took. Throws after 10 s.
 */
export async function waiterOn(watch: Client, holder: number) {
  const started = Date.now();
  for (let tries = 0; tries < 400; tries += 1) {
    const { rows: found } = await watch.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))`,
      [holder],
    );
    if ((found[0] as { n: number }).n > 0) return Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`No session waited for backend ${holder}`);
}

/**
 * The operator's real raise (`raisePreprodGeneration`), held between its
 * fence and its commit: a session of its own locks the generation row, so the
 * raise takes the pause row's update and then waits on that lock. `commit`
 * lets the raise finish; it resolves to the raised generation.
 */
export async function heldRaise(raise: () => Promise<number>, watch: Client) {
  const holder = await client();
  const {
    rows: [self],
  } = await holder.query("SELECT pg_backend_pid() AS pid");
  await holder.query("BEGIN");
  await holder.query(
    `SELECT 1 FROM "${sharedSchema()}"."sync_metadata" WHERE "key" = $1 FOR UPDATE`,
    [PREPROD_GENERATION_KEY],
  );
  const raising = raise();
  await waiterOn(watch, self.pid);
  const {
    rows: [raiser],
  } = await watch.query(
    `SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`,
    [self.pid],
  );
  return {
    /** The raise's backend, which holds the pause row's update. */
    pid: (raiser as { pid: number }).pid,
    commit: async () => {
      await holder.query("ROLLBACK");
      await holder.end();
      return raising;
    },
  };
}

/** A promise and the function that settles it. */
export function gate<T = void>() {
  let open!: (value: T) => void;
  const passed = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { open, passed };
}

/** The shared schema's name in this run (raw SQL in a held session). */
export const sharedSchema = () => testSchemaNames().DATABASE_SCHEMA_SHARED;

/** Removes everything a file made. */
export async function removeMade(record: Made) {
  for (const network of OPEN) {
    await networkDb(network).taskPaymentClaim.deleteMany({
      where: { transaction: { userId: { in: record.userIds } } },
    });
  }
  await prisma.task.deleteMany({ where: { id: { in: record.taskIds } } });
  for (const network of OPEN) {
    await networkDb(network).creditConsumption.deleteMany({
      where: { transaction: { userId: { in: record.userIds } } },
    });
    await networkDb(network).creditBucket.deleteMany({
      where: { userId: { in: record.userIds } },
    });
    await networkDb(network).transaction.deleteMany({
      where: { userId: { in: record.userIds } },
    });
  }
  for (const remove of record.removals.reverse()) await remove();
  await prisma.notification.deleteMany({
    where: { userId: { in: record.userIds } },
  });
  await prisma.workspace.deleteMany({
    where: { userId: { in: record.userIds } },
  });
  await prisma.subscription.deleteMany({
    where: { referenceId: { in: record.userIds } },
  });
  await prisma.user.deleteMany({ where: { id: { in: record.userIds } } });
  await prisma.coworker.deleteMany({
    where: { vendorId: { in: record.vendorIds } },
  });
  await prisma.vendor.deleteMany({ where: { id: { in: record.vendorIds } } });
}
