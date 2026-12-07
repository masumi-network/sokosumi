import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma, SharedDb } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS, hasAdminRole } from "@sokosumi/utils";
import { v7 as uuidv7 } from "uuid";

import { serviceUnavailable } from "@/helpers/error";
import {
  preprodAccessOf,
  recordPreprodAccessChange,
} from "@/helpers/preprod-access";
import { isPrismaTransactionConflict } from "@/helpers/prisma";
import { databaseNow } from "@/lib/db/database-now";
import prisma, { type DbClient } from "@/lib/db/prisma";
import { recordCoreError, recordCoreWarning } from "@/lib/evlog";
import {
  canUsePreprodInWorkspace,
  isPreprodOn,
  type Network,
} from "@/lib/network";
import type { DetachedTurnProvenance } from "@/lib/soko-bot/detached-network";
import { DetachedNetworkRefusal } from "@/lib/soko-bot/detached-network-refusal";

/**
 * The Preprod pause and generation number: two `sync_metadata` rows on the
 * shared client, read on every call (no cache), so a switch takes effect
 * without a deploy. Outside the `preprod:` prefix, so the wipe's delete of
 * every `preprod:` key leaves both. Not the Preprod flag (`isPreprodOn()`).
 */
export const PREPROD_PAUSE_KEY = "network-pause:preprod";
export const PREPROD_GENERATION_KEY = "network-generation:preprod";

const OPEN = "open";
const PAUSED = "paused";
const PAUSE_TARGET = { type: "network", id: "preprod" } as const;
/** Canonical decimal text of a non-negative integer, as the raise writes it. */
const GENERATION_TEXT = /^(?:0|[1-9][0-9]*)$/;

/**
 * Preprod's control in one of three states:
 * - `open`: Preprod work may run; new work is stamped with `generation`.
 * - `paused`: an operator paused it, or nobody opened it yet. A cron tick
 *   skips (ticket 23); `generation` is still known, so work stamped with a
 *   different one is stale for good (ticket 24).
 * - `unavailable`: the read failed or a stored value is not valid. A cron
 *   tick skips; a callback answers with a retry and never drops work, because
 *   no generation is known to compare with (ticket 24).
 * Only `open` lets Preprod work run.
 */
export type PreprodControl =
  | { state: "open"; generation: number }
  | { state: "paused"; generation: number }
  | { state: "unavailable" };

type KnownPreprodControl = Exclude<PreprodControl, { state: "unavailable" }>;

const controlLog = new AsyncLocalStorage<{ reported: boolean }>();

/** Share the unavailable log across a batch while keeping its reads fresh. */
export function reportPreprodControlUnavailableOnce<T>(work: () => T): T {
  return controlLog.run({ reported: false }, work);
}

function reportUnavailable(error: unknown, warnOperation?: string): void {
  const log = controlLog.getStore();
  if (log?.reported) return;
  if (log) log.reported = true;
  if (warnOperation) {
    recordCoreWarning({ operation: warnOperation }, UNREADABLE);
    return;
  }
  recordCoreError(
    { operation: "read_preprod_control" },
    { ...UNREADABLE, cause: error },
  );
}

/** One statement for both rows. Throws on a failed read or an invalid value. */
async function readControl(
  db: SharedDb,
  { admittedClaim }: ControlReadOptions = {},
): Promise<KnownPreprodControl> {
  const rows = await db.syncMetadata.findMany({
    where: { key: { in: [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY] } },
    select: { key: true, cursorId: true },
  });
  if (admittedClaim)
    requireClaimPause(rows.find((row) => row.key === PREPROD_PAUSE_KEY));
  return controlOf(rows);
}

interface ControlReadOptions {
  /**
   * Read for a Task payment claim's work, which passes a pause: a missing
   * pause row, or one holding a value the switch does not store, is
   * unreadable, not paused, as in the claim's own fence.
   */
  admittedClaim?: true;
  /** Log an unreadable control row at warn level under this operation name. */
  warnOperation?: string;
}

/** A claim passes a pause, so its pause row must exist and hold a stored value. */
function requireClaimPause(pause: { cursorId: string | null } | undefined) {
  if (!pause) {
    throw new Error(`Preprod pause row is missing: ${PREPROD_PAUSE_KEY}`);
  }
  if (pause.cursorId !== OPEN && pause.cursorId !== PAUSED) {
    throw new Error(
      `Preprod pause is not a stored value: ${JSON.stringify(pause.cursorId)}`,
    );
  }
}

