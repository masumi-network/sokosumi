import { randomUUID } from "node:crypto";
import type { Prisma, SokoBotSchedule } from "@sokosumi/database";
import { hasAssignedOrganizationSeat } from "@sokosumi/database/helpers";
import { netType, sharedTable } from "@sokosumi/database/sql-tables";
import {
  evaluateScheduleStopRule,
  getSokoBotVersion,
  type OwnerAuthority,
  OwnerAuthorityError,
  parseOwnerAuthority,
  type SokoBotCapability,
} from "@sokosumi/soko-bot";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { computeNextRunWithMinimumInterval } from "@/helpers/cron";
import { conflict } from "@/helpers/error";
import { requireAssignedOrganizationSeat } from "@/helpers/organization-assigned-seat";
import { networkStamp } from "@/helpers/preprod-control";
import { isSharedSokoBot } from "@/helpers/soko-bot-kind";
import { ME_SOKO_BOT, memberSokoBot } from "@/helpers/soko-bot-resolver";
import { sokoBotForTurnMember } from "@/helpers/soko-bot-turn-authority";
import { sokoBotWorkspaceAccessWhere } from "@/helpers/soko-bot-workspace-access";
import { AI_BUDGET_EXCEEDED } from "@/lib/ai-gateway-budget";
import {
  createNetworkScope,
  type NetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { isPreprodOn, type Network } from "@/lib/network";
import { sokoBotScheduleActingUserId } from "@/lib/soko-bot/acting-user";
import {
  checkScheduleFirstRunCapabilities,
  intersectOwnerAuthority,
} from "@/lib/soko-bot/owner-authority";
import {
  effectiveRuns,
  isCronTime,
  nextEffectiveRun,
  type ScheduleRunChange,
} from "@/lib/soko-bot/schedule-run-changes";
import { storedScheduleCapabilities } from "@/lib/soko-bot/system-routes";
import { RUN_HORIZON_MS } from "@/services/task-schedule-runs.service";

const MIN_SCHEDULE_INTERVAL_MS = 60_000;
/** The owner's own schedules; the bot's system rhythms do not count. */
export const MAX_ACTIVE_SOKO_BOT_SCHEDULES = 10;
/** Consecutive failed runs after which a schedule switches itself off. */
export const MAX_CONSECUTIVE_SCHEDULE_FAILURES = 5;

/**
 * Turn failures of the platform (runtime, sandbox, deploy, limit), not the
 * schedule's. The sandbox supervisor reports a runner that died as
 * `runner_exited` and a sandbox that never started as `sandbox_launch_failed`.
 */
const PLATFORM_TURN_FAILURES: ReadonlySet<string> = new Set([
  AI_BUDGET_EXCEEDED,
  "busy",
  "runner_exited",
  "runtime_start_ambiguous",
  "runtime_start_failed",
  "runtime_stream_interrupted",
  "runtime_unreachable",
  "sandbox_launch_failed",
  "start_aborted",
  "turn_deadline_exceeded",
]);

/**
 * Whether a failed turn says nothing about its schedule: the platform failed
 * it (a provider or gateway error is stored by its class name, `AI_…` or
 * `Gateway…`). Such failures do not count toward switching a schedule off,
 * so an outage cannot turn off every bot's rhythms.
 */
export function isPlatformTurnFailure(errorKind: string | null): boolean {
  if (!errorKind) return false;
  return (
    PLATFORM_TURN_FAILURES.has(errorKind) ||
    errorKind.startsWith("AI_") ||
    errorKind.startsWith("Gateway")
  );
}

export class SokoBotScheduleNotFoundError extends Error {}
export class SokoBotScheduleValidationError extends Error {}

export interface ScheduleAuthorityResolveContext {
  scheduleId: string;
  sokoBotId: string;
  workspaceId: string;
  existingAuthority: OwnerAuthority | null;
  botProjectId: string | null;
  botVersionId: string | null;
  sharedBot: boolean;
}

export type ResolveScheduleAuthority = (
  context: ScheduleAuthorityResolveContext,
) => OwnerAuthority | undefined;

function resolveScheduleAuthorityField(
  resolve: ResolveScheduleAuthority,
  context: ScheduleAuthorityResolveContext,
): OwnerAuthority | undefined {
  try {
    return resolve(context);
  } catch (error) {
    if (error instanceof OwnerAuthorityError) {
      throw new SokoBotScheduleValidationError(error.message);
    }
    throw error;
  }
}

export interface CreateSokoBotScheduleInput {
  network: Network;
  expectedPreprodGeneration?: number | null;
  /** The member who asked; null when a shared bot acts on its own. */
  userId: string | null;
  workspaceId: string;
  /** The bot a turn runs as; without it, the caller's personal bot. */
  sokoBotId?: string;
  name: string;
  timezone: string;
  /** Recurring runs; exactly one of `cronExpression` and `runAt`. */
  cronExpression?: string;
  /** One run at this instant (ISO 8601), then the schedule disables itself. */
  runAt?: string;
  prompt: string;
  /** The writing turn's tools, when the bot wrote it; see the schema. */
  capabilityNames?: readonly string[];
  /** True when the caller explicitly declared the job's required tool list. */
  explicitCapabilities?: boolean;
  /** Work the schedule watches; it is removed once that work finishes. */
  taskId?: string;
  jobId?: string;
  /** Resolves the persisted OwnerAuthority bound to this schedule row. */
  resolveAuthority?: ResolveScheduleAuthority;
}

const MAX_ONE_TIME_LEAD_MS = 366 * 24 * 60 * 60 * 1_000;

function isRestricted(field: string | undefined): boolean {
  return field !== undefined && field !== "*" && field !== "?";
}

/**
 * Cron runs when day-of-month OR weekday matches once both are set, so
 * "0 10 1-7 * 1" fires every Monday and on the 1st–7th. Nobody means that.
 */
function assertNoDayOrTrap(cronExpression: string) {
  const fields = cronExpression.trim().split(/\s+/);
  const [dayOfMonth, , dayOfWeek] = fields.slice(-3);
  if (isRestricted(dayOfMonth) && isRestricted(dayOfWeek)) {
    throw new SokoBotScheduleValidationError(
      "Cron treats a day-of-month together with a weekday as either one, not both. For an nth weekday use `#` in the weekday field (first Monday: `0 10 * * 1#1`) and `*` for day-of-month.",
    );
  }
}

/** Minute, hour, day and month of `at` on the wall clock of `timezone`. */
function wallClockCron(at: Date, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return `${Number(parts.minute)} ${Number(parts.hour)} ${Number(parts.day)} ${Number(parts.month)} *`;
}

export function resolveScheduleTiming(
  input: { cronExpression?: string; runAt?: string; timezone: string },
  now = new Date(),
): { cronExpression: string; nextRunAt: Date; runOnce: boolean } {
  if (input.runAt) {
    const at = new Date(input.runAt);
    if (
      Number.isNaN(at.getTime()) ||
      at.getTime() <= now.getTime() ||
      at.getTime() - now.getTime() > MAX_ONE_TIME_LEAD_MS
    ) {
      throw new SokoBotScheduleValidationError(
        "runAt must be a moment in the future, within a year",
      );
    }
    let cronExpression: string;
    try {
      cronExpression = wallClockCron(at, input.timezone);
    } catch {
      throw new SokoBotScheduleValidationError(
        `Unknown timezone ${input.timezone}`,
      );
    }
    return { cronExpression, nextRunAt: at, runOnce: true };
  }
  if (!input.cronExpression) {
    throw new SokoBotScheduleValidationError(
      "Give a cronExpression for a recurring schedule or runAt for a one-time one",
    );
  }
  assertNoDayOrTrap(input.cronExpression);
  const nextRunAt = computeNextRunWithMinimumInterval(
    { cron: input.cronExpression, timezone: input.timezone, from: now },
    MIN_SCHEDULE_INTERVAL_MS,
  );
  if (!nextRunAt) {
    throw new SokoBotScheduleValidationError(
      "Invalid cron expression, timezone, or interval below one minute",
    );
  }
  return { cronExpression: input.cronExpression, nextRunAt, runOnce: false };
}

export interface UpdateSokoBotScheduleInput {
  /** The Network whose schedules the call reaches. */
  network: Network;
  /** The member editing; null when a shared bot acts on its own. */
  userId: string | null;
  scheduleId?: string;
  scheduleName?: string;
  workspaceId?: string;
  sokoBotId?: string;
  name?: string;
  enabled?: boolean;
  timezone?: string;
  cronExpression?: string;
  prompt?: string;
  /** Replaces the run's tools, when a person rewrote the schedule. */
  capabilityNames?: readonly string[];
  /** True when the caller explicitly declared the job's required tool list. */
  explicitCapabilities?: boolean;
  /**
   * The editing turn's tools, when a bot edits. A new prompt on the stored
   * tools needs every one of them: a narrower turn must not rewrite what a
   * wider job does.
   */
  editorCapabilities?: readonly string[];
  /** Skip, move or restore one run, shown to the caller at `expectedAt`. */
  run?: ScheduleRunChangeInput;
  /**
   * The caller is a bot that may not change its own built-in rhythms: only
   * a person changes or pauses those.
   */
  keepBuiltInRhythms?: boolean;
  /** Resolves an updated OwnerAuthority for this schedule row when needed. */
  resolveAuthority?: ResolveScheduleAuthority;
}

/**
 * The bot a schedule call reaches: one the member may reach, or, for a shared
 * bot acting on its own (`userId` null), that bot itself.
 */
function scheduleBot(
  userId: string | null,
  workspaceId: string,
  sokoBotId: string | undefined,
  db: Prisma.TransactionClient | typeof prisma,
) {
  if (userId !== null)
    return memberSokoBot(
      userId,
      workspaceId,
      sokoBotId ? { kind: "id", sokoBotId } : ME_SOKO_BOT,
      db,
    );
  return sokoBotId
    ? sokoBotForTurnMember(
        { sokoBotId, actingUserId: null, workspaceId },
        "notArchived",
        db,
      )
    : Promise.resolve(null);
}

/**
 * A shared bot's runs act for nobody, so the pool pays with no Seat check
 * (ADR 0057). The member who sets a run up needs their Seat instead.
 */
async function requireSharedBotScheduleSeat(
  userId: string | null,
  sokoBotId: string,
  db: Prisma.TransactionClient | typeof prisma,
) {
  if (userId === null) return;
  const bot = await db.sokoBot.findUnique({
    where: { id: sokoBotId },
    select: { userId: true, workspace: { select: { organizationId: true } } },
  });
  if (!bot || !isSharedSokoBot(bot)) return;
  await requireAssignedOrganizationSeat(
    userId,
    bot.workspace.organizationId,
    db,
  );
}

/** A watched Task or Job must be work of this workspace. */
async function requireWatchedWork(
  input: Pick<
    CreateSokoBotScheduleInput,
    "taskId" | "jobId" | "workspaceId" | "network" | "expectedPreprodGeneration"
  >,
  db: Prisma.TransactionClient | typeof prisma,
  scope: NetworkScope,
) {
  if (input.taskId) {
    const task = await db.task.findFirst({
      where: { id: input.taskId, workspaceId: input.workspaceId },
      select: { id: true },
    });
    if (!task)
      throw new SokoBotScheduleValidationError(
        "The Task to watch is not in this workspace",
      );
  }
  if (input.jobId) {
    const query = {
      where: { id: input.jobId, workspaceId: input.workspaceId },
      select: { id: true },
    } as const;
    const net =
      input.network === "preprod" &&
      input.expectedPreprodGeneration !== undefined
        ? null
        : sharedTxAsNetworkDb(scope, db);
    const job = net
      ? await net.job.findFirst(query)
      : (
          await db.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM ${scope.networkTable("Job")}
            WHERE "id" = ${input.jobId}
              AND "workspaceId" = ${input.workspaceId}::uuid`
        )[0];
    if (!job)
      throw new SokoBotScheduleValidationError(
        "The Job to watch is not in this workspace",
      );
  }
}

/**
 * The schedule's own statements on the split layout, where a shared-side
 * transaction reaches a Network table by raw SQL only. Today's layout runs the
 * Prisma call each one replaces. Each is sent where that call was sent, and
 * none relies on a failing statement for an expected outcome.
 */
type ScheduleDb = Pick<Prisma.TransactionClient, "$queryRaw">;

/** A Prisma `update`'s `updatedAt`: the application's clock. */
const scheduleClock = () => new Date();

async function readBuiltInRhythmNames(
  scope: NetworkScope,
  db: ScheduleDb,
  sokoBotId: string,
) {
  return db.$queryRaw<{ name: string }[]>`
    SELECT "name" FROM ${scope.networkTable("soko_bot_schedule")}
    WHERE "sokoBotId" = ${sokoBotId}::uuid AND "systemKey" IS NOT NULL
    ORDER BY "createdAt", "id"`;
}

async function countActiveSchedules(
  scope: NetworkScope,
  db: ScheduleDb,
  sokoBotId: string,
) {
  const [row] = await db.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS "count" FROM ${scope.networkTable("soko_bot_schedule")}
    WHERE "sokoBotId" = ${sokoBotId}::uuid AND "enabled" = true AND "systemKey" IS NULL`;
  return row?.count ?? 0;
}

interface NewScheduleRow {
  /** Minted before the row's time is taken. */
  id: string;
  network: Network;
  preprodGeneration: number | null;
  sokoBotId: string;
  requestedByUserId: string | null;
  workspaceId: string;
  name: string;
  timezone: string;
  cronExpression: string;
  runOnce: boolean;
  prompt: string;
  nextRunAt: Date;
  capabilityNames: string[];
  taskId: string | null;
  jobId: string | null;
  authority: OwnerAuthority | undefined;
}

async function insertSchedule(
  scope: NetworkScope,
  db: ScheduleDb,
  row: NewScheduleRow,
) {
  const updatedAt = scheduleClock();
  const authority =
    row.authority === undefined ? null : JSON.stringify(row.authority);
  const [created] = await db.$queryRaw<SokoBotSchedule[]>`
    INSERT INTO ${scope.networkTable("soko_bot_schedule")} (
      "id", "updatedAt", "network", "preprodGeneration", "sokoBotId",
      "requestedByUserId", "workspaceId", "name", "timezone", "cronExpression",
      "runOnce", "prompt", "nextRunAt", "capabilityNames", "taskId", "jobId",
      "authority"
    ) VALUES (
      ${row.id}::uuid, ${updatedAt}::timestamp, ${row.network},
      ${row.preprodGeneration}::int, ${row.sokoBotId}::uuid,
      ${row.requestedByUserId}, ${row.workspaceId}::uuid, ${row.name},
      ${row.timezone}, ${row.cronExpression}, ${row.runOnce}::boolean,
      ${row.prompt}, ${row.nextRunAt}::timestamp, ${row.capabilityNames}::text[],
      ${row.taskId}, ${row.jobId}, ${authority}::jsonb
    )
    RETURNING *`;
  return created!;
}

/**
 * Schedules of one bot or workspace, oldest first: the member's own (those of
 * the personal bots they own, `ownerUserId`) or a shared bot's. A schedule's
 * bot always exists, so the join drops no row.
 */
async function readSchedules(
  scope: NetworkScope,
  db: ScheduleDb,
  where: {
    id?: string;
    ownerUserId?: string;
    workspaceId?: string;
    sokoBotId?: string;
  },
) {
  return db.$queryRaw<SokoBotSchedule[]>`
    SELECT s.* FROM ${scope.networkTable("soko_bot_schedule")} s
    JOIN ${sharedTable("soko_bot")} b ON b."id" = s."sokoBotId"
    WHERE (${where.id ?? null}::uuid IS NULL OR s."id" = ${where.id ?? null}::uuid)
      AND (${where.ownerUserId ?? null}::text IS NULL OR b."userId" = ${where.ownerUserId ?? null})
      AND (${where.workspaceId ?? null}::uuid IS NULL OR s."workspaceId" = ${where.workspaceId ?? null}::uuid)
      AND (${where.sokoBotId ?? null}::uuid IS NULL OR s."sokoBotId" = ${where.sokoBotId ?? null}::uuid)
    ORDER BY s."createdAt", s."id"`;
}

async function readScheduleById(
  scope: NetworkScope,
  db: ScheduleDb,
  id: string,
) {
  const [row] = await db.$queryRaw<SokoBotSchedule[]>`
    SELECT * FROM ${scope.networkTable("soko_bot_schedule")}
    WHERE "id" = ${id}::uuid`;
  return row ?? null;
}

/** The row `updateSokoBotSchedule` re-reads under its lock; its bot is read apart. */
async function readCurrentSchedule(
  scope: NetworkScope,
  db: ScheduleDb,
  id: string,
) {
  const row = await scheduleStatements.readScheduleById(scope, db, id);
  if (!row) throw new SokoBotScheduleNotFoundError("Schedule not found.");
  return { ...row, sokoBot: null };
}

interface RunChangeRow {
  originalAt: Date;
  scheduledAt: Date | null;
}

async function readRunChanges(
  scope: NetworkScope,
  db: ScheduleDb,
  scheduleId: string,
) {
  return db.$queryRaw<RunChangeRow[]>`
    SELECT "originalAt", "scheduledAt"
    FROM ${scope.networkTable("soko_bot_schedule_run_change")}
    WHERE "scheduleId" = ${scheduleId}::uuid
    ORDER BY "originalAt"`;
}

/** The columns an edit sets; one that is absent keeps its value. None is ever set to NULL. */
interface ScheduleEdit {
  name?: string;
  enabled?: boolean;
  consecutiveFailures?: number;
  timezone?: string;
  cronExpression?: string;
  runOnce?: boolean;
  prompt?: string;
  capabilityNames?: string[];
  authority?: OwnerAuthority;
  nextRunAt?: Date;
}

async function editSchedule(
  scope: NetworkScope,
  db: ScheduleDb,
  id: string,
  edit: ScheduleEdit,
) {
  const authority =
    edit.authority === undefined ? null : JSON.stringify(edit.authority);
  const [row] = await db.$queryRaw<SokoBotSchedule[]>`
    UPDATE ${scope.networkTable("soko_bot_schedule")} SET
      "name" = COALESCE(${edit.name ?? null}::text, "name"),
      "enabled" = COALESCE(${edit.enabled ?? null}::boolean, "enabled"),
      "consecutiveFailures" = COALESCE(${edit.consecutiveFailures ?? null}::int, "consecutiveFailures"),
      "timezone" = COALESCE(${edit.timezone ?? null}::text, "timezone"),
      "cronExpression" = COALESCE(${edit.cronExpression ?? null}::text, "cronExpression"),
      "runOnce" = COALESCE(${edit.runOnce ?? null}::boolean, "runOnce"),
      "prompt" = COALESCE(${edit.prompt ?? null}::text, "prompt"),
      "capabilityNames" = COALESCE(${edit.capabilityNames ?? null}::text[], "capabilityNames"),
      "authority" = COALESCE(${authority}::jsonb, "authority"),
      "nextRunAt" = COALESCE(${edit.nextRunAt ?? null}::timestamp, "nextRunAt"),
      "updatedAt" = ${scheduleClock()}::timestamp
    WHERE "id" = ${id}::uuid
    RETURNING *`;
  return row!;
}

async function deleteRunChanges(
  scope: NetworkScope,
  db: ScheduleDb,
  scheduleId: string,
  originalAt?: Date,
) {
  await db.$queryRaw`
    DELETE FROM ${scope.networkTable("soko_bot_schedule_run_change")}
    WHERE "scheduleId" = ${scheduleId}::uuid
      AND (${originalAt ?? null}::timestamp IS NULL OR "originalAt" = ${originalAt ?? null}::timestamp)`;
}

async function setScheduleEnabled(
  scope: NetworkScope,
  db: ScheduleDb,
  id: string,
  enabled: boolean,
) {
  const [row] = await db.$queryRaw<SokoBotSchedule[]>`
    UPDATE ${scope.networkTable("soko_bot_schedule")}
    SET "enabled" = ${enabled}::boolean, "updatedAt" = ${scheduleClock()}::timestamp
    WHERE "id" = ${id}::uuid
    RETURNING *`;
  return row!;
}

async function moveOneTimeSchedule(
  scope: NetworkScope,
  db: ScheduleDb,
  id: string,
  move: { nextRunAt: Date; cronExpression: string },
) {
  const [row] = await db.$queryRaw<SokoBotSchedule[]>`
    UPDATE ${scope.networkTable("soko_bot_schedule")}
    SET "enabled" = true, "nextRunAt" = ${move.nextRunAt}::timestamp,
      "cronExpression" = ${move.cronExpression},
      "updatedAt" = ${scheduleClock()}::timestamp
    WHERE "id" = ${id}::uuid
    RETURNING *`;
  return row!;
}

async function setScheduleNextRun(
  scope: NetworkScope,
  db: ScheduleDb,
  id: string,
  nextRunAt: Date,
) {
  const [row] = await db.$queryRaw<SokoBotSchedule[]>`
    UPDATE ${scope.networkTable("soko_bot_schedule")}
    SET "nextRunAt" = ${nextRunAt}::timestamp, "updatedAt" = ${scheduleClock()}::timestamp
    WHERE "id" = ${id}::uuid
    RETURNING *`;
  return row!;
}

/** One run change per (schedule, originalAt): a second write replaces its time. */
async function upsertRunChange(
  scope: NetworkScope,
  db: ScheduleDb,
  change: { scheduleId: string; originalAt: Date; scheduledAt: Date | null },
) {
  const id = uuidv7();
  const updatedAt = scheduleClock();
  await db.$queryRaw`
    INSERT INTO ${scope.networkTable("soko_bot_schedule_run_change")}
      ("id", "updatedAt", "scheduleId", "originalAt", "scheduledAt")
    VALUES (${id}::uuid, ${updatedAt}::timestamp, ${change.scheduleId}::uuid,
      ${change.originalAt}::timestamp, ${change.scheduledAt}::timestamp)
    ON CONFLICT ("scheduleId", "originalAt")
    DO UPDATE SET "scheduledAt" = EXCLUDED."scheduledAt", "updatedAt" = EXCLUDED."updatedAt"`;
}

async function deleteScheduleRow(
  scope: NetworkScope,
  db: ScheduleDb,
  id: string,
) {
  const rows = await db.$queryRaw<{ id: string }[]>`
    DELETE FROM ${scope.networkTable("soko_bot_schedule")}
    WHERE "id" = ${id}::uuid
    RETURNING "id"`;
  if (rows.length === 0)
    throw new SokoBotScheduleNotFoundError("Schedule not found.");
}

/**
 * A Preprod create while Preprod is off is refused by `networkStamp`, as it
 * always was, before the scope's own refusal.
 */
async function createScheduleScope(
  input: CreateSokoBotScheduleInput,
  db: ScheduleDb,
): Promise<NetworkScope> {
  if (input.network !== "mainnet" && !isPreprodOn())
    await networkStamp(input, db);
  return createNetworkScope(input.network);
}

/**
 * Recurring prompts a Soko Bot runs on cron. Shared by the owner's console
 * and the bot's own `*_schedule` tools, so a bot can set up its own
 * check-ins without an approval round-trip.
 */
export async function createSokoBotSchedule(
  input: CreateSokoBotScheduleInput,
  transaction?: Prisma.TransactionClient,
) {
  const db = transaction ?? prisma;
  const { cronExpression, nextRunAt, runOnce } = resolveScheduleTiming(input);
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  if (!name || !prompt) {
    throw new SokoBotScheduleValidationError(
      "Schedule name and prompt are required",
    );
  }
  const bot = await scheduleBot(
    input.userId,
    input.workspaceId,
    input.sokoBotId,
    db,
  );
  if (!bot) throw new SokoBotScheduleNotFoundError("Soko Bot not found");
  await requireSharedBotScheduleSeat(input.userId, bot.id, db);
  const memberId = input.userId;
  // The resolver already placed a bot acting on its own in its workspace.
  const workspace =
    memberId === null
      ? { id: input.workspaceId }
      : await db.workspace.findFirst({
          where: {
            id: input.workspaceId,
            OR: [
              { userId: memberId },
              { organization: { members: { some: { userId: memberId } } } },
            ],
          },
          select: { id: true },
        });
  if (!workspace) throw new SokoBotScheduleNotFoundError("Workspace not found");
  const scope = await createScheduleScope(input, db);
  const derivedPreprod =
    input.network === "preprod" &&
    input.expectedPreprodGeneration !== undefined;
  if (!derivedPreprod) await requireWatchedWork(input, db, scope);
  const botDetails =
    input.resolveAuthority || (input.capabilityNames?.length ?? 0) > 0
      ? await db.sokoBot.findUnique({
          where: { id: bot.id },
          select: { userId: true, projectId: true, versionId: true },
        })
      : null;
  const link = { taskId: input.taskId ?? null, jobId: input.jobId ?? null };
  const mutate = async (tx: Prisma.TransactionClient) => {
    const scheduleName = name.slice(0, 120);
    // Built-in rhythms keep their reserved names. Check them with literal
    // case-insensitive equality in JS (never Prisma `mode: "insensitive"`,
    // which compiles to ILIKE and treats `%`/`_` as SQL wildcards).
    // Custom schedules are never upserted by name — every create inserts a
    // new row, and edits go through updateSokoBotSchedule.
    const net = sharedTxAsNetworkDb(scope, tx);
    const builtIns = net
      ? await net.sokoBotSchedule.findMany({
          where: { sokoBotId: bot.id, systemKey: { not: null } },
          select: { name: true },
        })
      : await scheduleStatements.readBuiltInRhythmNames(scope, tx, bot.id);
    const builtInMatch = builtIns.find(
      (row) => row.name.toLowerCase() === scheduleName.toLowerCase(),
    );
    if (builtInMatch) {
      throw new SokoBotScheduleValidationError(
        `"${builtInMatch.name}" is a built-in rhythm. Choose a different name for a custom schedule, or update the built-in rhythm's timing instead.`,
      );
    }
    const activeCount = net
      ? await net.sokoBotSchedule.count({
          where: { sokoBotId: bot.id, enabled: true, systemKey: null },
        })
      : await scheduleStatements.countActiveSchedules(scope, tx, bot.id);
    if (activeCount >= MAX_ACTIVE_SOKO_BOT_SCHEDULES) {
      throw new SokoBotScheduleValidationError(
        `Soko Bot supports at most ${MAX_ACTIVE_SOKO_BOT_SCHEDULES} active schedules`,
      );
    }
    const scheduleId = input.resolveAuthority ? randomUUID() : undefined;
    const nextAuthority =
      input.resolveAuthority && scheduleId
        ? resolveScheduleAuthorityField(input.resolveAuthority, {
            scheduleId,
            sokoBotId: bot.id,
            workspaceId: input.workspaceId,
            existingAuthority: null,
            botProjectId: botDetails?.projectId ?? null,
            botVersionId: botDetails?.versionId ?? null,
            sharedBot: botDetails ? isSharedSokoBot(botDetails) : false,
          })
        : undefined;
    if (
      nextAuthority !== undefined &&
      scheduleId !== undefined &&
      (input.capabilityNames?.length ?? 0) > 0
    ) {
      const botUserId = botDetails?.userId ?? null;
      const capabilityCheck = checkScheduleFirstRunCapabilities({
        scheduleId,
        sokoBotId: bot.id,
        workspaceId: input.workspaceId,
        authority: nextAuthority,
        actingUserId: sokoBotScheduleActingUserId({
          requestedByUserId: input.userId,
          systemKey: null,
          sokoBot: { userId: botUserId },
        }),
        botUserId,
        botProjectId: botDetails?.projectId ?? null,
        botVersionId: botDetails?.versionId ?? null,
        requestedCapabilities: input.capabilityNames ?? [],
        explicitCapabilities: input.explicitCapabilities,
      });
      if (!capabilityCheck.ok) {
        throw new SokoBotScheduleValidationError(capabilityCheck.detail);
      }
    }
    const stamp = await networkStamp(input, tx);
    if (derivedPreprod) await requireWatchedWork(input, tx, scope);
    if (!net) {
      return scheduleStatements.insertSchedule(scope, tx, {
        id: scheduleId ?? uuidv7(),
        network: stamp.network,
        preprodGeneration: stamp.preprodGeneration ?? null,
        sokoBotId: bot.id,
        requestedByUserId: input.userId,
        workspaceId: input.workspaceId,
        name: name.slice(0, 120),
        timezone: input.timezone,
        cronExpression,
        runOnce,
        prompt: prompt.slice(0, 20_000),
        nextRunAt,
        capabilityNames: [...(input.capabilityNames ?? [])],
        ...link,
        authority: nextAuthority,
      });
    }
    return net.sokoBotSchedule.create({
      data: {
        ...stamp,
        ...(scheduleId ? { id: scheduleId } : {}),
        sokoBotId: bot.id,
        requestedByUserId: input.userId,
        workspaceId: input.workspaceId,
        name: name.slice(0, 120),
        timezone: input.timezone,
        cronExpression,
        runOnce,
        prompt: prompt.slice(0, 20_000),
        nextRunAt,
        capabilityNames: [...(input.capabilityNames ?? [])],
        ...link,
        ...(nextAuthority !== undefined
          ? { authority: nextAuthority as Prisma.InputJsonValue }
          : {}),
      },
    });
  };
  return transaction
    ? mutate(transaction)
    : serializableTransaction(
        mutate,
        "Soko Bot schedule creation collided with another request",
      );
}

/**
 * Any member with access configures a shared bot, so its schedules are not
 * limited to the member who wrote them. `null` for a personal bot.
 */
async function sharedBotScheduleScope(
  userId: string | null,
  ref: { workspaceId?: string; sokoBotId?: string },
  db: Prisma.TransactionClient | typeof prisma,
): Promise<{ workspaceId: string; sokoBotId: string } | null> {
  if (!ref.workspaceId || !ref.sokoBotId) return null;
  const bot = await scheduleBot(userId, ref.workspaceId, ref.sokoBotId, db);
  return bot && isSharedSokoBot(bot)
    ? { workspaceId: ref.workspaceId, sokoBotId: ref.sokoBotId }
    : null;
}

/**
 * Resolves a supplied id directly; otherwise resolves `scheduleName` only when
 * exactly one accessible schedule matches the exact (case-insensitive) literal
 * name. Never uses SQL pattern matching (`ILIKE`), and refuses ambiguous names
 * with each matching id so the caller can address the intended row by id.
 */
async function findScheduleForUser(
  scope: NetworkScope,
  userId: string | null,
  ref: {
    scheduleId?: string;
    scheduleName?: string;
    workspaceId?: string;
    sokoBotId?: string;
  },
  transaction?: Prisma.TransactionClient,
) {
  const db = transaction ?? prisma;
  const net = sharedTxAsNetworkDb(scope, db);
  // A member's own lookup reaches their personal bot's schedules, whoever
  // asked for them; a shared bot's schedules need the shared lookup below.
  const own =
    userId === null
      ? null
      : {
          ...(ref.workspaceId !== undefined
            ? { workspaceId: ref.workspaceId }
            : {}),
          ...(ref.sokoBotId !== undefined ? { sokoBotId: ref.sokoBotId } : {}),
          sokoBot: { userId },
        };
  if (ref.scheduleId) {
    const byId = { OR: [{ id: ref.scheduleId }] };
    const schedule =
      own &&
      (net
        ? await net.sokoBotSchedule.findFirst({ where: { ...own, ...byId } })
        : (
            await scheduleStatements.readSchedules(scope, db, {
              id: ref.scheduleId,
              ownerUserId: userId ?? undefined,
              workspaceId: ref.workspaceId,
              sokoBotId: ref.sokoBotId,
            })
          )[0]);
    if (schedule) return schedule;
    const shared = await sharedBotScheduleScope(userId, ref, db);
    const sharedSchedule =
      shared &&
      (net
        ? await net.sokoBotSchedule.findFirst({
            where: { ...shared, ...byId },
          })
        : (
            await scheduleStatements.readSchedules(scope, db, {
              id: ref.scheduleId,
              ...shared,
            })
          )[0]);
    if (sharedSchedule) return sharedSchedule;
    const listed = shared ?? own;
    const existing = listed
      ? net
        ? await net.sokoBotSchedule.findMany({
            where: listed,
            select: { id: true, name: true },
            orderBy: { createdAt: "asc" },
          })
        : await scheduleStatements.readSchedules(scope, db, {
            ...(shared ?? {
              ownerUserId: userId ?? undefined,
              workspaceId: ref.workspaceId,
              sokoBotId: ref.sokoBotId,
            }),
          })
      : [];
    const hint =
      existing.length === 0
        ? "There are no schedules."
        : `Existing schedules: ${existing.map((s) => `${s.name} (${s.id})`).join("; ")}.`;
    throw new SokoBotScheduleNotFoundError(`Schedule not found. ${hint}`);
  }

  const trimmedName = ref.scheduleName?.trim();
  const wantedName = trimmedName?.toLowerCase();
  const matchLiteralName = <T extends { id: string; name: string }>(
    rows: T[],
  ): T | null => {
    if (!wantedName) return null;
    const matches = rows.filter(
      (row) => row.name.trim().toLowerCase() === wantedName,
    );
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      throw new SokoBotScheduleValidationError(
        `Multiple schedules are named "${trimmedName}": ${matches.map((s) => `${s.name} (${s.id})`).join("; ")}. Pass scheduleId to pick which one.`,
      );
    }
    return null;
  };

  const ownRows = own
    ? net
      ? await net.sokoBotSchedule.findMany({
          where: own,
          orderBy: { createdAt: "asc" },
        })
      : await scheduleStatements.readSchedules(scope, db, {
          ownerUserId: userId ?? undefined,
          workspaceId: ref.workspaceId,
          sokoBotId: ref.sokoBotId,
        })
    : null;
  const ownMatch = ownRows ? matchLiteralName(ownRows) : null;
  if (ownMatch) return ownMatch;

  const shared = await sharedBotScheduleScope(userId, ref, db);
  const sharedRows = shared
    ? net
      ? await net.sokoBotSchedule.findMany({
          where: shared,
          orderBy: { createdAt: "asc" },
        })
      : await scheduleStatements.readSchedules(scope, db, shared)
    : null;
  const sharedMatch = sharedRows ? matchLiteralName(sharedRows) : null;
  if (sharedMatch) return sharedMatch;

  const existing = sharedRows ?? ownRows ?? [];
  const hint =
    existing.length === 0
      ? "There are no schedules."
      : `Existing schedules: ${existing.map((s) => `${s.name} (${s.id})`).join("; ")}.`;
  throw new SokoBotScheduleNotFoundError(`Schedule not found. ${hint}`);
}

export async function updateSokoBotSchedule(
  input: UpdateSokoBotScheduleInput,
  transaction?: Prisma.TransactionClient,
) {
  const scope = createNetworkScope(input.network);
  if (input.run) {
    const db = transaction ?? prisma;
    const schedule = await findScheduleForUser(
      scope,
      input.userId,
      input,
      transaction,
    );
    await requireSharedBotScheduleSeat(input.userId, schedule.sokoBotId, db);
    if (input.keepBuiltInRhythms && schedule.systemKey)
      throw new SokoBotScheduleValidationError(
        `"${schedule.name}" is one of your built-in rhythms and stays as it is. For something the owner wants on a schedule, such as a reminder, create a separate schedule with create_schedule.`,
      );
    return changeScheduleRun(scope, schedule, input.run, transaction);
  }

  const mutate = async (tx: Prisma.TransactionClient) => {
    const found = await findScheduleForUser(scope, input.userId, input, tx);
    const net = sharedTxAsNetworkDb(scope, tx);
    // Lock the schedule row FIRST (same lock claimDueOccurrence and Calendar
    // run changes take) and re-read it before resolving authority or writing so
    // a concurrent UI stop-rule edit can never overwrite a teammate's downgrade.
    await tx.$queryRaw`
      SELECT "id" FROM ${scope.networkTable("soko_bot_schedule")}
      WHERE "id" = ${found.id}::uuid
      FOR UPDATE
    `;
    const schedule = net
      ? typeof net.sokoBotSchedule.findUnique === "function"
        ? await net.sokoBotSchedule.findUnique({ where: { id: found.id } })
        : found
      : await scheduleStatements.readScheduleById(scope, tx, found.id);
    if (!schedule) {
      throw new SokoBotScheduleNotFoundError("Schedule not found.");
    }
    await requireSharedBotScheduleSeat(input.userId, schedule.sokoBotId, tx);
    if (input.keepBuiltInRhythms && schedule.systemKey)
      throw new SokoBotScheduleValidationError(
        `"${schedule.name}" is one of your built-in rhythms and stays as it is. For something the owner wants on a schedule, such as a reminder, create a separate schedule with create_schedule.`,
      );
    // A built-in rhythm keeps its purpose and fixed system route: Joseph's
    // end-of-day was rewritten into another job (2026-11-08) and the console
    // went on describing the built-in. Its time, timezone and on/off change;
    // anything else (name, prompt, or capabilities) is a schedule of its own.
    const unchangedBuiltInPrompt =
      input.prompt !== undefined && input.prompt.trim() === schedule.prompt;
    if (
      schedule.systemKey &&
      ((input.name !== undefined && input.name.trim() !== schedule.name) ||
        (input.prompt !== undefined && !unchangedBuiltInPrompt) ||
        (input.capabilityNames !== undefined &&
          (input.explicitCapabilities === true || !unchangedBuiltInPrompt)))
    )
      throw new SokoBotScheduleValidationError(
        `"${schedule.name}" is a built-in rhythm: only its time, timezone and on/off change. For another job, create a schedule of its own, and pause this one if it should stop.`,
      );
    if (
      input.editorCapabilities &&
      input.capabilityNames === undefined &&
      input.prompt !== undefined &&
      input.prompt.trim() !== schedule.prompt
    ) {
      const editor = new Set(input.editorCapabilities);
      const missing = storedScheduleCapabilities(
        schedule.capabilityNames,
      ).filter((capability) => !editor.has(capability));
      if (missing.length > 0)
        throw new SokoBotScheduleValidationError(
          `"${schedule.name}" runs with tools this turn does not have (${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ", …" : ""}), so this turn cannot change its prompt on them. Pass capabilities with only the tools the new job needs from your own, or leave the prompt for the owner to change in chat.`,
        );
    }
    const timezone = input.timezone ?? schedule.timezone;
    const cronExpression = input.cronExpression ?? schedule.cronExpression;
    if (input.cronExpression) assertNoDayOrTrap(input.cronExpression);
    const now = new Date();
    const nextRunAt = computeNextRunWithMinimumInterval(
      { cron: cronExpression, timezone, from: now },
      MIN_SCHEDULE_INTERVAL_MS,
    );
    if (!nextRunAt) {
      throw new SokoBotScheduleValidationError(
        "Invalid cron expression, timezone, or interval below one minute",
      );
    }
    const timingChanged =
      input.timezone !== undefined || input.cronExpression !== undefined;
    const reactivated =
      input.enabled === true && !schedule.enabled && schedule.nextRunAt <= now;
    // Turned back on: the next run counts the runs moved or skipped meanwhile.
    const restartAt =
      reactivated && !timingChanged
        ? nextEffectiveRun(
            { cronExpression, timezone },
            net
              ? await net.sokoBotScheduleRunChange.findMany({
                  where: { scheduleId: schedule.id },
                  select: { originalAt: true, scheduledAt: true },
                })
              : await scheduleStatements.readRunChanges(scope, tx, schedule.id),
            now,
            nextRunAt,
          )
        : nextRunAt;
    const existingAuthority = parseOwnerAuthority(schedule.authority);
    const botDetails =
      input.resolveAuthority ||
      (input.capabilityNames !== undefined &&
        existingAuthority !== null &&
        schedule.systemKey === null)
        ? await tx.sokoBot.findUnique({
            where: { id: schedule.sokoBotId },
            select: { userId: true, projectId: true, versionId: true },
          })
        : null;
    const nextAuthority = input.resolveAuthority
      ? resolveScheduleAuthorityField(input.resolveAuthority, {
          scheduleId: schedule.id,
          sokoBotId: schedule.sokoBotId,
          workspaceId: schedule.workspaceId,
          existingAuthority,
          botProjectId: botDetails?.projectId ?? null,
          botVersionId: botDetails?.versionId ?? null,
          sharedBot: botDetails ? isSharedSokoBot(botDetails) : false,
        })
      : undefined;
    const effectiveUpdatedAuthority = nextAuthority ?? existingAuthority;
    if (
      effectiveUpdatedAuthority !== null &&
      schedule.systemKey === null &&
      (input.capabilityNames?.length ?? 0) > 0
    ) {
      const botUserId = botDetails?.userId ?? null;
      const capabilityCheck = checkScheduleFirstRunCapabilities({
        scheduleId: schedule.id,
        sokoBotId: schedule.sokoBotId,
        workspaceId: schedule.workspaceId,
        authority: effectiveUpdatedAuthority,
        actingUserId: sokoBotScheduleActingUserId({
          requestedByUserId: schedule.requestedByUserId,
          systemKey: schedule.systemKey,
          sokoBot: { userId: botUserId },
        }),
        botUserId,
        botProjectId: botDetails?.projectId ?? null,
        botVersionId: botDetails?.versionId ?? null,
        requestedCapabilities: input.capabilityNames ?? [],
        explicitCapabilities: input.explicitCapabilities,
        now,
      });
      if (!capabilityCheck.ok) {
        throw new SokoBotScheduleValidationError(capabilityCheck.detail);
      }
    }
    const data = {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.enabled === true && !schedule.enabled
        ? { consecutiveFailures: 0 }
        : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      ...(input.cronExpression !== undefined
        ? { cronExpression: input.cronExpression }
        : {}),
      // A new cron makes a one-time schedule recurring.
      ...(input.cronExpression ? { runOnce: false } : {}),
      ...(input.prompt !== undefined ? { prompt: input.prompt.trim() } : {}),
      ...(input.capabilityNames && !schedule.systemKey
        ? { capabilityNames: [...input.capabilityNames] }
        : {}),
      ...(nextAuthority !== undefined
        ? { authority: nextAuthority as Prisma.InputJsonValue }
        : {}),
      ...(timingChanged || reactivated
        ? { nextRunAt: restartAt ?? nextRunAt }
        : {}),
      // New timing: moved or skipped runs of the old one no longer apply.
      ...(timingChanged ? { runChanges: { deleteMany: {} } } : {}),
    };
    const effectiveAuthority =
      nextAuthority ?? parseOwnerAuthority(schedule.authority);
    const wantsEnabled = input.enabled ?? schedule.enabled;
    // Metadata-only edits (e.g. a chat rename where resolveAuthority returns
    // undefined) must not re-trigger an already-saved count stop rule; only an
    // explicit authority/rule update or an explicit re-enable does, and only
    // after passing the live grant check shared with settlement and due claims.
    const checksCountLimit =
      wantsEnabled &&
      effectiveAuthority?.stopRule.mode === "ends_after_runs" &&
      (nextAuthority !== undefined || input.enabled === true);
    let countLimitAlreadyMet = false;
    let currentlyEnabled = schedule.enabled;
    if (checksCountLimit) {
      const current = net
        ? await net.sokoBotSchedule.findUniqueOrThrow({
            where: { id: schedule.id },
            select: {
              completedRuns: true,
              enabled: true,
              authority: true,
              sokoBot: { select: SCHEDULE_STOP_AUTHORITY_BOT_SELECT },
            },
          })
        : await scheduleStatements.readCurrentSchedule(scope, tx, schedule.id);
      const liveCompletedRuns =
        typeof current.completedRuns === "number"
          ? current.completedRuns
          : (schedule.completedRuns ?? 0);
      if (typeof current.enabled === "boolean") {
        currentlyEnabled = current.enabled;
      }
      const liveAuthority =
        nextAuthority ?? current.authority ?? schedule.authority;
      const parsedLive = parseOwnerAuthority(liveAuthority);
      if (
        parsedLive?.stopRule.mode === "ends_after_runs" &&
        liveCompletedRuns >= parsedLive.stopRule.maxRuns
      ) {
        const liveBot =
          current.sokoBot ??
          (await tx.sokoBot.findUnique({
            where: { id: schedule.sokoBotId },
            select: SCHEDULE_STOP_AUTHORITY_BOT_SELECT,
          }));
        countLimitAlreadyMet = await isCountStopRuleAuthorizedAndMet(
          tx,
          {
            id: schedule.id,
            sokoBotId: schedule.sokoBotId,
            workspaceId: schedule.workspaceId,
            completedRuns: liveCompletedRuns,
            authority: liveAuthority,
            sokoBot: liveBot,
          },
          now,
        );
      }
    }
    // The split layout's edit: the plain columns, and the old timing's run
    // changes deleted after the update, where Prisma's nested delete ran.
    const splitUpdate = async (override?: { enabled: false }) => {
      const {
        runChanges: _runChanges,
        authority: _authority,
        ...columns
      } = data;
      const row = await scheduleStatements.editSchedule(
        scope,
        tx,
        schedule.id,
        {
          ...columns,
          ...(nextAuthority !== undefined ? { authority: nextAuthority } : {}),
          ...override,
        },
      );
      if (timingChanged)
        await scheduleStatements.deleteRunChanges(scope, tx, schedule.id);
      return row;
    };
    if (countLimitAlreadyMet) {
      const updated = net
        ? await net.sokoBotSchedule.update({
            where: { id: schedule.id },
            data: { ...data, enabled: false },
          })
        : await splitUpdate({ enabled: false });
      await fenceUnstartedScheduleRunsInScope(scope, tx, schedule.id, now);
      return updated;
    }
    if (input.enabled === true && !currentlyEnabled) {
      const activeCount = net
        ? await net.sokoBotSchedule.count({
            where: {
              sokoBotId: schedule.sokoBotId,
              enabled: true,
              systemKey: null,
            },
          })
        : await scheduleStatements.countActiveSchedules(
            scope,
            tx,
            schedule.sokoBotId,
          );
      if (activeCount >= MAX_ACTIVE_SOKO_BOT_SCHEDULES) {
        throw new SokoBotScheduleValidationError(
          `Soko Bot supports at most ${MAX_ACTIVE_SOKO_BOT_SCHEDULES} active schedules`,
        );
      }
    }
    return net
      ? net.sokoBotSchedule.update({ where: { id: schedule.id }, data })
      : splitUpdate();
  };
  return transaction
    ? mutate(transaction)
    : serializableTransaction(
        mutate,
        "Soko Bot schedule update collided with another request",
      );
}

/** One run's change from the Calendar; see the request schema. */
export interface ScheduleRunChangeInput {
  /** The cron time the run belongs to; for a one-time schedule, its time. */
  originalAt: string;
  /** Where the caller saw it run; null when they saw it skipped. */
  expectedAt: string | null;
  action: "skip" | "move" | "restore";
  scheduledAt?: string;
}

const STALE_RUN = "The run changed; reload to see it";

/**
 * Skips, moves or restores one run and leaves the cron as it is, within the
 * planning window Task Schedule Runs have. A recurring schedule keeps the
 * change as a {@link ScheduleRunChange}; a one-time schedule moves, or is switched off and on.
 *
 * The schedule row is locked first, and the scheduler's claim takes the same
 * lock before it reads the changes and walks on. So either the claim runs
 * first and this change sees the run fired (409), or the change commits
 * first and the claim walks on with it. `expectedAt` refuses a change made
 * on a stale Calendar the same way. A one-time run is skipped by switching
 * its schedule off with the time kept, and put back by switching it on.
 */
async function changeScheduleRun(
  scope: NetworkScope,
  schedule: {
    id: string;
    systemKey: string | null;
    taskId: string | null;
    jobId: string | null;
  },
  change: ScheduleRunChangeInput,
  transaction?: Prisma.TransactionClient,
) {
  if (schedule.systemKey || schedule.taskId || schedule.jobId) {
    throw new SokoBotScheduleValidationError(
      "Only runs of schedules a member or the bot set up can be moved or skipped",
    );
  }
  const mutate = async (tx: Prisma.TransactionClient) => {
    const net = sharedTxAsNetworkDb(scope, tx);
    await tx.$queryRaw`
      SELECT "id" FROM ${scope.networkTable("soko_bot_schedule")}
      WHERE "id" = ${schedule.id}::uuid
      FOR UPDATE
    `;
    const current = net
      ? await net.sokoBotSchedule.findUniqueOrThrow({
          where: { id: schedule.id },
          include: {
            runChanges: { select: { originalAt: true, scheduledAt: true } },
          },
        })
      : {
          ...(await scheduleStatements.readCurrentSchedule(
            scope,
            tx,
            schedule.id,
          )),
          runChanges: await scheduleStatements.readRunChanges(
            scope,
            tx,
            schedule.id,
          ),
        };
    const now = new Date();
    const horizon = new Date(now.getTime() + RUN_HORIZON_MS);
    const originalAt = new Date(change.originalAt);
    const expectedAt = change.expectedAt ? new Date(change.expectedAt) : null;
    if (current.runOnce) {
      // A skipped one-time run is its schedule switched off with the time
      // kept, so the scheduler never claims it and Undo switches it back on.
      // A spent one (`lastRunAt`) is history.
      const shownAt = current.enabled ? current.nextRunAt : null;
      if (
        current.lastRunAt ||
        originalAt.getTime() !== current.nextRunAt.getTime() ||
        expectedAt?.getTime() !== shownAt?.getTime() ||
        current.nextRunAt <= now
      ) {
        throw conflict(STALE_RUN);
      }
      if (change.action === "skip") {
        if (!shownAt) throw conflict(STALE_RUN);
        return net
          ? net.sokoBotSchedule.update({
              where: { id: current.id },
              data: { enabled: false },
            })
          : scheduleStatements.setScheduleEnabled(scope, tx, current.id, false);
      }
      // Switching a skipped run back on counts as activating the schedule.
      if (
        !shownAt &&
        (net
          ? await net.sokoBotSchedule.count({
              where: {
                sokoBotId: current.sokoBotId,
                enabled: true,
                systemKey: null,
              },
            })
          : await scheduleStatements.countActiveSchedules(
              scope,
              tx,
              current.sokoBotId,
            )) >= MAX_ACTIVE_SOKO_BOT_SCHEDULES
      ) {
        throw new SokoBotScheduleValidationError(
          `Soko Bot supports at most ${MAX_ACTIVE_SOKO_BOT_SCHEDULES} active schedules`,
        );
      }
      if (change.action === "restore") {
        return net
          ? net.sokoBotSchedule.update({
              where: { id: current.id },
              data: { enabled: true },
            })
          : scheduleStatements.setScheduleEnabled(scope, tx, current.id, true);
      }
      const at = new Date(change.scheduledAt ?? "");
      if (
        Number.isNaN(at.getTime()) ||
        at <= now ||
        at.getTime() - now.getTime() > MAX_ONE_TIME_LEAD_MS
      ) {
        throw new SokoBotScheduleValidationError(
          "Move the run to a time in the future, within a year",
        );
      }
      // A one-time schedule's cron only mirrors its time for display.
      return net
        ? net.sokoBotSchedule.update({
            where: { id: current.id },
            data: {
              enabled: true,
              nextRunAt: at,
              cronExpression: wallClockCron(at, current.timezone),
            },
          })
        : scheduleStatements.moveOneTimeSchedule(scope, tx, current.id, {
            nextRunAt: at,
            cronExpression: wallClockCron(at, current.timezone),
          });
    }
    if (!current.enabled) throw conflict(STALE_RUN);

    const existing = current.runChanges.find(
      (row) => row.originalAt.getTime() === originalAt.getTime(),
    );
    if (!existing && !isCronTime(current, originalAt)) {
      throw new SokoBotScheduleValidationError(
        "The schedule has no run at originalAt",
      );
    }
    // Where the run fires now; null when it is skipped.
    const shownAt = existing ? existing.scheduledAt : originalAt;
    if (
      shownAt?.getTime() !== expectedAt?.getTime() ||
      // A run that is due or fired belongs to the scheduler.
      (shownAt && shownAt <= now)
    ) {
      throw conflict(STALE_RUN);
    }
    if (shownAt && shownAt > horizon) {
      throw new SokoBotScheduleValidationError(
        "Only runs in the next 90 days can be moved or skipped",
      );
    }

    let target: Date | null;
    if (change.action === "skip") {
      if (!shownAt) throw conflict(STALE_RUN);
      target = null;
    } else if (change.action === "restore") {
      if (originalAt <= now) {
        throw new SokoBotScheduleValidationError(
          "This run's own time has passed",
        );
      }
      target = originalAt;
    } else {
      target = new Date(change.scheduledAt ?? "");
      if (Number.isNaN(target.getTime()) || target <= now || target > horizon) {
        throw new SokoBotScheduleValidationError(
          "Move the run to a time in the future, within the next 90 days",
        );
      }
    }
    if (target && target.getTime() !== shownAt?.getTime()) {
      const taken = effectiveRuns(
        current,
        current.runChanges,
        new Date(target.getTime() - 1),
        new Date(target.getTime() + 1),
        2,
      ).some((run) => run.originalAt.getTime() !== originalAt.getTime());
      if (taken) {
        throw new SokoBotScheduleValidationError(
          "Another run of this schedule is already at that time",
        );
      }
    }

    const others = current.runChanges.filter((row) => row !== existing);
    const backAtItsTime = target?.getTime() === originalAt.getTime();
    const changes: ScheduleRunChange[] = backAtItsTime
      ? others
      : [...others, { originalAt, scheduledAt: target }];
    if (backAtItsTime) {
      if (net)
        await net.sokoBotScheduleRunChange.deleteMany({
          where: { scheduleId: current.id, originalAt },
        });
      else
        await scheduleStatements.deleteRunChanges(
          scope,
          tx,
          current.id,
          originalAt,
        );
    } else if (net) {
      await net.sokoBotScheduleRunChange.upsert({
        where: {
          scheduleId_originalAt: { scheduleId: current.id, originalAt },
        },
        create: { scheduleId: current.id, originalAt, scheduledAt: target },
        update: { scheduledAt: target },
      });
    } else {
      await scheduleStatements.upsertRunChange(scope, tx, {
        scheduleId: current.id,
        originalAt,
        scheduledAt: target,
      });
    }
    // A due run is the scheduler's: it walks on from there with these
    // changes. Otherwise the next run is the first one still to come.
    const nextRunAt =
      current.nextRunAt <= now
        ? current.nextRunAt
        : (nextEffectiveRun(current, changes, now) ?? current.nextRunAt);
    return net
      ? net.sokoBotSchedule.update({
          where: { id: current.id },
          data: { nextRunAt },
        })
      : scheduleStatements.setScheduleNextRun(scope, tx, current.id, nextRunAt);
  };
  // Serializable, as every activation is: switching a skipped one-time run
  // back on counts the active schedules, and two concurrent ones must not
  // both pass the cap.
  return transaction
    ? mutate(transaction)
    : serializableTransaction(mutate, STALE_RUN);
}

export async function deleteSokoBotSchedule(
  userId: string | null,
  ref: {
    /** The Network whose schedules the call reaches. */
    network: Network;
    scheduleId?: string;
    scheduleName?: string;
    workspaceId?: string;
    sokoBotId?: string;
  },
  transaction?: Prisma.TransactionClient,
): Promise<{ id: string; name: string }> {
  const scope = createNetworkScope(ref.network);
  const db = transaction ?? prisma;
  const schedule = await findScheduleForUser(scope, userId, ref, transaction);
  if (schedule.systemKey) {
    throw new SokoBotScheduleValidationError(
      `"${schedule.name}" is a built-in rhythm: it can be paused (update_schedule with enabled false), not deleted. Pause it and tell the owner it is paused and can be turned back on.`,
    );
  }
  const net = sharedTxAsNetworkDb(scope, db);
  if (net) await net.sokoBotSchedule.delete({ where: { id: schedule.id } });
  else await scheduleStatements.deleteScheduleRow(scope, db, schedule.id);
  return { id: schedule.id, name: schedule.name };
}

/** The split layout's statements, each beside the Prisma call it replaces; exported for their twin test. */
export const scheduleStatements = {
  readBuiltInRhythmNames,
  readCurrentSchedule,
  countActiveSchedules,
  insertSchedule,
  readSchedules,
  readScheduleById,
  readRunChanges,
  editSchedule,
  deleteRunChanges,
  setScheduleEnabled,
  moveOneTimeSchedule,
  setScheduleNextRun,
  upsertRunChange,
  deleteScheduleRow,
};

export interface LiveScheduleStopAuthorityInput {
  schedule: {
    id: string;
    sokoBotId: string;
    workspaceId: string;
    authority: unknown;
    sokoBot: {
      userId: string | null;
      archivedAt: Date | null;
      status: string;
      adminPausedAt: Date | null;
      projectId: string | null;
      versionId: string | null;
    } | null;
  };
  sokoBotId?: string;
  workspaceId?: string;
  actingUserId?: string | null;
  askedByKind?: "OWNER" | "TEAMMATE" | "ASSISTANT";
  versionId?: string | null;
  offeredCapabilities: readonly SokoBotCapability[];
  now: Date;
  checkOrganizationSeat?: (
    userId: string,
    organizationId: string | null,
    tx: Prisma.TransactionClient,
  ) => Promise<boolean>;
}

/**
 * Verifies a schedule's persisted `OwnerAuthority` against live bot state,
 * live grantor workspace membership and assigned organization seat, and
 * `intersectOwnerAuthority`. Shared by both direct scheduled-run self-stop
 * (`requireScheduledRunMayEnd`) and automatic settlement-time stopping
 * (`recordCompletedScheduleRun`).
 */
export async function verifyScheduleStopAuthority(
  tx: Prisma.TransactionClient,
  input: LiveScheduleStopAuthorityInput,
): Promise<
  | { effective: false }
  | { effective: true; authority: OwnerAuthority; botAlive: boolean }
> {
  const authority = parseOwnerAuthority(input.schedule.authority);
  if (!authority) {
    return { effective: false };
  }
  const bot = input.schedule.sokoBot;
  const botAlive = Boolean(
    bot &&
      bot.archivedAt === null &&
      bot.status !== "PAUSED" &&
      bot.adminPausedAt === null,
  );
  const sharedBot = bot ? bot.userId === null : false;
  const versionId = input.versionId ?? bot?.versionId ?? null;
  const isCmo = getSokoBotVersion(versionId).profile === "cmo";

  let hasWorkspaceAccess = false;
  if (authority.ownerUserId) {
    const workspace = await tx.workspace.findFirst({
      where: sokoBotWorkspaceAccessWhere(
        authority.ownerUserId,
        input.schedule.workspaceId,
      ),
      select: { id: true, organizationId: true },
    });
    if (workspace) {
      const checkSeat =
        input.checkOrganizationSeat ?? hasAssignedOrganizationSeat;
      hasWorkspaceAccess = await checkSeat(
        authority.ownerUserId,
        workspace.organizationId,
        tx,
      );
    }
  }

  const liveTargetScope =
    authority.targetScope.kind === "schedule"
      ? { kind: "schedule" as const, scheduleId: input.schedule.id }
      : bot?.projectId
        ? { kind: "project" as const, projectId: bot.projectId }
        : { kind: "workspace" as const };

  const effective = intersectOwnerAuthority(authority, {
    sokoBotId: input.sokoBotId ?? input.schedule.sokoBotId,
    workspaceId: input.workspaceId ?? input.schedule.workspaceId,
    versionId,
    actingUserId: sharedBot
      ? authority.ownerUserId
      : (input.actingUserId ?? authority.ownerUserId),
    askedByKind: sharedBot
      ? isCmo
        ? "TEAMMATE"
        : "OWNER"
      : (input.askedByKind ?? "OWNER"),
    sharedBot,
    source: "SCHEDULE",
    scheduleId: input.schedule.id,
    targetScope: liveTargetScope,
    hasWorkspaceAccess,
    botAlive,
    offeredCapabilities: input.offeredCapabilities,
    now: input.now,
  });
  if (!effective.effective) {
    return { effective: false };
  }
  return {
    effective: true,
    authority: effective.authority,
    botAlive,
  };
}

/** The fence on the scope's table: Prisma's call on today's layout, the same rows by raw SQL on the same `tx` on the split layout. */
async function fenceUnstartedScheduleRunsInScope(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  scheduleId: string,
  now: Date,
): Promise<void> {
  // Fence any unstarted occurrence queued while the final run was active so
  // recovery or concurrent binding cannot launch a run past maxRuns.
  const net = sharedTxAsNetworkDb(scope, tx);
  if (net) {
    await net.sokoBotScheduleRun.updateMany({
      where: {
        scheduleId,
        status: { in: ["PENDING", "CLAIMED"] },
        turnId: null,
      },
      data: {
        status: "DEAD_LETTER",
        completedAt: now,
        leaseToken: null,
        leaseExpiresAt: null,
        errorKind: "schedule_stop_rule_met",
      },
    });
    return;
  }
  await tx.$executeRaw`
    UPDATE ${scope.networkTable("soko_bot_schedule_run")}
    SET "status" = 'DEAD_LETTER'::${netType(scope.network, "SokoBotScheduleRunStatus")},
      "completedAt" = ${now},
      "leaseToken" = NULL,
      "leaseExpiresAt" = NULL,
      "errorKind" = 'schedule_stop_rule_met',
      "updatedAt" = ${new Date()}
    WHERE "scheduleId" = ${scheduleId}::uuid
      AND "status" IN ('PENDING'::${netType(scope.network, "SokoBotScheduleRunStatus")}, 'CLAIMED'::${netType(scope.network, "SokoBotScheduleRunStatus")})
      AND "turnId" IS NULL
  `;
}

const SCHEDULE_STOP_AUTHORITY_BOT_SELECT = {
  userId: true,
  archivedAt: true,
  status: true,
  adminPausedAt: true,
  projectId: true,
  versionId: true,
} as const;

async function isCountStopRuleAuthorizedAndMet(
  tx: Prisma.TransactionClient,
  schedule: {
    id: string;
    sokoBotId: string;
    workspaceId: string;
    completedRuns: number;
    authority: unknown;
    sokoBot: {
      userId: string | null;
      archivedAt: Date | null;
      status: string;
      adminPausedAt: Date | null;
      projectId: string | null;
      versionId: string | null;
    } | null;
  },
  now: Date,
  options?: {
    checkOrganizationSeat?: (
      userId: string,
      organizationId: string | null,
      tx: Prisma.TransactionClient,
    ) => Promise<boolean>;
  },
): Promise<boolean> {
  const parsed = parseOwnerAuthority(schedule?.authority);
  if (parsed?.stopRule.mode !== "ends_after_runs") {
    return false;
  }
  const verified = await verifyScheduleStopAuthority(tx, {
    schedule,
    offeredCapabilities: ["update_schedule"],
    now,
    checkOrganizationSeat: options?.checkOrganizationSeat,
  });
  if (!verified.effective) {
    return false;
  }
  const evaluation = evaluateScheduleStopRule(verified.authority, {
    sokoBotId: schedule.sokoBotId,
    workspaceId: schedule.workspaceId,
    ownScheduleId: schedule.id,
    targetScheduleId: schedule.id,
    revoked: !verified.botAlive,
    completedRuns: schedule.completedRuns,
    now,
  });
  return evaluation.allowed;
}

async function disableScheduleIfStopRuleMetTx(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  schedule: {
    id: string;
    sokoBotId: string;
    workspaceId: string;
    enabled: boolean;
    completedRuns: number;
    authority: unknown;
    sokoBot: {
      userId: string | null;
      archivedAt: Date | null;
      status: string;
      adminPausedAt: Date | null;
      projectId: string | null;
      versionId: string | null;
    } | null;
  },
  now: Date,
  options?: {
    checkOrganizationSeat?: (
      userId: string,
      organizationId: string | null,
      tx: Prisma.TransactionClient,
    ) => Promise<boolean>;
  },
): Promise<{ stopped: boolean }> {
  if (!schedule?.enabled) {
    return { stopped: false };
  }
  if (!(await isCountStopRuleAuthorizedAndMet(tx, schedule, now, options))) {
    return { stopped: false };
  }
  const net = sharedTxAsNetworkDb(scope, tx);
  if (net) {
    await net.sokoBotSchedule.update({
      where: { id: schedule.id },
      data: { enabled: false },
    });
  } else {
    await disableScheduleOnSplitTx(scope, tx, schedule.id);
  }
  await fenceUnstartedScheduleRunsInScope(scope, tx, schedule.id, now);
  return { stopped: true };
}

/** The stop rule's switch-off on the split layout, on the same `tx`. */
async function disableScheduleOnSplitTx(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  scheduleId: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE ${scope.networkTable("soko_bot_schedule")}
    SET "enabled" = false, "updatedAt" = ${new Date()}
    WHERE "id" = ${scheduleId}::uuid
  `;
}

/**
 * Defense-in-depth check before claiming a due occurrence: if the schedule's
 * persisted `ends_after_runs` count is already met AND live authority verifies,
 * disables the schedule and fences unstarted runs atomically so no extra
 * occurrence can start.
 */
export async function disableScheduleIfCountLimitMet(
  scope: NetworkScope,
  scheduleId: string,
  now: Date = new Date(),
  options?: {
    checkOrganizationSeat?: (
      userId: string,
      organizationId: string | null,
      tx: Prisma.TransactionClient,
    ) => Promise<boolean>;
  },
): Promise<boolean> {
  const result = await serializableTransaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM ${scope.networkTable("soko_bot_schedule")}
      WHERE "id" = ${scheduleId}::uuid
      FOR UPDATE
    `;
    const net = sharedTxAsNetworkDb(scope, tx);
    if (!net) {
      const schedule = await readStopRuleScheduleOnSplitTx(
        scope,
        tx,
        scheduleId,
      );
      if (!schedule) return { stopped: false };
      return disableScheduleIfStopRuleMetTx(scope, tx, schedule, now, options);
    }
    const schedule = await net.sokoBotSchedule.findUnique({
      where: { id: scheduleId },
      select: {
        id: true,
        sokoBotId: true,
        workspaceId: true,
        enabled: true,
        completedRuns: true,
        authority: true,
        sokoBot: {
          select: {
            userId: true,
            archivedAt: true,
            status: true,
            adminPausedAt: true,
            projectId: true,
            versionId: true,
          },
        },
      },
    });
    if (!schedule) return { stopped: false };
    return disableScheduleIfStopRuleMetTx(scope, tx, schedule, now, options);
  }, "Soko Bot schedule count-limit check collided with another request");
  return result.stopped;
}

