import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Network } from "@/lib/network";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import { checkDelegationReader } from "@/test-fixtures/delegation-job-reader";

import {
  NETWORK_TO_SHARED_KEYS,
  SHARED_TO_NETWORK_KEYS,
} from "./crossing-keys";

const ON_POSTGRES =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

async function plantNetworkOrphans(
  tx: Prisma.TransactionClient,
  network: Network,
  workspace: string,
  transaction: string,
  job: string,
): Promise<void> {
  const missing = randomUUID();
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "Transaction")} (id, "updatedAt", amount, "userId", "organizationId")
    VALUES (${transaction}, now(), 1, ${missing}, ${missing}),
           (gen_random_uuid(), now(), 1, NULL, NULL)`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "credit_bucket")}
      (id, "updatedAt", amount, "sourceTransactionId", "userId", "organizationId", "projectId")
    VALUES (gen_random_uuid(), now(), 1, gen_random_uuid(), ${missing}, NULL, ${missing}::uuid),
           (gen_random_uuid(), now(), 1, gen_random_uuid(), NULL, ${missing}, NULL)`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "UserAgentRating")}
      (id, "updatedAt", rating, "userId", "agentId")
    VALUES (gen_random_uuid(), now(), 4, ${missing}, gen_random_uuid())`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "Job")}
      (id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId", "ownerId",
       "creatorUserId", "organizationId", "projectId", "taskId", "creatorCoworkerId", "creatorSokoBotId")
    VALUES
      (${job}, now(), ${missing}, gen_random_uuid(), 'FREE', ${missing}::uuid, ${missing},
       ${missing}, ${missing}, ${missing}::uuid, ${missing}, NULL, NULL),
      (gen_random_uuid(), now(), ${missing}, gen_random_uuid(), 'FREE', ${workspace}::uuid, NULL,
       NULL, NULL, NULL, NULL, ${missing}, NULL),
      (gen_random_uuid(), now(), ${missing}, gen_random_uuid(), 'FREE', ${workspace}::uuid, NULL,
       NULL, NULL, NULL, NULL, NULL, ${missing}::uuid)`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "coworker_usage")}
      (id, "updatedAt", "idempotencyKey", "coworkerId", "userId", "organizationId", cents, "transactionId")
    VALUES (gen_random_uuid(), now(), gen_random_uuid(), ${missing}, ${missing}, ${missing}, 1, ${transaction})`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "soko_bot_usage")}
      (id, "updatedAt", "idempotencyKey", "sokoBotId", "userId", "organizationId", cents, "transactionId")
    VALUES (gen_random_uuid(), now(), gen_random_uuid(), ${missing}::uuid, ${missing}, ${missing}, 1, ${transaction})`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "task_payment_claim")}
      (id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "transactionId", "taskEventId")
    VALUES (gen_random_uuid(), now(), 'preprod', gen_random_uuid(), '{}'::jsonb, ${transaction}, ${missing})`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "task_x402_payment")}
      (id, "updatedAt", "idempotencyKey", "caip2Network", asset, amount, "payTo", "taskId",
       "agentId", "transactionId", "taskEventId")
    VALUES (gen_random_uuid(), now(), gen_random_uuid(), 'test', 'test', '1', 'test', ${missing},
       ${missing}, ${transaction}, ${missing})`;
  const schedule = randomUUID();
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "soko_bot_schedule")}
      (id, "updatedAt", "sokoBotId", "workspaceId", name, timezone, "cronExpression",
       prompt, "nextRunAt", "taskId", "requestedByUserId")
    VALUES (${schedule}::uuid, now(), ${missing}::uuid, ${missing}::uuid, 'test', 'UTC', '* * * * *',
      'test', now(), ${missing}, ${missing})`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "soko_bot_schedule_run")}
      (id, "updatedAt", "scheduleId", "turnId", "scheduledFor")
    VALUES (gen_random_uuid(), now(), ${schedule}::uuid, ${missing}::uuid, now())`;
  // The event exists, untagged: only a check on both of the key's columns
  // finds that no event (id, network) matches this link.
  const untagged = randomUUID();
  await tx.$executeRaw`
    INSERT INTO ${sharedTable("taskEvent")} (id, "updatedAt", "taskId")
    VALUES (${untagged}, now(), gen_random_uuid())`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "task_event_charge")} ("taskEventId", network, "transactionId")
    VALUES (${untagged}, ${network}, ${transaction})`;
  const delegation = uuidv7();
  await tx.$executeRaw`
    INSERT INTO ${sharedTable("soko_bot_delegation")} (id, "updatedAt", "turnId", "toolCallId", kind, action, "jobId")
    VALUES (${delegation}::uuid, now(), ${uuidv7()}::uuid, ${uuidv7()}, 'JOB', 'test', ${network === "mainnet" ? job : null})`;
  await tx.$executeRaw`
    INSERT INTO ${netTable(network, "soko_bot_delegation_job")} ("delegationId", network, "jobId")
    VALUES (${delegation}::uuid, ${network}, ${job})`;
}

async function plantTaggedSharedOrphans(
  tx: Prisma.TransactionClient,
  tag: "preprod" | null,
  transaction: string,
  job: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO ${sharedTable("taskEvent")} (id, "updatedAt", "taskId", "transactionId", network)
    VALUES (gen_random_uuid(), now(), gen_random_uuid(), ${transaction}, ${tag})`;
  await tx.$executeRaw`
    INSERT INTO ${sharedTable("soko_bot_delegation")}
      (id, "updatedAt", "turnId", "toolCallId", kind, action, "jobId", network)
    VALUES (gen_random_uuid(), now(), gen_random_uuid(), gen_random_uuid(), 'JOB', 'test', ${job}, ${tag})`;
}