function controlOf(
  rows: { key: string; cursorId: string | null }[],
): KnownPreprodControl {
  const row = (key: string) => rows.find((candidate) => candidate.key === key);
  const stored = row(PREPROD_GENERATION_KEY);
  // 0 only for a missing row: a row with no or other text is not a count.
  const generation = stored ? Number(stored.cursorId) : 0;
  if (
    stored &&
    !(
      GENERATION_TEXT.test(stored.cursorId ?? "") &&
      Number.isSafeInteger(generation)
    )
  ) {
    throw new Error(
      `Preprod generation is not a count: ${JSON.stringify(stored.cursorId)}`,
    );
  }
  // Fail closed: only the word "open" opens Preprod; no row is paused.
  return row(PREPROD_PAUSE_KEY)?.cursorId === OPEN
    ? { state: "open", generation }
    : { state: "paused", generation };
}

/** Preprod's control, read now. A failed read is `unavailable`, and recorded. */
export async function readPreprodControl(
  db: SharedDb = prisma,
  options: ControlReadOptions = {},
): Promise<PreprodControl> {
  try {
    return await readControl(db, options);
  } catch (error) {
    reportUnavailable(error, options.warnOperation);
    return { state: "unavailable" };
  }
}

/**
 * Preprod's control, and whether `turnId` is an admitted Preprod turn: its
 * `soko_bot_turn` row exists, and only an admission writes one. One
 * statement. A failed read is `unavailable`, and recorded.
 */
export async function readAdmittedPreprodControl(
  turnId: string,
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
): Promise<PreprodControl & { admitted?: boolean }> {
  try {
    const rows = await db.$queryRaw<
      { key: string; cursorId: string | null; admitted: boolean }[]
    >`
      SELECT m."key", m."cursorId", EXISTS (
          SELECT 1 FROM ${sharedTable("soko_bot_turn")} t
          WHERE t."id" = ${turnId}::uuid AND t."network" = 'preprod'
        ) AS admitted
      FROM (SELECT 1) AS one
      LEFT JOIN ${sharedTable("sync_metadata")} m
        ON m."key" IN (${PREPROD_PAUSE_KEY}, ${PREPROD_GENERATION_KEY})`;
    // One row even when neither control row exists (paused at 0).
    return {
      ...controlOf(rows.filter((row) => row.key !== null)),
      admitted: rows[0]?.admitted === true,
    };
  } catch (error) {
    if (isPrismaTransactionConflict(error)) throw error;
    reportUnavailable(error);
    return { state: "unavailable" };
  }
}

/**
 * The generation Preprod work may run under now: null while Preprod is off
 * (reads nothing), paused or unreadable.
 */
export async function admittedPreprodGeneration(
  db: DbClient = prisma,
  options?: ControlReadOptions,
): Promise<number | null> {
  if (!isPreprodOn()) return null;
  const control = await readPreprodControl(db, options);
  return control.state === "open" ? control.generation : null;
}

/** The facts a Preprod turn is admitted on, before its row exists. */
export interface PreprodTurnSubject {
  sokoBotId: string;
  /** The Workspace the turn acts in. */
  workspaceId: string;
  /** The person who asked: the teammate, else the requester; null for nobody. */
  askerId: string | null;
  /** A chat mention's room adds its Organization's Workspace. */
  chatMentionId: string | null;
  /**
   * Detached work's saved generation (null: saved without one, stale); a
   * direct start takes the open one.
   */
  expectedPreprodGeneration?: number | null;
}

/** A saved Preprod turn, checked on what its row says now. */
interface SavedPreprodTurn {
  id: string;
}

interface MayProceedRow {
  expected: number | null;
  pause: { cursorId: string | null } | null;
  generation: { cursorId: string | null } | null;
  askerRole: string | null;
  workspaces: {
    personal: boolean;
    ownerPreprod: boolean | null;
    ownerRole: string | null;
    organizationPreprod: boolean | null;
    /** The asker is a member of its Organization now (true: personal, or nobody asked). */
    member: boolean;
  }[];
  workspaceCount: number;
  room: { organizationPreprod: boolean; member: boolean } | null;
}