/** The schedule the stop rule reads, on the split layout: its row by raw SQL on `tx`, its bot from the shared side. */
async function readStopRuleScheduleOnSplitTx(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  scheduleId: string,
) {
  const [schedule] = await tx.$queryRaw<
    {
      id: string;
      sokoBotId: string;
      workspaceId: string;
      enabled: boolean;
      completedRuns: number;
      authority: Prisma.JsonValue;
    }[]
  >`
    SELECT "id", "sokoBotId", "workspaceId", "enabled", "completedRuns", "authority"
    FROM ${scope.networkTable("soko_bot_schedule")}
    WHERE "id" = ${scheduleId}::uuid
  `;
  if (!schedule) return null;
  return withStopAuthorityBot(tx, schedule);
}

async function withStopAuthorityBot<T extends { sokoBotId: string }>(
  tx: Prisma.TransactionClient,
  schedule: T,
) {
  const sokoBot = await tx.sokoBot.findUnique({
    where: { id: schedule.sokoBotId },
    select: SCHEDULE_STOP_AUTHORITY_BOT_SELECT,
  });
  return { ...schedule, sokoBot };
}

/**
 * Records one distinct successful schedule occurrence on `SokoBotSchedule`
 * (durable across the 7-day `SokoBotScheduleRun` retention purge) and, when
 * the schedule's persisted `ends_after_runs` stop rule is satisfied AND its
 * grantor's live authority (workspace access, assigned seat, bot state) still
 * verifies, disables the schedule and fences any unstarted pending/claimed
 * occurrences atomically.
 */
