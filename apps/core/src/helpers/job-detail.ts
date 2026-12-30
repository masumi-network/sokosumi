import {
  type Agent,
  type AgentMetadataOverride,
  type Blob,
  type Job,
  type JobEvent,
  type JobInput,
  type JobPurchase,
  type Link,
  type Organization,
  type Prisma,
  type PublicShare,
  type SharedDb,
  type Transaction,
  type User,
  type Workspace,
  workCreatorInclude,
  workspaceRelationInclude,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { internalServerError } from "@/helpers/error";
import { requireWrittenRow } from "@/helpers/prisma";
import type { NetworkScope } from "@/lib/db/network-scope";

/**
 * Loads full Job details on the split layout inside an open shared-side
 * transaction so the read sees the transaction's own snapshot and uses the
 * same connection (no Promise.all inside an interactive transaction).
 */
export async function readJobDetailsOnSplitTx(
  tx: SharedDb,
  scope: NetworkScope,
  id: string,
) {
  const [job] = await tx.$queryRaw<Job[]>`
    SELECT *
    FROM ${scope.networkTable("Job")}
    WHERE "id" = ${id}
    LIMIT 1
  `;
  if (!job) return null;

  const [agent] = await tx.$queryRaw<Agent[]>`
    SELECT *
    FROM ${scope.networkTable("Agent")}
    WHERE "id" = ${job.agentId}
    LIMIT 1
  `;
  if (!agent) {
    throw internalServerError(`Job ${job.id} has no agent`);
  }

  const [metadataOverride] = await tx.$queryRaw<AgentMetadataOverride[]>`
    SELECT *
    FROM ${scope.networkTable("AgentMetadataOverride")}
    WHERE "agentId" = ${agent.id}
    LIMIT 1
  `;

  const [rawTransaction] =
    job.transactionId !== null
      ? await tx.$queryRaw<Transaction[]>`
        SELECT *
        FROM ${scope.networkTable("Transaction")}
        WHERE "id" = ${job.transactionId}
        LIMIT 1
      `
      : [];
  const transaction = rawTransaction
    ? { ...rawTransaction, amount: BigInt(rawTransaction.amount) }
    : null;

  const [rawRefundedTransaction] =
    job.refundedTransactionId !== null
      ? await tx.$queryRaw<Transaction[]>`
        SELECT *
        FROM ${scope.networkTable("Transaction")}
        WHERE "id" = ${job.refundedTransactionId}
        LIMIT 1
      `
      : [];
  const refundedTransaction = rawRefundedTransaction
    ? {
        ...rawRefundedTransaction,
        amount: BigInt(rawRefundedTransaction.amount),
      }
    : null;

  const [purchase] = await tx.$queryRaw<JobPurchase[]>`
    SELECT *
    FROM ${scope.networkTable("jobPurchase")}
    WHERE "jobId" = ${job.id}
    LIMIT 1
  `;

  const events = await tx.$queryRaw<JobEvent[]>`
    SELECT *
    FROM ${scope.networkTable("jobEvent")}
    WHERE "jobId" = ${job.id}
    ORDER BY "createdAt" DESC
  `;

  const eventIds = events.map((event) => event.id);
  const inputs =
    eventIds.length > 0
      ? await tx.$queryRaw<JobInput[]>`
          SELECT *
          FROM ${scope.networkTable("jobInput")}
          WHERE "eventId" = ANY(${eventIds}::text[])
        `
      : [];
  const blobs =
    eventIds.length > 0
      ? await tx.$queryRaw<Blob[]>`
          SELECT *
          FROM ${scope.networkTable("blob")}
          WHERE "eventId" = ANY(${eventIds}::text[])
        `
      : [];
  const links =
    eventIds.length > 0
      ? await tx.$queryRaw<Link[]>`
          SELECT *
          FROM ${scope.networkTable("link")}
          WHERE "eventId" = ANY(${eventIds}::text[])
        `
      : [];

  const inputByEventId = new Map(inputs.map((input) => [input.eventId, input]));
  const blobsByEventId = new Map<string, Blob[]>();
  for (const blob of blobs) {
    const normalized: Blob = {
      ...blob,
      size: blob.size === null ? null : BigInt(blob.size),
    };
    const list = blobsByEventId.get(blob.eventId);
    if (list) list.push(normalized);
    else blobsByEventId.set(blob.eventId, [normalized]);
  }
  const linksByEventId = new Map<string, Link[]>();
  for (const link of links) {
    const list = linksByEventId.get(link.eventId);
    if (list) list.push(link);
    else linksByEventId.set(link.eventId, [link]);
  }

  const workspace = await tx.workspace.findUnique({
    where: { id: job.workspaceId },
    ...workspaceRelationInclude.workspace,
  });
  if (!workspace) {
    throw internalServerError(`Job ${job.id} has no workspace`);
  }

  const organization =
    job.organizationId !== null
      ? await tx.organization.findUnique({
          where: { id: job.organizationId },
        })
      : null;
  const owner =
    job.ownerId !== null
      ? await tx.user.findUnique({ where: { id: job.ownerId } })
      : null;
  const creatorUser =
    job.creatorUserId !== null
      ? job.creatorUserId === job.ownerId
        ? owner
        : await tx.user.findUnique({
            where: { id: job.creatorUserId },
            ...workCreatorInclude.creatorUser,
          })
      : null;
  const creatorCoworker =
    job.creatorCoworkerId !== null
      ? await tx.coworker.findUnique({
          where: { id: job.creatorCoworkerId },
          ...workCreatorInclude.creatorCoworker,
        })
      : null;
  const creatorSokoBot =
    job.creatorSokoBotId !== null
      ? await tx.sokoBot.findUnique({
          where: { id: job.creatorSokoBotId },
          ...workCreatorInclude.creatorSokoBot,
        })
      : null;
  const share =
    scope.network === "mainnet"
      ? await tx.publicShare.findUnique({ where: { jobId: job.id } })
      : null;

  return {
    ...job,
    workspace,
    organization,
    owner,
    creatorUser,
    creatorCoworker,
    creatorSokoBot,
    agent: {
      ...agent,
      metadataOverride: metadataOverride ?? null,
    },
    transaction,
    refundedTransaction,
    purchase: purchase ?? null,
    events: events.map((event) => ({
      ...event,
      input: inputByEventId.get(event.id) ?? null,
      blobs: blobsByEventId.get(event.id) ?? [],
      links: linksByEventId.get(event.id) ?? [],
    })),
    share,
  };
}

type DateFields<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends Date ? K : never;
}[keyof T];
type BigIntFields<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends bigint ? K : never;
}[keyof T];

