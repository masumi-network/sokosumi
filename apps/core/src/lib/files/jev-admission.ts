import { setTimeout as delay } from "node:timers/promises";
import * as Sentry from "@sentry/node";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import pLimit from "p-limit";
import { v7 as uuidv7 } from "uuid";

import prisma from "@/lib/db/prisma";
import type { FileActor } from "@/lib/files/actor";
import { fileActorFingerprint } from "@/lib/files/actor";
import { resolveScopeEpoch } from "@/lib/files/evidence-scope";
import {
  GLOBAL_INPUT_TOKENS_PER_MINUTE,
  GLOBAL_REQUESTS_PER_MINUTE,
  PER_WORKSPACE_INPUT_TOKENS_PER_DAY,
  PER_WORKSPACE_INPUT_TOKENS_PER_MINUTE,
  PER_WORKSPACE_USD_PER_DAY,
  SPEND_WINDOW_MS,
} from "@/lib/files/jev-scheduler";

/**
 * One admission per outbound request, in every wave — not one per query.
 *
 * The contract is **authorized admission**, and it is deliberately weaker
 * than "no socket send after revocation commits". The linearization point is
 * the short transaction that writes the admission row after re-reading the
 * actor's current scope epoch. If revocation commits first, no admission is
 * granted and nothing is sent. If the admission commits first, that request
 * is in flight: its socket may open after revocation commits, and bytes
 * already transmitted cannot be recalled. Nothing here claims otherwise.
 *
 * The row records a digest of the serialized request, never the request.
 */

/**
 * An admission that has not dispatched within this window must reauthorize.
 *
 * Quota hygiene, not an authorization control: a grant counted against the
 * ceilings should not wait indefinitely to be spent. The scope epoch moves when
 * a scope is added, not when access is taken away (see `evidence-scope.ts`),
 * and for the label pipeline's `"worker"` actor it is a constant. Authorization
 * is re-evaluated from the canonical source on every read.
 *
 * It must exceed `RANK_DEADLINE_MS`, so that on the interactive path the rank
 * deadline always binds first. It has to cover the time from the database
 * committing the grant to this process deciding to dispatch (`grantTransitMs`
 * in the ranking log; measurements in
 * `evidence/ADMISSION-WINDOW-MEASUREMENT.md`).
 *
 * Only `jev-ranking.ts` checks it. The label-suggest path in
 * `file-suggestions.service.ts` dispatches immediately after admission with no
 * user waiting, so it does not.
 */
export const ADMISSION_VALID_MS = 2_000;

/**
 * The window the shared ceiling counts over. One minute, matching the
 * per-minute constants it enforces.
 */
const SHARED_WINDOW_MS = 60_000;

/**
 * The advisory lock every admission takes.
 *
 * One key for the whole ceiling, not one per workspace: two of the three
 * limits are global, so a per-workspace lock would not serialize the thing
 * being counted. An arbitrary constant — it only has to be unique among the
 * advisory locks this application takes.
 */
export const ADMISSION_LOCK_KEY = 8_143_072_901_553_001n;

const admissionQueue = pLimit(1);
const LOCK_BUSY = Symbol("admission lock busy");
export const ADMISSION_LOCK_WAIT_MS = 3_000;
let nextLockTimeoutReportAt = 0;

/** How long an admission row is kept after its window has passed. */
const ADMISSION_RETENTION_DAYS = 30;

export interface AdmissionGrant {
  id: string;
  /**
   * When the database minted this grant, in the database's own clock.
   *
   * Returned rather than derived from `expiresAt - ADMISSION_VALID_MS`
   * because a caller measuring how long the grant took to arrive must not
   * have to assume the constant that minted it is the constant it is
   * compiled against.
   */
  admittedAt: Date;
  expiresAt: Date;
}