/**
 * Admission, the only check of permission and the pause (slice 30-3): a
 * Preprod turn is admitted while Preprod is on and open at the turn's
 * generation, and the person who asked has Preprod access in the turn's
 * Workspace, the bot's Workspace and, for a mention, the room's
 * Organization (`canUsePreprodInWorkspace`, the one rule; another person's
 * personal Workspace counts as its owner's), as a current member of each of
 * those Organizations (nobody asked: a system turn, no member to be). Read in
 * the reservation's transaction, or a takeover's: refused, it rolls back, so
 * no turn row and no lease exist. Once admitted a turn runs to the end; only
 * its generation is checked again. Throws the refusal, returns the
 * generation. One statement, on `db`.
 */
export async function requirePreprodTurnMayProceed(
  turn: SavedPreprodTurn | PreprodTurnSubject,
  { db = prisma }: { db?: Pick<Prisma.TransactionClient, "$queryRaw"> } = {},
): Promise<number> {
  if (!isPreprodOn()) {
    throw new DetachedNetworkRefusal(CORE_API_ERROR_KINDS.PREPROD_OFF);
  }
  if (!("id" in turn) && turn.expectedPreprodGeneration === null) {
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
    );
  }
  const subject =
    "id" in turn
      ? PrismaRaw.sql`
          SELECT t."preprodGeneration" AS expected,
            COALESCE(t."askedByUserId", t."requestedByUserId") AS asker,
            t."workspaceId" AS source, b."workspaceId" AS bot,
            t."chatMentionId" AS mention
          FROM ${sharedTable("soko_bot_turn")} t
          JOIN ${sharedTable("soko_bot")} b ON b."id" = t."sokoBotId"
          WHERE t."id" = ${turn.id}::uuid`
      : PrismaRaw.sql`
          SELECT ${turn.expectedPreprodGeneration ?? null}::int AS expected,
            ${turn.askerId}::text AS asker,
            ${turn.workspaceId}::uuid AS source, b."workspaceId" AS bot,
            ${turn.chatMentionId}::uuid AS mention
          FROM ${sharedTable("soko_bot")} b
          WHERE b."id" = ${turn.sokoBotId}::uuid`;
  let row: MayProceedRow | undefined;
  let control: KnownPreprodControl;
  try {
    [row] = await db.$queryRaw<MayProceedRow[]>`
      WITH subject AS (${subject})
      SELECT s.expected,
        (SELECT json_build_object('cursorId', m."cursorId")
          FROM ${sharedTable("sync_metadata")} m
          WHERE m."key" = ${PREPROD_PAUSE_KEY}) AS pause,
        (SELECT json_build_object('cursorId', m."cursorId")
          FROM ${sharedTable("sync_metadata")} m
          WHERE m."key" = ${PREPROD_GENERATION_KEY}) AS generation,
        (SELECT u."role" FROM ${sharedTable("user")} u
          WHERE u."id" = s.asker) AS "askerRole",
        (SELECT COALESCE(json_agg(json_build_object(
            'personal', w."organizationId" IS NULL,
            'ownerPreprod', owner."preprodEnabled",
            'ownerRole', owner."role",
            'organizationPreprod', o."preprodEnabled",
            'member', w."organizationId" IS NULL OR s.asker IS NULL OR EXISTS (
              SELECT 1 FROM ${sharedTable("member")} mm
              WHERE mm."organizationId" = w."organizationId"
                AND mm."userId" = s.asker))), '[]'::json)
          FROM ${sharedTable("workspace")} w
          LEFT JOIN ${sharedTable("user")} owner ON owner."id" = w."userId"
          LEFT JOIN ${sharedTable("organization")} o
            ON o."id" = w."organizationId"
          WHERE w."id" IN (s.source, s.bot)) AS workspaces,
        (CASE WHEN s.source = s.bot THEN 1 ELSE 2 END) AS "workspaceCount",
        (SELECT json_build_object(
            'organizationPreprod', COALESCE(o."preprodEnabled", false),
            'member', s.asker IS NULL OR EXISTS (
              SELECT 1 FROM ${sharedTable("member")} mm
              WHERE mm."organizationId" = r."organizationId"
                AND mm."userId" = s.asker))
          FROM ${sharedTable("chat_room_mention")} cm
          JOIN ${sharedTable("chat_room_message")} msg
            ON msg."id" = cm."messageId"
          JOIN ${sharedTable("chat_room")} r ON r."id" = msg."roomId"
          LEFT JOIN ${sharedTable("organization")} o
            ON o."id" = r."organizationId"
          WHERE cm."id" = s.mention AND r."organizationId" IS NOT NULL
        ) AS room
      FROM subject s`;
    control = controlOf([
      ...(row?.pause ? [{ key: PREPROD_PAUSE_KEY, ...row.pause }] : []),
      ...(row?.generation
        ? [{ key: PREPROD_GENERATION_KEY, ...row.generation }]
        : []),
    ]);
  } catch (error) {
    if (isPrismaTransactionConflict(error)) throw error;
    reportUnavailable(error);
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.PREPROD_CONTROL_UNAVAILABLE,
    );
  }
  // The turn or its bot is gone, or a saved turn has no generation.
  if (!row || ("id" in turn && row.expected === null)) {
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
    );
  }
  if (row.expected !== null && row.expected !== control.generation) {
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
    );
  }
  if (control.state !== "open") {
    throw new DetachedNetworkRefusal(CORE_API_ERROR_KINDS.PREPROD_PAUSED);
  }
  const role = row.askerRole;
  const allowed =
    row.workspaces.length === row.workspaceCount &&
    row.workspaces.every((workspace) =>
      !workspace.member
        ? false
        : workspace.personal
          ? canUsePreprodInWorkspace(
              { preprodEnabled: workspace.ownerPreprod ?? false },
              hasAdminRole(role) ? role : workspace.ownerRole,
              { organization: null },
            )
          : canUsePreprodInWorkspace({}, role, {
              organization: {
                preprodEnabled: workspace.organizationPreprod ?? false,
              },
            }),
    ) &&
    (row.room === null ||
      (row.room.member &&
        canUsePreprodInWorkspace({}, role, {
          organization: { preprodEnabled: row.room.organizationPreprod },
        })));
  if (!allowed) {
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
    );
  }
  return control.generation;
}