/**
 * A row as `to_jsonb` wrote it, with its timestamps and bigints typed again.
 * Each record names every such field of `T` (the type checker refuses a
 * missing or extra one); the statement writes bigints as text, since JSON
 * numbers lose digits past 2^53.
 */
function rowFromJson<T>(
  json: unknown,
  dates: Record<DateFields<T>, true>,
  bigints: Record<BigIntFields<T>, true>,
): T {
  const row: Record<string, unknown> = { ...(json as Record<string, unknown>) };
  for (const field of Object.keys(dates)) {
    const value = row[field];
    // `timestamp(3)` without a zone, which Prisma reads as UTC.
    if (value !== null) row[field] = new Date(`${String(value)}Z`);
  }
  for (const field of Object.keys(bigints)) {
    const value = row[field];
    if (value === null) continue;
    if (typeof value !== "string") {
      throw internalServerError(`Field ${field} was not read as text`);
    }
    row[field] = BigInt(value);
  }
  return row as T;
}

interface RenamedJobRelations {
  agent: unknown;
  metadataOverride: unknown;
  transaction: unknown;
  refundedTransaction: unknown;
  purchase: unknown;
  events: (Record<string, unknown> & {
    input: unknown;
    blobs: unknown[];
    links: unknown[];
  })[];
  workspace: unknown;
  organization: unknown;
  owner: unknown;
  creatorUser: Prisma.UserGetPayload<
    typeof workCreatorInclude.creatorUser
  > | null;
  creatorCoworker: Prisma.CoworkerGetPayload<
    typeof workCreatorInclude.creatorCoworker
  > | null;
  creatorSokoBot: Prisma.SokoBotGetPayload<
    typeof workCreatorInclude.creatorSokoBot
  > | null;
  share: unknown;
}

const TRANSACTION_DATES = { createdAt: true, updatedAt: true } as const;

/**
 * Core's request limit: `maxDuration` of the Hono `index.js` function in
 * `apps/core/vercel.json`, in milliseconds (`job-detail.test.ts` fails if the
 * two differ). Vercel ends a request at that age, so a transaction deadline
 * this long, armed during the request, never fires before the platform ends
 * the request, and holds a connection no longer than a wait without one.
 */
export const CORE_REQUEST_LIMIT_MS = 300_000;