export async function admitJevRequest(input: {
  workspaceId: string;
  actor: FileActor;
  purpose: "search-rank" | "related-rank" | "label-suggest";
  payloadDigest: string;
  inputTokens: number;
  model: string;
  /** The epoch this request was prepared under; a change denies admission. */
  preparedEpoch: string;
}): Promise<AdmissionGrant | null> {
  /**
   * The ceiling that actually holds across runtimes: `jev-scheduler` counts in
   * memory, per instance, while admissions are rows every runtime sees.
   *
   * ## Why a lock and not `SERIALIZABLE`
   *
   * Aggregating over a table and then inserting into it is write skew. Under SSI
   * the admissions of one search wave abort each other, and the relation-wide
   * predicate lock lets one tenant's traffic deny another's.
   *
   * The transaction-scoped advisory lock serializes the global quota check
   * and write across runtimes. `READ COMMITTED` takes a fresh snapshot for
   * each statement, so the count sees every admission committed by a prior
   * lock holder. A busy caller waits outside the transaction to keep the
   * shared pool available and the lock wait outside the transaction timeout.
   */
  function tryAdmission(currentEpoch: string) {
    return prisma.$transaction<AdmissionGrant | null | typeof LOCK_BUSY>(
      async (tx) => {
        // Held until this transaction ends, so the count and the insert that
        // depends on it cannot interleave with another admission's.
        const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${ADMISSION_LOCK_KEY}) AS locked
        `;
        if (!lock?.locked) return LOCK_BUSY;

        // Read after the lock. `clock_timestamp()`, not `now()`: `now()` is
        // fixed at transaction start, before the lock wait.
        const [clock] = await tx.$queryRaw<{ committedAt: Date }[]>(
          PrismaRaw.sql`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "committedAt"`,
        );
        const committedAt = clock?.committedAt ?? new Date();
        // Only the counting windows. They are 60 s and 24 h, compared
        // against DB-written `admittedAt` columns in the same clock domain,
        // so a few milliseconds here buys no correctness and moving them
        // would buy none either.
        const windowStart = new Date(committedAt.getTime() - SHARED_WINDOW_MS);
        const dayStart = new Date(committedAt.getTime() - SPEND_WINDOW_MS);

        /**
         * One scan, five numbers. The outer filter is the *day* window and
         * the per-minute figures are `FILTER`ed out of the same rows, so
         * adding the daily budgets costs no extra round trip and no extra
         * lock — the same reason the per-minute count lives here.
         */
        const [usage] = await tx.$queryRaw<
          {
            requests: bigint;
            globalTokens: bigint;
            workspaceTokens: bigint;
            workspaceDayTokens: bigint;
            workspaceDaySpend: number;
          }[]
        >(PrismaRaw.sql`
          SELECT
            count(*) FILTER (
              WHERE "admittedAt" > ${windowStart}
            ) AS "requests",
            coalesce(sum("inputTokens") FILTER (
              WHERE "admittedAt" > ${windowStart}
            ), 0) AS "globalTokens",
            coalesce(sum("inputTokens") FILTER (
              WHERE "admittedAt" > ${windowStart}
                AND "workspaceId" = ${input.workspaceId}::uuid
            ), 0) AS "workspaceTokens",
            coalesce(sum("inputTokens") FILTER (
              WHERE "workspaceId" = ${input.workspaceId}::uuid
            ), 0) AS "workspaceDayTokens",
            coalesce(sum("costUsd") FILTER (
              WHERE "workspaceId" = ${input.workspaceId}::uuid
            ), 0)::float8 AS "workspaceDaySpend"
          FROM ${sharedTable("file_authorization_admission")}
          WHERE "admittedAt" > ${dayStart}
        `);

        const requests = Number(usage?.requests ?? 0);
        const globalTokens = Number(usage?.globalTokens ?? 0);
        const workspaceTokens = Number(usage?.workspaceTokens ?? 0);
        const workspaceDayTokens = Number(usage?.workspaceDayTokens ?? 0);
        const workspaceDaySpend = Number(usage?.workspaceDaySpend ?? 0);

        if (requests + 1 > GLOBAL_REQUESTS_PER_MINUTE) return null;
        if (globalTokens + input.inputTokens > GLOBAL_INPUT_TOKENS_PER_MINUTE) {
          return null;
        }
        if (
          workspaceTokens + input.inputTokens >
          PER_WORKSPACE_INPUT_TOKENS_PER_MINUTE
        ) {
          return null;
        }
        // The daily budgets. Refusing here is the same answer a per-minute
        // denial already gives: the caller falls back to deterministic
        // order, gives its scheduler slot back with `release()`, and tells
        // the breaker nothing — this is our decision, not the provider
        // failing.
        if (
          workspaceDayTokens + input.inputTokens >
          PER_WORKSPACE_INPUT_TOKENS_PER_DAY
        ) {
          return null;
        }
        if (workspaceDaySpend >= PER_WORKSPACE_USD_PER_DAY) return null;

        /**
         * Both timestamps are minted by the INSERT itself, so the window spends
         * nothing on the lock wait or the aggregate scan, only on COMMIT and
         * the return hop.
         *
         * Raw SQL because Prisma cannot express a server-side
         * `clock_timestamp()` in `create`, and the column default
         * `CURRENT_TIMESTAMP` is transaction start. `clock_timestamp()` is
         * volatile, so the CTE reads it once and derives both columns from it.
         *
         * Three further sharp edges, all load-bearing:
         *
         * - the table is `file_authorization_admission` via `@@map`, not the
         *   model name, and its columns are camelCase so they stay quoted;
         * - `id` is `@default(uuid(7))`, which is a **Prisma-side** default
         *   and not a DDL one, so a raw insert must supply it or violate
         *   NOT NULL. Minted here as v7; `gen_random_uuid()` is v4 and would
         *   quietly drop the time ordering the rest of the table has;
         * - `admittedAt` and `expiresAt` are `TIMESTAMP(3)` — **without**
         *   time zone — while `clock_timestamp()` returns `timestamptz`.
         *   The implicit cast resolves through the session `TimeZone`, so
         *   `AT TIME ZONE 'UTC'` is explicit and must not be removed.
         */
        const [row] = await tx.$queryRaw<
          { id: string; admittedAt: Date; expiresAt: Date }[]
        >(
          PrismaRaw.sql`
            WITH t AS (SELECT clock_timestamp() AS ts)
            INSERT INTO ${sharedTable("file_authorization_admission")} (
              "id", "workspaceId", "actorFingerprint", "epochVector",
              "purpose", "payloadDigest", "provider", "model", "inputTokens",
              "admittedAt", "expiresAt"
            )
            SELECT
              ${uuidv7()}::uuid,
              ${input.workspaceId}::uuid,
              ${fileActorFingerprint(input.actor, input.workspaceId)},
              ${currentEpoch},
              ${input.purpose},
              ${input.payloadDigest},
              'vercel-ai-gateway',
              ${input.model},
              ${input.inputTokens},
              t.ts AT TIME ZONE 'UTC',
              (t.ts + ${ADMISSION_VALID_MS} * interval '1 millisecond')
                AT TIME ZONE 'UTC'
            FROM t
            RETURNING "id", "admittedAt", "expiresAt"
          `,
        );
        if (!row) return null;
        return {
          id: row.id,
          admittedAt: row.admittedAt,
          expiresAt: row.expiresAt,
        };
      },
      { isolationLevel: "ReadCommitted" },
    );
  }

  // The budget starts at entry, not at the front of the queue. Started per
  // caller after `admissionQueue`, a burst of N waited N x the budget in
  // series behind a held lock, and a search rank queued behind a label burst
  // blocked for all of it. Every caller still gets one lock attempt even
  // when its budget ran out in the queue.
  const deadline = performance.now() + ADMISSION_LOCK_WAIT_MS;
  try {
    return await admissionQueue(async () => {
      // Re-read the authorization clocks at the admission point rather than
      // trusting the value retrieval used a moment ago.
      const currentEpoch = await resolveScopeEpoch({
        workspaceId: input.workspaceId,
        actor: input.actor,
      });
      if (currentEpoch !== input.preparedEpoch) return null;

      // The first attempt is unconditional; every retry is checked against
      // the deadline after its backoff, so a late wake cannot mint a grant
      // past the budget and skip the timeout warning.
      let backoffMs = 10;
      for (;;) {
        const result = await tryAdmission(currentEpoch);
        if (result !== LOCK_BUSY) return result;

        const remainingMs = deadline - performance.now();
        if (remainingMs <= 0) break;
        await delay(Math.min(backoffMs * (1 + Math.random()), remainingMs));
        backoffMs = Math.min(backoffMs * 2, 100);
        if (performance.now() >= deadline) break;
      }

      const now = performance.now();
      if (now >= nextLockTimeoutReportAt) {
        nextLockTimeoutReportAt = now + 60_000;
        Sentry.captureMessage("Jev admission lock wait timed out", {
          level: "warning",
          tags: { area: "files-jev-admission", reason: "lock-wait-timeout" },
          extra: { purpose: input.purpose, timeoutMs: ADMISSION_LOCK_WAIT_MS },
        });
      }
      return null;
    });
  } catch (error) {
    // Refusing is the safe answer (the caller falls back to the deterministic
    // order), but report it, so a database problem does not look like ordinary
    // throttling.
    Sentry.captureException(error, {
      tags: { area: "files-jev-admission" },
      extra: {
        workspaceId: input.workspaceId,
        purpose: input.purpose,
        consequence:
          "Admission refused for an infrastructure reason, not a quota one. " +
          "The caller falls back to deterministic ranking.",
      },
    });
    return null;
  }
}

/**
 * Drop admissions nobody will read again.
 *
 * Only the last `SHARED_WINDOW_MS` is ever counted, and the rest is an audit
 * trail. Left alone the table grows by millions of rows a day at the stated
 * ceiling, and every admission has to scan past all of them.
 */
export async function pruneExpiredAdmissions(input?: {
  now?: Date;
  retentionDays?: number;
}): Promise<number> {
  const now = input?.now ?? new Date();
  const cutoff = new Date(
    now.getTime() -
      (input?.retentionDays ?? ADMISSION_RETENTION_DAYS) * 86_400_000,
  );
  const { count } = await prisma.fileAuthorizationAdmission.deleteMany({
    where: { admittedAt: { lt: cutoff } },
  });
  return count;
}

export async function recordJevDispatch(input: {
  admissionId: string;
  outcome: string;
  /** What the provider said this call cost; the daily spend budget sums it. */
  costUsd?: string | null;
  now?: Date;
}): Promise<void> {
  await prisma.fileAuthorizationAdmission.update({
    where: { id: input.admissionId },
    data: {
      dispatchedAt: input.now ?? new Date(),
      outcome: input.outcome,
      ...(input.costUsd == null ? {} : { costUsd: input.costUsd }),
    },
  });
}

/** True while the grant may still start a dispatch. */
export function isAdmissionDispatchable(
  grant: AdmissionGrant,
  now = new Date(),
): boolean {
  return grant.expiresAt.getTime() > now.getTime();
}