export async function recordCompletedScheduleRun(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  scheduleId: string,
  now: Date = new Date(),
  options?: {
    checkOrganizationSeat?: (
      userId: string,
      organizationId: string | null,
      tx: Prisma.TransactionClient,
    ) => Promise<boolean>;
  },
): Promise<{ stopped: boolean }> {
  const net = sharedTxAsNetworkDb(scope, tx);
  if (!net) {
    const updated = await recordCompletedScheduleRunOnSplitTx(
      scope,
      tx,
      scheduleId,
    );
    return disableScheduleIfStopRuleMetTx(scope, tx, updated, now, options);
  }
  const updated = await net.sokoBotSchedule.update({
    where: { id: scheduleId },
    data: {
      consecutiveFailures: 0,
      completedRuns: { increment: 1 },
    },
    select: {
      id: true,
      sokoBotId: true,
      workspaceId: true,
      enabled: true,
      completedRuns: true,
      authority: true,
      sokoBot: {
        select: {
          userId: true,
          archivedAt: true,
          status: true,
          adminPausedAt: true,
          projectId: true,
          versionId: true,
        },
      },
    },
  });
  return disableScheduleIfStopRuleMetTx(scope, tx, updated, now, options);
}

/** The count above on the split layout: one raw update on `tx`, the bot from the shared side. */
async function recordCompletedScheduleRunOnSplitTx(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  scheduleId: string,
) {
  const [updated] = await tx.$queryRaw<
    {
      id: string;
      sokoBotId: string;
      workspaceId: string;
      enabled: boolean;
      completedRuns: number;
      authority: Prisma.JsonValue;
    }[]
  >`
    UPDATE ${scope.networkTable("soko_bot_schedule")}
    SET "consecutiveFailures" = 0,
      "completedRuns" = "completedRuns" + 1,
      "updatedAt" = ${new Date()}
    WHERE "id" = ${scheduleId}::uuid
    RETURNING "id", "sokoBotId", "workspaceId", "enabled", "completedRuns", "authority"
  `;
  // Prisma's update throws here as well: the settled run's schedule is gone.
  if (!updated) throw new SokoBotScheduleNotFoundError("Schedule not found");
  return withStopAuthorityBot(tx, updated);
}