/**
 * Renames a Job on the split layout and reads its full details, as
 * `prisma.job.update({ include: jobInclude })` returns them on today's layout:
 * one batch transaction of two statements on one connection, Prisma's own
 * update of the Job and then the detail read keyed by the Job's id. The update
 * waits for the Job's row, sets `updatedAt` once it runs (after any wait for a
 * connection) and throws Prisma's P2025 for a Job gone by then, which rolls
 * the batch back before the read, as that update does. Prisma 8 answers null
 * instead, and `requireWrittenRow` refuses the same way. The read runs after it,
 * in a snapshot of its own that sees what the writer it waited for committed,
 * while the rename still holds the row. So a writer that commits after the
 * rename cannot change the response. Prisma arms a deadline on every batch
 * (5 s by default; that update has none); Core's request limit keeps it from
 * firing first.
 */
export async function renameJobReturningDetailsOnSplit(
  scope: NetworkScope,
  id: string,
  name: string | null,
) {
  const [written, [row]] = await scope.netBatch(
    (db) => [
      db.job.update({ where: { id }, data: { name }, select: { id: true } }),
      db.$queryRaw<(Job & { detail: RenamedJobRelations })[]>`
    WITH updated AS (
      SELECT * FROM ${scope.networkTable("Job")} WHERE "id" = ${id}
    )
    SELECT updated.*, jsonb_build_object(
      'agent', (
        SELECT to_jsonb(agent_row) FROM ${scope.networkTable("Agent")} AS agent_row
        WHERE agent_row."id" = updated."agentId"
      ),
      'metadataOverride', (
        SELECT to_jsonb(override_row)
        FROM ${scope.networkTable("AgentMetadataOverride")} AS override_row
        WHERE override_row."agentId" = updated."agentId"
        LIMIT 1
      ),
      'transaction', (
        SELECT to_jsonb(charge_row) || jsonb_build_object('amount', charge_row."amount"::text)
        FROM ${scope.networkTable("Transaction")} AS charge_row
        WHERE charge_row."id" = updated."transactionId"
      ),
      'refundedTransaction', (
        SELECT to_jsonb(refund_row) || jsonb_build_object('amount', refund_row."amount"::text)
        FROM ${scope.networkTable("Transaction")} AS refund_row
        WHERE refund_row."id" = updated."refundedTransactionId"
      ),
      'purchase', (
        SELECT to_jsonb(purchase_row) FROM ${scope.networkTable("jobPurchase")} AS purchase_row
        WHERE purchase_row."jobId" = updated."id"
        LIMIT 1
      ),
      'events', COALESCE((
        SELECT jsonb_agg(
          to_jsonb(event_row) || jsonb_build_object(
            'input', (
              SELECT to_jsonb(input_row) FROM ${scope.networkTable("jobInput")} AS input_row
              WHERE input_row."eventId" = event_row."id"
              LIMIT 1
            ),
            'blobs', COALESCE((
              SELECT jsonb_agg(to_jsonb(blob_row) || jsonb_build_object('size', blob_row."size"::text))
              FROM ${scope.networkTable("blob")} AS blob_row
              WHERE blob_row."eventId" = event_row."id"
            ), '[]'::jsonb),
            'links', COALESCE((
              SELECT jsonb_agg(to_jsonb(link_row)) FROM ${scope.networkTable("link")} AS link_row
              WHERE link_row."eventId" = event_row."id"
            ), '[]'::jsonb)
          )
          -- The order of jobWithEvents, and none for blobs and links, as
          -- Prisma reads them: events with equal createdAt have no order in either.
          ORDER BY event_row."createdAt" DESC
        )
        FROM ${scope.networkTable("jobEvent")} AS event_row
        WHERE event_row."jobId" = updated."id"
      ), '[]'::jsonb),
      'workspace', (
        SELECT to_jsonb(workspace_row) || jsonb_build_object('organization', (
          SELECT jsonb_build_object('id', org."id", 'name', org."name", 'slug', org."slug")
          FROM ${sharedTable("organization")} AS org
          WHERE org."id" = workspace_row."organizationId"
        ))
        FROM ${sharedTable("workspace")} AS workspace_row
        WHERE workspace_row."id" = updated."workspaceId"
      ),
      'organization', (
        SELECT to_jsonb(org_row) FROM ${sharedTable("organization")} AS org_row
        WHERE org_row."id" = updated."organizationId"
      ),
      'owner', (
        SELECT to_jsonb(owner_row) FROM ${sharedTable("user")} AS owner_row
        WHERE owner_row."id" = updated."ownerId"
      ),
      'creatorUser', (
        SELECT jsonb_build_object('id', creator."id", 'name', creator."name", 'image', creator."image")
        FROM ${sharedTable("user")} AS creator
        WHERE creator."id" = updated."creatorUserId"
      ),
      'creatorCoworker', (
        SELECT jsonb_build_object(
          'id', coworker."id", 'name', coworker."name", 'image', coworker."image",
          'slug', coworker."slug", 'vendorId', coworker."vendorId"
        )
        FROM ${sharedTable("coworker")} AS coworker
        WHERE coworker."id" = updated."creatorCoworkerId"
      ),
      'creatorSokoBot', (
        SELECT jsonb_build_object(
          'id', bot."id", 'name', bot."name", 'avatarSeed', bot."avatarSeed",
          'avatarImageUrl', bot."avatarImageUrl", 'versionId', bot."versionId",
          'userId', bot."userId",
          'user', (
            SELECT jsonb_build_object('id', bot_user."id", 'name', bot_user."name", 'image', bot_user."image")
            FROM ${sharedTable("user")} AS bot_user
            WHERE bot_user."id" = bot."userId"
          )
        )
        FROM ${sharedTable("soko_bot")} AS bot
        WHERE bot."id" = updated."creatorSokoBotId"
      ),
      'share', (
        SELECT to_jsonb(share_row) FROM ${sharedTable("jobShare")} AS share_row
        WHERE share_row."jobId" = updated."id" AND ${scope.network}::text = 'mainnet'
      )
    ) AS "detail"
    FROM updated
  `,
    ],
    undefined,
    { maxWait: CORE_REQUEST_LIMIT_MS, timeout: CORE_REQUEST_LIMIT_MS },
  );
  requireWrittenRow(written);
  if (!row) {
    throw internalServerError(`Job ${id} was renamed but not read`);
  }

  const { detail, ...job } = row;
  if (detail.agent === null) {
    throw internalServerError(`Job ${job.id} has no agent`);
  }
  if (detail.workspace === null) {
    throw internalServerError(`Job ${job.id} has no workspace`);
  }
  const transactionFromJson = (json: unknown) =>
    json === null
      ? null
      : rowFromJson<Transaction>(json, TRANSACTION_DATES, { amount: true });

  return {
    ...job,
    workspace: rowFromJson<
      Workspace & {
        organization: { id: string; name: string; slug: string } | null;
      }
    >(detail.workspace, { createdAt: true, updatedAt: true }, {}),
    organization:
      detail.organization === null
        ? null
        : rowFromJson<Organization>(
            detail.organization,
            { createdAt: true },
            {},
          ),
    owner:
      detail.owner === null
        ? null
        : rowFromJson<User>(
            detail.owner,
            {
              banExpires: true,
              createdAt: true,
              updatedAt: true,
              firstOrganizationCreatedAt: true,
            },
            {},
          ),
    creatorUser: detail.creatorUser,
    creatorCoworker: detail.creatorCoworker,
    creatorSokoBot: detail.creatorSokoBot,
    agent: {
      ...rowFromJson<Agent>(
        detail.agent,
        {
          createdAt: true,
          updatedAt: true,
          lastUptimeCheck: true,
          summaryDeclinedAt: true,
        },
        {},
      ),
      metadataOverride:
        detail.metadataOverride === null
          ? null
          : rowFromJson<AgentMetadataOverride>(
              detail.metadataOverride,
              { createdAt: true, updatedAt: true },
              {},
            ),
    },
    transaction: transactionFromJson(detail.transaction),
    refundedTransaction: transactionFromJson(detail.refundedTransaction),
    purchase:
      detail.purchase === null
        ? null
        : rowFromJson<JobPurchase>(
            detail.purchase,
            { createdAt: true, updatedAt: true },
            {},
          ),
    events: detail.events.map((event) => ({
      ...rowFromJson<JobEvent>(event, { createdAt: true, updatedAt: true }, {}),
      input:
        event.input === null
          ? null
          : rowFromJson<JobInput>(
              event.input,
              { createdAt: true, updatedAt: true },
              {},
            ),
      blobs: event.blobs.map((blob) =>
        rowFromJson<Blob>(
          blob,
          { createdAt: true, updatedAt: true },
          { size: true },
        ),
      ),
      links: event.links.map((link) =>
        rowFromJson<Link>(link, { createdAt: true, updatedAt: true }, {}),
      ),
    })),
    share:
      detail.share === null
        ? null
        : rowFromJson<PublicShare>(
            detail.share,
            { createdAt: true, updatedAt: true },
            {},
          ),
  };
}