const UNREADABLE = {
  message: "Could not read the Preprod pause and generation",
  why: "The database read failed, or a stored value is not valid",
  fix: `Preprod work waits until the read works. Read error.cause; check the ${PREPROD_PAUSE_KEY} and ${PREPROD_GENERATION_KEY} rows in sync_metadata.`,
};

/**
 * The `network` of a new row that work resumes from later (a Soko Bot turn,
 * delegation or schedule, a chat mention), with the Preprod generation it
 * starts under. A Mainnet row gets no generation and reads nothing. A Preprod
 * row is written only while Preprod is open: paused or unavailable throws a
 * retryable 503, so no Preprod row exists without its generation.
 *
 * `tx` is the transaction that writes the row. The pause row is the only
 * fence: the stamp locks it `FOR SHARE` until the write commits, and every
 * operator action (pause, open, raise) updates it first (`fencePause`). So
 * the row commits before the action, or waits for it: then a Read Committed
 * writer reads the new values in the next statement, and a serializable one
 * fails with 40001 and its transaction retries. The generation is read in a
 * second statement, unlocked, so there is one lock order everywhere (pause,
 * then generation). A transaction conflict is rethrown for the caller's
 * retry; any other failed read is the unavailable 503.
 *
 * For a derived row, pass the turn's expected generation. Compare it before
 * checking the pause so a known stale generation stays final while paused.
 *
 * An admitted turn's own write (`admittedTurnProvenance`) runs to the end:
 * the same fence and generation, and a pause passes. Admitted is read here,
 * in the generation's statement: a Preprod `soko_bot_turn` row with that id
 * and that generation exists, and only an admission writes one. A Task
 * payment claim's write (`admittedClaim`) runs to the end the same way: only
 * the payment's admission writes a claim, and its expected generation must
 * be given.
 */