/** How long a disabled schedule and a settled run stay visible. */
export const SOKO_BOT_SCHEDULE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const PURGE_BATCH = 200;
const RUN_PURGE_BATCH = 1_000;
const ACTIVE_RUN_STATUSES = ["PENDING", "CLAIMED", "RUNNING"] as const;
const SETTLED_RUN_STATUSES = ["COMPLETED", "FAILED", "DEAD_LETTER"] as const;

export interface SokoBotSchedulePurgeResult {
  spentOneTime: number;
  watchedWorkFinished: number;
  failedRecurring: number;
  settledRuns: number;
  runChanges: number;
}

/**
 * Removes schedules nobody will run again, so a bot that sets many one-time
 * follow-ups does not leave a disabled row behind for each:
 *
 * - one-time schedules whose run settled, after the retention window, so
 *   the Calendar shows the run for a week and an admin can retry a failure;
 * - schedules watching a Task or Job that finished;
 * - recurring schedules the failure budget switched off, after retention.
 *
 * A schedule someone paused stays: that is a choice, not a leftover. Built-in
 * rhythms and schedules with a run in flight are never touched. Each call
 * removes at most one batch per rule; the next cron tick takes the rest.
 */
const SCHEDULE_ID_UUID = z.string().uuid();

/**
 * Returns schedule IDs whose persisted child work (`SokoBotDelegation` or
 * `SokoBotWatch` carrying `authority.scheduleId`) is still pending, in flight,
 * or eligible for follow-up/watch retry. Routine retention cleanup keeps those
 * schedule rows alive as the source of live authority until their children
 * settle, while explicit owner deletion/cancellation still removes or revokes
 * them immediately.
 */