async function plantMainnetOnlySharedOrphans(
  tx: Prisma.TransactionClient,
  transaction: string,
  job: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO ${sharedTable("competitor_check")} (id, "projectId", day, "transactionId")
    VALUES (gen_random_uuid(), gen_random_uuid(), '2026-11-27', ${transaction})`;
  await tx.$executeRaw`
    INSERT INTO ${sharedTable("project_image_job")}
      (id, "updatedAt", "projectId", "workspaceId", "requestedByUserId", kind, model,
       prompt, settings, "idempotencyKey", "transactionId", "refundTransactionId")
    VALUES (gen_random_uuid(), now(), gen_random_uuid(), gen_random_uuid(), 'test', 'GENERATE',
      'test', 'test', '{}'::jsonb, gen_random_uuid(), ${transaction}, ${transaction})`;
  await tx.$executeRaw`
    INSERT INTO ${sharedTable("seo_audit_chat_turn")}
      (id, "auditId", "userId", "idempotencyKey", "requestHash", question, "scopeSnapshot",
       model, "leaseExpiresAt", "transactionId")
    VALUES (gen_random_uuid(), gen_random_uuid(), 'test', gen_random_uuid(), 'test', 'test',
      '{}'::jsonb, 'test', now(), ${transaction})`;
  await tx.$executeRaw`
    INSERT INTO ${sharedTable("jobShare")} (id, "updatedAt", token, "jobId")
    VALUES (gen_random_uuid(), now(), gen_random_uuid(), ${job})`;
}

describe.runIf(ON_POSTGRES)("crossing key orphan check", () => {
  let prisma: typeof import("./prisma").default;
  let countOrphans: typeof import("./crossing-key-orphans").countCrossingKeyOrphans;

  beforeAll(async () => {
    vi.stubEnv("NETWORK_PREPROD_ENABLED", onSplitLayout ? "true" : "false");
    ({ default: prisma } = await import("./prisma"));
    ({ countCrossingKeyOrphans: countOrphans } = await import(
      "./crossing-key-orphans"
    ));
  });

  afterAll(() => vi.unstubAllEnvs());

  it("retains the physical Task event debit key on the shared layout", async () => {
    const [key] = SHARED_TO_NETWORK_KEYS.filter(
      ([child, columns]) =>
        child === "taskEvent" && columns.join(",") === "transactionId",
    );
    expect(key).toEqual([
      "taskEvent",
      ["transactionId"],
      "Transaction",
      "SetNull",
      "Cascade",
      true,
      [],
      "tagged",
    ]);
    const rows = await prisma.$queryRaw`
      SELECT c.convalidated, c.confdeltype::text AS deletion, c.confupdtype::text AS update,
        array(SELECT attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(num, ord)
          JOIN pg_attribute ON attrelid = c.conrelid AND attnum=k.num ORDER BY ord) AS child,
        array(SELECT attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(num, ord)
          JOIN pg_attribute ON attrelid = c.confrelid AND attnum=k.num ORDER BY ord) AS parent,
        NOT a.attnotnull AS nullable
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
      WHERE c.conrelid = to_regclass(${sharedTable("taskEvent").sql})
        AND c.confrelid = to_regclass(${netTable("mainnet", "Transaction").sql})
        AND c.conname='taskEvent_transactionId_fkey'`;
    expect(rows).toEqual(
      onSplitLayout
        ? []
        : [
            {
              convalidated: true,
              deletion: "n",
              update: "c",
              child: ["transactionId"],
              parent: ["id"],
              nullable: true,
            },
          ],
    );
  });

  it("reports zero for every key on a consistent database in a read-only transaction", async () => {
    const statements: { text: string; values: unknown[] }[] = [];
    const counts = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const trace = recordStatements();
      try {
        return await countOrphans(tx);
      } finally {
        trace.restore();
        trace.texts.forEach((text, i) =>
          statements.push({ text, values: trace.statements[i] }),
        );
      }
    });
    const check = new Client({ connectionString: process.env.DATABASE_URL });
    await check.connect();
    try {
      await checkDelegationReader(check, statements);
    } finally {
      await check.end();
    }
    expect(counts).toHaveLength(
      (NETWORK_TO_SHARED_KEYS.length + SHARED_TO_NETWORK_KEYS.length - 2) *
        (onSplitLayout ? 2 : 1),
    );
    for (const row of counts) {
      expect(row.count, `${row.network} ${row.key}`).toBe(0n);
    }
  });

  it("finds one orphan per applicable key in the correct Network", async () => {
    const rollback = new Error("Roll back orphan fixtures");
    const workspace = randomUUID();
    const mainnet = { transaction: randomUUID(), job: randomUUID() };
    const preprod = { transaction: randomUUID(), job: randomUUID() };
    await expect(
      prisma.$transaction(async (tx) => {
        // The migrated layout and the current CI split both retain the foreign
        // keys. Bypass them during seeding on this transaction alone.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`
        INSERT INTO ${sharedTable("workspace")} (id, "updatedAt", "userId")
        VALUES (${workspace}::uuid, now(), gen_random_uuid())`;
        await plantNetworkOrphans(
          tx,
          "mainnet",
          workspace,
          mainnet.transaction,
          mainnet.job,
        );
        if (onSplitLayout) {
          const counts = await countOrphans(tx);
          expect(
            counts
              .filter(({ key }) => key === "Transaction.userId")
              .map(({ network, count }) => [network, count]),
          ).toEqual([
            ["mainnet", 1n],
            ["preprod", 0n],
          ]);
          await plantNetworkOrphans(
            tx,
            "preprod",
            workspace,
            preprod.transaction,
            preprod.job,
          );
          await plantTaggedSharedOrphans(
            tx,
            "preprod",
            mainnet.transaction,
            mainnet.job,
          );
        }
        // Each tagged orphan on the split layout has a parent on the other
        // Network. The preprod IDs are absent in public on today's layout.
        await plantTaggedSharedOrphans(
          tx,
          null,
          preprod.transaction,
          preprod.job,
        );
        await plantTaggedSharedOrphans(
          tx,
          null,
          mainnet.transaction,
          mainnet.job,
        );
        await plantMainnetOnlySharedOrphans(tx, randomUUID(), randomUUID());
        await plantMainnetOnlySharedOrphans(
          tx,
          mainnet.transaction,
          mainnet.job,
        );
        await tx.$executeRaw`SET LOCAL session_replication_role = origin`;

        const counts = await countOrphans(tx);
        const networkKeys = NETWORK_TO_SHARED_KEYS.map(
          ([child, [column]]) => `${child}.${column}`,
        );
        const sharedKeys = SHARED_TO_NETWORK_KEYS.map(
          ([child, [column]]) => `${child}.${column}`,
        ).filter(
          (key) =>
            !["taskEvent.transactionId", "soko_bot_delegation.jobId"].includes(
              key,
            ),
        );
        expect(
          counts.some((row) =>
            ["taskEvent.transactionId", "soko_bot_delegation.jobId"].includes(
              row.key,
            ),
          ),
        ).toBe(false);
        const taggedKeys = SHARED_TO_NETWORK_KEYS.filter(
          (key) => key[7] === "tagged",
        ).map(([child, [column]]) => `${child}.${column}`);
        expect(
          Object.fromEntries(
            counts.map(({ network, key, count }) => [
              `${network}/${key}`,
              count,
            ]),
          ),
        ).toEqual({
          ...Object.fromEntries(
            [...networkKeys, ...sharedKeys].map((key) => [
              `mainnet/${key}`,
              1n,
            ]),
          ),
          ...(onSplitLayout
            ? Object.fromEntries([
                ...networkKeys.map((key) => [`preprod/${key}`, 1n]),
                ...sharedKeys.map((key) => [
                  `preprod/${key}`,
                  taggedKeys.includes(key) ? 1n : 0n,
                ]),
              ])
            : {}),
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