export async function networkStamp(
  input: Network | DetachedTurnProvenance,
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
): Promise<{ network: Network; preprodGeneration?: number }> {
  const network = typeof input === "string" ? input : input.network;
  if (network === "mainnet") return { network };
  const expected =
    typeof input === "string" ? undefined : input.expectedPreprodGeneration;
  if (expected !== undefined && !isPreprodOn()) {
    throw new DetachedNetworkRefusal(CORE_API_ERROR_KINDS.PREPROD_OFF);
  }
  let control: KnownPreprodControl;
  let admitted = false;
  try {
    const pause = await tx.$queryRaw<
      { key: string; cursorId: string | null }[]
    >`
      SELECT "key", "cursorId" FROM ${sharedTable("sync_metadata")}
      WHERE "key" = ${PREPROD_PAUSE_KEY}
      FOR SHARE`;
    const turnId = typeof input === "string" ? undefined : input.admittedTurnId;
    const generation = await (turnId === undefined
      ? tx.$queryRaw<{ key: string; cursorId: string | null }[]>`
          SELECT "key", "cursorId" FROM ${sharedTable("sync_metadata")}
          WHERE "key" = ${PREPROD_GENERATION_KEY}`
      : tx.$queryRaw<
          { key: string; cursorId: string | null; admitted: boolean }[]
        >`
          SELECT m."key", m."cursorId", EXISTS (
              SELECT 1 FROM ${sharedTable("soko_bot_turn")} t
              WHERE t."id" = ${turnId}::uuid AND t."network" = 'preprod'
            ) AS admitted
          FROM (SELECT 1) AS one
          LEFT JOIN ${sharedTable("sync_metadata")} m
            ON m."key" = ${PREPROD_GENERATION_KEY}`);
    admitted =
      (typeof input !== "string" && input.admittedClaim === true) ||
      generation.some((row) => "admitted" in row && row.admitted);
    // Only a locked, existing pause row fences the stamp: an admitted turn
    // or claim with none to lock has an unreadable control, not a paused one
    // at 0.
    if (admitted && pause.length === 0) {
      throw new Error(`Preprod pause row is missing: ${PREPROD_PAUSE_KEY}`);
    }
    // A claim passes a pause, so its pause row must hold a value the switch
    // stores: other text or NULL is unreadable, not paused.
    if (typeof input !== "string" && input.admittedClaim === true)
      requireClaimPause(pause[0]);
    control = controlOf([
      ...pause,
      ...generation.filter((row) => row.key !== null),
    ]);
  } catch (error) {
    if (isPrismaTransactionConflict(error)) throw error;
    reportUnavailable(error);
    // Recorded above; a planned refusal is no Sentry Issue.
    if (expected !== undefined) {
      throw new DetachedNetworkRefusal(
        CORE_API_ERROR_KINDS.PREPROD_CONTROL_UNAVAILABLE,
      );
    }
    throw controlUnavailable();
  }
  if (expected !== undefined && control.generation !== expected) {
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
    );
  }
  if (control.state !== "open" && !admitted) {
    // An operator's pause: planned, so no Sentry Issue.
    if (expected !== undefined) {
      throw new DetachedNetworkRefusal(CORE_API_ERROR_KINDS.PREPROD_PAUSED);
    }
    throw paused();
  }
  return { network, preprodGeneration: control.generation };
}

/**
 * Preprod's generation, read now, for work that may start only while Preprod
 * is open (a hire, before its catalog and again before the seller). One
 * statement reads the pause and the generation, so both are one moment's.
 * Paused or unavailable throws `networkStamp`'s retryable 503. Locks
 * nothing: the transaction that writes the work stamps it, and that stamp is
 * the fence. Mainnet gets `undefined` at once, not a promise: no statement
 * and nothing to await.
 */
export function requireOpenPreprod(
  network: Network,
): Promise<number> | undefined {
  return network === "mainnet" ? undefined : openPreprodGeneration();
}

async function openPreprodGeneration(): Promise<number> {
  const control = await readPreprodControl();
  if (control.state === "unavailable") throw controlUnavailable();
  if (control.state === "paused") throw paused();
  return control.generation;
}

// Recorded where read; a planned refusal is no Sentry Issue.
const controlUnavailable = () =>
  serviceUnavailable("Preprod's state could not be read; try again later", {
    kind: CORE_API_ERROR_KINDS.PREPROD_CONTROL_UNAVAILABLE,
    reportToSentry: false,
  });

// An operator's pause: planned, so no Sentry Issue.
const paused = () =>
  serviceUnavailable("Preprod is paused; try again later", {
    kind: CORE_API_ERROR_KINDS.PREPROD_PAUSED,
    reportToSentry: false,
  });