async function schedulesWithOutstandingChildWork(
  scope: NetworkScope,
  retentionCutoff: Date,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ scheduleId: string }[]>`
    SELECT DISTINCT d."authority"->>'scheduleId' AS "scheduleId"
    FROM ${sharedTable("soko_bot_delegation")} d
    LEFT JOIN ${scope.networkTable("soko_bot_delegation_job")} l ON l."delegationId" = d.id AND l.network = d.network
    LEFT JOIN ${sharedTable("task")} t ON t."id" = d."taskId"
    LEFT JOIN ${sharedTable("soko_bot_turn")} ft ON ft."id" = d."followUpTurnId"
    WHERE d."followUp" IS NOT NULL
      AND d."authority"->>'scheduleId' IS NOT NULL
      AND (
        (
          d."followUpTurnId" IS NULL
          AND (
            (d."taskId" IS NOT NULL AND t."id" IS NOT NULL AND t."archivedAt" IS NULL)
            OR l."jobId" IS NOT NULL
          )
        )
        OR (
          d."followUpTurnId" IS NOT NULL
          AND (
            ft."status"::text IN ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED')
            OR (
              ft."status"::text = 'FAILED'
              AND NOT EXISTS (
                SELECT 1
                FROM ${sharedTable("soko_bot_event_inbox")} ei
                WHERE ei."turnId" = ft."id"
                  AND ei."entityId" = COALESCE(d."taskId", l."jobId")
                  AND ei."eventId" LIKE '%:follow-up-retry'
              )
              AND ft."updatedAt" >= ${retentionCutoff}
            )
          )
        )
      )
    UNION
    SELECT DISTINCT w."authority"->>'scheduleId' AS "scheduleId"
    FROM ${sharedTable("soko_bot_watch")} w
    LEFT JOIN ${sharedTable("soko_bot_turn")} wt ON wt."id" = w."firedTurnId"
    WHERE w."authority"->>'scheduleId' IS NOT NULL
      AND (
        w."status" = 'WAITING'
        OR (
          w."status" = 'FIRED'
          AND (
            (w."firedTurnId" IS NULL AND COALESCE(w."firedAt", w."updatedAt") >= ${retentionCutoff})
            OR wt."status"::text IN ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED')
            OR (wt."status"::text = 'FAILED' AND COALESCE(w."firedAt", w."updatedAt") >= ${retentionCutoff})
          )
        )
      )
  `;
  const ids: string[] = [];
  for (const row of rows) {
    if (SCHEDULE_ID_UUID.safeParse(row.scheduleId).success) {
      ids.push(row.scheduleId);
    }
  }
  return ids;
}

/**
 * Atomically deletes spent one-time schedules only when they still have no
 * active run and no outstanding child delegation or watch at delete time.
 */
async function deleteSpentOneTimeSchedules(
  scope: NetworkScope,
  candidateIds: string[],
  retentionCutoff: Date,
): Promise<number> {
  if (candidateIds.length === 0) return 0;
  return prisma.$executeRaw`
    DELETE FROM ${scope.networkTable("soko_bot_schedule")} s
    WHERE s."id" = ANY(${candidateIds}::uuid[])
      AND s."systemKey" IS NULL
      AND s."runOnce" = true
      AND s."enabled" = false
      AND s."lastRunAt" IS NOT NULL
      AND s."updatedAt" < ${retentionCutoff}
      AND NOT EXISTS (
        SELECT 1
        FROM ${scope.networkTable("soko_bot_schedule_run")} r
        WHERE r."scheduleId" = s."id"
          AND r."status"::text IN ('PENDING', 'CLAIMED', 'RUNNING')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM ${sharedTable("soko_bot_delegation")} d
        LEFT JOIN ${scope.networkTable("soko_bot_delegation_job")} l ON l."delegationId" = d.id AND l.network = d.network
        LEFT JOIN ${sharedTable("task")} t ON t."id" = d."taskId"
        LEFT JOIN ${sharedTable("soko_bot_turn")} ft ON ft."id" = d."followUpTurnId"
        WHERE d."followUp" IS NOT NULL
          AND d."authority"->>'scheduleId' = s."id"::text
          AND (
            (
              d."followUpTurnId" IS NULL
              AND (
                (d."taskId" IS NOT NULL AND t."id" IS NOT NULL AND t."archivedAt" IS NULL)
                OR l."jobId" IS NOT NULL
              )
            )
            OR (
              d."followUpTurnId" IS NOT NULL
              AND (
                ft."status"::text IN ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED')
                OR (
                  ft."status"::text = 'FAILED'
                  AND NOT EXISTS (
                    SELECT 1
                    FROM ${sharedTable("soko_bot_event_inbox")} ei
                    WHERE ei."turnId" = ft."id"
                      AND ei."entityId" = COALESCE(d."taskId", l."jobId")
                      AND ei."eventId" LIKE '%:follow-up-retry'
                  )
                  AND ft."updatedAt" >= ${retentionCutoff}
                )
              )
            )
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM ${sharedTable("soko_bot_watch")} w
        LEFT JOIN ${sharedTable("soko_bot_turn")} wt ON wt."id" = w."firedTurnId"
        WHERE w."authority"->>'scheduleId' = s."id"::text
          AND (
            w."status" = 'WAITING'
            OR (
              w."status" = 'FIRED'
              AND (
                (w."firedTurnId" IS NULL AND COALESCE(w."firedAt", w."updatedAt") >= ${retentionCutoff})
                OR wt."status"::text IN ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED')
                OR (wt."status"::text = 'FAILED' AND COALESCE(w."firedAt", w."updatedAt") >= ${retentionCutoff})
              )
            )
          )
      )
  `;
}