/**
 * The fence every operator action takes first: the pause row exists (a
 * missing row is paused, so it is created as paused) and is really updated,
 * a no-op that changes no value. The update, not only a lock, is what makes
 * a serializable writer that read the row before fail with 40001.
 */
async function fencePause(tx: Prisma.TransactionClient) {
  await tx.syncMetadata.createMany({
    data: {
      key: PREPROD_PAUSE_KEY,
      cursorId: PAUSED,
      lastSyncedAt: await databaseNow(tx),
    },
    skipDuplicates: true,
  });
  await tx.$executeRaw`
    UPDATE ${sharedTable("sync_metadata")} SET "cursorId" = "cursorId"
    WHERE "key" = ${PREPROD_PAUSE_KEY}`;
}

/**
 * The pause and generation with the 20 most recent pause changes, newest
 * first. Throws when the value cannot be read, so a route answers 500.
 */
export async function preprodControlOf(db: DbClient) {
  const control = await readControl(db);
  const paused = control.state === "paused";
  const { changes } = await preprodAccessOf(db, PAUSE_TARGET, !paused);
  return {
    paused,
    generation: control.generation,
    changes: changes.map(({ enabled, ...change }) => ({
      ...change,
      paused: !enabled,
    })),
  };
}

/**
 * Pauses or opens Preprod and records the change in one transaction, and
 * answers from that transaction, as `setPreprodAccess` does. A value the row
 * already holds changes nothing and records nothing; a missing row already
 * reads as paused. The pause row stays locked until the commit, a repeat
 * included, so two switches at once run one after the other: two equal ones
 * record one change, and each answer is one moment's state and history.
 */
export function setPreprodPaused(input: {
  paused: boolean;
  operatorId: string;
  reason: string;
}) {
  const { paused, operatorId, reason } = input;
  const value = paused ? PAUSED : OPEN;
  return prisma.$transaction(async (tx) => {
    // The fence creates a missing row as paused: the update below then
    // decides alone whether anything changes.
    await fencePause(tx);
    const { count } = await tx.syncMetadata.updateMany({
      where: {
        key: PREPROD_PAUSE_KEY,
        OR: [{ cursorId: { not: value } }, { cursorId: null }],
      },
      data: { cursorId: value },
    });
    if (count > 0) {
      await recordPreprodAccessChange(tx, PAUSE_TARGET, {
        enabled: !paused,
        operatorId,
        reason,
      });
    }
    return preprodControlOf(tx);
  });
}

/**
 * Raises the generation by one and returns the new number; the first raise
 * gives 1. One statement under the row's lock, so two raises at once give two
 * numbers. A stored value the reader would not accept (not canonical decimal
 * text, or at the safe-integer limit) is left as it is, and the raise throws.
 * The pause row is fenced first (`fencePause`), so a Preprod row being
 * written (`networkStamp`) commits before the raise or sees the new number.
 * Called by the wipe (ticket 41), by no route.
 */
export async function raisePreprodGeneration(): Promise<number> {
  const [row] = await prisma.$transaction(async (tx) => {
    await fencePause(tx);
    // The CASE keeps the cast from running on text that is not a count.
    return tx.$queryRaw<{ generation: string }[]>`
    INSERT INTO ${sharedTable("sync_metadata")} AS m ("id", "key", "cursorId", "lastSyncedAt", "updatedAt")
    VALUES (
      ${uuidv7()},
      ${PREPROD_GENERATION_KEY},
      '1',
      clock_timestamp() AT TIME ZONE 'UTC',
      clock_timestamp() AT TIME ZONE 'UTC'
    )
    ON CONFLICT ("key") DO UPDATE SET
      "cursorId" = (m."cursorId"::bigint + 1)::text,
      "lastSyncedAt" = EXCLUDED."lastSyncedAt",
      "updatedAt" = EXCLUDED."updatedAt"
    WHERE CASE
      WHEN m."cursorId" ~ '^(0|[1-9][0-9]{0,15})$'
        THEN m."cursorId"::bigint < ${Number.MAX_SAFE_INTEGER}
      ELSE false
    END
    RETURNING m."cursorId" AS generation`;
  });
  if (!row) {
    throw new Error(
      "The stored Preprod generation is not a count; it was not raised",
    );
  }
  return Number(row.generation);
}