/**
 * Atomically deletes finished watched-work schedules only when they still have
 * no active run and no outstanding child delegation or watch at delete time.
 */
async function deleteWatchedWorkSchedules(
  scope: NetworkScope,
  candidateIds: string[],
  retentionCutoff: Date,
): Promise<number> {
  if (candidateIds.length === 0) return 0;
  return prisma.$executeRaw`
    DELETE FROM ${scope.networkTable("soko_bot_schedule")} s
    WHERE s."id" = ANY(${candidateIds}::uuid[])
      AND s."systemKey" IS NULL
      AND (
        (
          s."taskId" IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM ${sharedTable("task")} wt_task
            WHERE wt_task."id" = s."taskId"
              AND (
                wt_task."status"::text IN ('COMPLETED', 'CANCELED')
                OR wt_task."archivedAt" IS NOT NULL
              )
          )
        )
        OR s."jobId" IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1
        FROM ${scope.networkTable("soko_bot_schedule_run")} r
        WHERE r."scheduleId" = s."id"
          AND r."status"::text IN ('PENDING', 'CLAIMED', 'RUNNING')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM ${sharedTable("soko_bot_delegation")} d
        LEFT JOIN ${scope.networkTable("soko_bot_delegation_job")} l ON l."delegationId" = d.id AND l.network = d.network
        LEFT JOIN ${sharedTable("task")} t ON t."id" = d."taskId"
        LEFT JOIN ${sharedTable("soko_bot_turn")} ft ON ft."id" = d."followUpTurnId"
        WHERE d."followUp" IS NOT NULL
          AND d."authority"->>'scheduleId' = s."id"::text
          AND (
            (
              d."followUpTurnId" IS NULL
              AND (
                (d."taskId" IS NOT NULL AND t."id" IS NOT NULL AND t."archivedAt" IS NULL)
                OR l."jobId" IS NOT NULL
              )
            )
            OR (
              d."followUpTurnId" IS NOT NULL
              AND (
                ft."status"::text IN ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED')
                OR (
                  ft."status"::text = 'FAILED'
                  AND NOT EXISTS (
                    SELECT 1
                    FROM ${sharedTable("soko_bot_event_inbox")} ei
                    WHERE ei."turnId" = ft."id"
                      AND ei."entityId" = COALESCE(d."taskId", l."jobId")
                      AND ei."eventId" LIKE '%:follow-up-retry'
                  )
                  AND ft."updatedAt" >= ${retentionCutoff}
                )
              )
            )
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM ${sharedTable("soko_bot_watch")} w
        LEFT JOIN ${sharedTable("soko_bot_turn")} wt ON wt."id" = w."firedTurnId"
        WHERE w."authority"->>'scheduleId' = s."id"::text
          AND (
            w."status" = 'WAITING'
            OR (
              w."status" = 'FIRED'
              AND (
                (w."firedTurnId" IS NULL AND COALESCE(w."firedAt", w."updatedAt") >= ${retentionCutoff})
                OR wt."status"::text IN ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED')
                OR (wt."status"::text = 'FAILED' AND COALESCE(w."firedAt", w."updatedAt") >= ${retentionCutoff})
              )
            )
          )
      )
  `;
}

/**
 * Atomically retires live (`enabled: true`) watched-work schedules into spent
 * one-time form (`enabled: false, runOnce: true, lastRunAt`) only when their
 * watched work is finished, no run is active, and an outstanding child
 * delegation or watch still relies on the schedule as its authority anchor.
 * Owner-paused schedules (`enabled: false, runOnce: false`) stay untouched.
 */
async function retireWatchedWorkSchedules(
  scope: NetworkScope,
  candidateIds: string[],
  now: Date,
  retentionCutoff: Date,
): Promise<number> {
  if (candidateIds.length === 0) return 0;
  return prisma.$executeRaw`
    UPDATE ${scope.networkTable("soko_bot_schedule")} s
    SET
      "enabled" = false,
      "runOnce" = true,
      "lastRunAt" = COALESCE(s."lastRunAt", ${now})
    WHERE s."id" = ANY(${candidateIds}::uuid[])
      AND s."systemKey" IS NULL
      AND s."enabled" = true
      AND (
        (
          s."taskId" IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM ${sharedTable("task")} wt_task
            WHERE wt_task."id" = s."taskId"
              AND (
                wt_task."status"::text IN ('COMPLETED', 'CANCELED')
                OR wt_task."archivedAt" IS NOT NULL
              )
          )
        )
        OR s."jobId" IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1
        FROM ${scope.networkTable("soko_bot_schedule_run")} r
        WHERE r."scheduleId" = s."id"
          AND r."status"::text IN ('PENDING', 'CLAIMED', 'RUNNING')
      )
      AND (
        EXISTS (
          SELECT 1
          FROM ${sharedTable("soko_bot_delegation")} d
          LEFT JOIN ${scope.networkTable("soko_bot_delegation_job")} l ON l."delegationId" = d.id AND l.network = d.network
          LEFT JOIN ${sharedTable("task")} t ON t."id" = d."taskId"
          LEFT JOIN ${sharedTable("soko_bot_turn")} ft ON ft."id" = d."followUpTurnId"
          WHERE d."followUp" IS NOT NULL
            AND d."authority"->>'scheduleId' = s."id"::text
            AND (
              (
                d."followUpTurnId" IS NULL
                AND (
                  (d."taskId" IS NOT NULL AND t."id" IS NOT NULL AND t."archivedAt" IS NULL)
                  OR l."jobId" IS NOT NULL
                )
              )
              OR (
                d."followUpTurnId" IS NOT NULL
                AND (
                  ft."status"::text IN ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED')
                  OR (
                    ft."status"::text = 'FAILED'
                    AND NOT EXISTS (
                      SELECT 1
                      FROM ${sharedTable("soko_bot_event_inbox")} ei
                      WHERE ei."turnId" = ft."id"
                        AND ei."entityId" = COALESCE(d."taskId", l."jobId")
                        AND ei."eventId" LIKE '%:follow-up-retry'
                    )
                    AND ft."updatedAt" >= ${retentionCutoff}
                  )
                )
              )
            )
        )
        OR EXISTS (
          SELECT 1
          FROM ${sharedTable("soko_bot_watch")} w
          LEFT JOIN ${sharedTable("soko_bot_turn")} wt ON wt."id" = w."firedTurnId"
          WHERE w."authority"->>'scheduleId' = s."id"::text
            AND (
              w."status" = 'WAITING'
              OR (
                w."status" = 'FIRED'
                AND (
                  (w."firedTurnId" IS NULL AND COALESCE(w."firedAt", w."updatedAt") >= ${retentionCutoff})
                  OR wt."status"::text IN ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED')
                  OR (wt."status"::text = 'FAILED' AND COALESCE(w."firedAt", w."updatedAt") >= ${retentionCutoff})
                )
              )
            )
        )
      )
  `;
}

export async function purgeSokoBotSchedules(
  scope: NetworkScope,
  now = new Date(),
): Promise<SokoBotSchedulePurgeResult> {
  const retentionCutoff = new Date(
    now.getTime() - SOKO_BOT_SCHEDULE_RETENTION_MS,
  );
  const protectedScheduleIds = await schedulesWithOutstandingChildWork(
    scope,
    retentionCutoff,
  );
  const idle = {
    systemKey: null,
    runs: { none: { status: { in: [...ACTIVE_RUN_STATUSES] } } },
  } satisfies Prisma.SokoBotScheduleWhereInput;
  // Today's layout: the shared client, as before; split: the Network's.
  const net = sharedTxAsNetworkDb(scope, scope.sharedDb);
  const db = net ?? scope.networkDb;
  const purge = async (
    where: Prisma.SokoBotScheduleWhereInput,
    options?: {
      atomicDelete?: (ids: string[]) => Promise<number>;
      retireProtected?: boolean;
      /** The ids on the split layout, where `where` reaches the shared side. */
      splitPick?: (protectedOnly: boolean) => Promise<{ id: string }[]>;
    },
  ) => {
    const pick = (
      pickWhere: Prisma.SokoBotScheduleWhereInput,
      protectedOnly: boolean,
    ) =>
      !net && options?.splitPick
        ? options.splitPick(protectedOnly)
        : db.sokoBotSchedule.findMany({
            where: pickWhere,
            select: { id: true },
            orderBy: { id: "asc" },
            take: PURGE_BATCH,
          });
    const protectedDue =
      options?.retireProtected && protectedScheduleIds.length > 0
        ? await pick(
            {
              ...idle,
              ...where,
              id: { in: protectedScheduleIds },
              enabled: true,
            },
            true,
          )
        : [];
    const dueWhere: Prisma.SokoBotScheduleWhereInput = {
      ...idle,
      ...where,
      ...(options?.atomicDelete && protectedScheduleIds.length > 0
        ? { id: { notIn: protectedScheduleIds } }
        : {}),
    };
    const due = await pick(dueWhere, false);
    const dueIds = due.map((row) => row.id);
    const deleted = dueIds.length
      ? options?.atomicDelete
        ? await options.atomicDelete(dueIds)
        : (
            await db.sokoBotSchedule.deleteMany({
              where: { ...dueWhere, id: { in: dueIds } },
            })
          ).count
      : 0;
    if (options?.retireProtected) {
      // Retire both preliminarily-protected schedules and any candidate spared
      // by the atomic DELETE because an active run committed a child and
      // settled after the preliminary scan.
      const retireIds = [
        ...new Set([
          ...protectedDue.map((row) => row.id),
          ...(deleted < dueIds.length ? dueIds : []),
        ]),
      ];
      if (retireIds.length > 0) {
        await retireWatchedWorkSchedules(
          scope,
          retireIds,
          now,
          retentionCutoff,
        );
      }
    }
    return deleted;
  };
  const spentOneTime = await purge(
    {
      runOnce: true,
      enabled: false,
      lastRunAt: { not: null },
      // Its run row is the Calendar's history of it, kept as long as any run.
      updatedAt: { lt: retentionCutoff },
    },
    {
      atomicDelete: (ids) =>
        deleteSpentOneTimeSchedules(scope, ids, retentionCutoff),
    },
  );
  const watchedWorkFinished = await purge(
    {
      OR: [
        {
          task: {
            OR: [
              { status: { in: ["COMPLETED", "CANCELED"] } },
              { archivedAt: { not: null } },
            ],
          },
        },
        {
          job: {
            events: { some: { status: { in: ["COMPLETED", "FAILED"] } } },
          },
        },
      ],
    },
    {
      atomicDelete: (ids) =>
        deleteWatchedWorkSchedules(scope, ids, retentionCutoff),
      retireProtected: true,
      splitPick: (protectedOnly) =>
        finishedWatchedWorkOnSplit(scope, protectedScheduleIds, protectedOnly),
    },
  );
  const failedRecurring = await purge({
    runOnce: false,
    enabled: false,
    consecutiveFailures: { gte: MAX_CONSECUTIVE_SCHEDULE_FAILURES },
    updatedAt: { lt: retentionCutoff },
  });
  const oldRuns = await db.sokoBotScheduleRun.findMany({
    where: {
      status: { in: [...SETTLED_RUN_STATUSES] },
      scheduledFor: { lt: retentionCutoff },
    },
    select: { id: true },
    orderBy: { scheduledFor: "asc" },
    take: RUN_PURGE_BATCH,
  });
  const settledRuns = oldRuns.length
    ? (
        await db.sokoBotScheduleRun.deleteMany({
          where: {
            id: { in: oldRuns.map((run) => run.id) },
            status: { in: [...SETTLED_RUN_STATUSES] },
          },
        })
      ).count
    : 0;
  // A change both of whose times passed no longer steers anything.
  const runChanges = (
    await db.sokoBotScheduleRunChange.deleteMany({
      where: {
        originalAt: { lt: retentionCutoff },
        OR: [{ scheduledAt: null }, { scheduledAt: { lt: retentionCutoff } }],
      },
    })
  ).count;
  return {
    spentOneTime,
    watchedWorkFinished,
    failedRecurring,
    settledRuns,
    runChanges,
  };
}

/**
 * The purge's finished-watched-work pick on the split layout, where the
 * schedule's Task is on the shared side: idle custom schedules whose Task is
 * done or archived or whose Job has a settled event, by id. `protectedOnly`
 * picks the enabled ones among `protectedIds`; otherwise those outside it.
 */
function finishedWatchedWorkOnSplit(
  scope: NetworkScope,
  protectedIds: string[],
  protectedOnly: boolean,
) {
  return scope.networkDb.$queryRaw<{ id: string }[]>`
    SELECT s."id"
    FROM ${scope.networkTable("soko_bot_schedule")} s
    WHERE s."systemKey" IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM ${scope.networkTable("soko_bot_schedule_run")} r
        WHERE r."scheduleId" = s."id"
          AND r."status"::text IN ('PENDING', 'CLAIMED', 'RUNNING')
      )
      AND (
        EXISTS (
          SELECT 1
          FROM ${sharedTable("task")} t
          WHERE t."id" = s."taskId"
            AND (t."status"::text IN ('COMPLETED', 'CANCELED') OR t."archivedAt" IS NOT NULL)
        )
        OR EXISTS (
          SELECT 1
          FROM ${scope.networkTable("Job")} j
          JOIN ${scope.networkTable("jobEvent")} e ON e."jobId" = j."id"
          WHERE j."id" = s."jobId"
            AND e."status"::text IN ('COMPLETED', 'FAILED')
        )
      )
      AND CASE WHEN ${protectedOnly}::boolean
        THEN s."id" = ANY(${protectedIds}::uuid[]) AND s."enabled" = true
        ELSE NOT (s."id" = ANY(${protectedIds}::uuid[]))
      END
    ORDER BY s."id" ASC
    LIMIT ${PURGE_BATCH}
  `;
}

/** The purge's split-layout pick, exported for its twin test only. */
export const purgeSplitStatements = { finishedWatchedWorkOnSplit };
