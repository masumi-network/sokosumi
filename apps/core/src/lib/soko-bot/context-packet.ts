import { createHash } from "node:crypto";
import type {
  AgentJobStatus,
  Job,
  JobPurchase,
  Prisma,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import type {
  SokoBotCapability,
  SokoBotContextPacket,
  TurnClassification,
} from "@sokosumi/soko-bot";
import {
  redactSokoBotSensitiveText,
  sanitizeSokoBotMemoryMarkdown,
} from "@sokosumi/soko-bot";
import {
  convertCentsToCredits,
  hideSeoAuditRequest,
  SokosumiJobStatus,
} from "@sokosumi/utils";
import { DAY_MS } from "@/config/constants";
import { isPersonalSokoBot } from "@/helpers/soko-bot-kind";
import { taskOwnerLabel } from "@/helpers/soko-bot-owner";
import { SETTLED_TASK_STATUSES } from "@/helpers/task-settled-statuses";
import {
  readSokoBotPacketAudience,
  sokoBotTurnReader,
} from "@/helpers/task-visibility";
import { searchForBot } from "@/lib/agent-catalog/bot";
import { buildCreditsPayload } from "@/lib/credits/funding";
import {
  createNetworkScope,
  type NetworkDb,
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { globalCoworkersFor } from "@/lib/evals/eval-guard";
import { recordCoreWarning } from "@/lib/evlog";
import { buildSokoBotReaderJobVisibilitySql } from "@/lib/soko-bot/job-visibility";
import {
  compactBrandBrain,
  getBrandBrain,
  parseBrandBrain,
} from "@/services/brand-brain.service";
import {
  loadPacketMapFacts,
  scheduleKeyOf,
  WAITING_TASK_STATUSES,
} from "./context-map";
import {
  organizePacket,
  packetMap,
  sokoBotPacketKind,
  sokoBotPacketPlan,
} from "./context-organizer";
import {
  type ContextPacketReaderInput,
  contextPacketScope,
} from "./context-packet-scope";
import { turnHistoryNetworkWhere } from "./detached-network";
import { SOKO_BOT_JOB_STATUS_SELECT, sokoBotJobStatus } from "./job-status";
import { shedLargestPart } from "./shed-largest-part";
import { buildSourceCoverage } from "./source-coverage";
import { isSystemTurnClassification } from "./system-routes";

const LIMITS = {
  projects: 12,
  /** The rest by name only, so a Project the owner names can be found. */
  projectNames: 100,
  tasks: 24,
  /** Slots kept for work that finished this week, so a wrap can say what moved. */
  finishedTasks: 6,
  blockersPerTask: 5,
  coworkers: 24,
  coworkerCapabilities: 12,
  agents: 24,
  jobs: 24,
  pendingDecisions: 12,
  recentTurns: 12,
} as const;

const TEXT_LIMITS = {
  identifier: 128,
  actorName: 120,
  locale: 35,
  timezone: 100,
  organizationName: 120,
  role: 40,
  billingLabel: 80,
  requestedOutcome: 1_000,
  name: 160,
  caption: 240,
  summary: 500,
  eventSummary: 300,
  capability: 120,
  inputSchema: 1_000,
  decisionReason: 300,
  turnMessage: 500,
  selfStartedTurnMessage: 80,
  turnAnswer: 600,
  /** The newest reply in full: its closing question is what "yes" answers. */
  latestTurnAnswer: 4_000,
  memoryBytes: 8_192,
} as const;

export const SOKO_BOT_CONTEXT_PACKET_MAX_BYTES = 48 * 1_024;

/**
 * What the packet gives up first when it is over budget: the marketplace and
 * old jobs, then the oldest conversation, and the owner's Tasks last. Dropping
 * the largest item instead cost every Task first, since Tasks are the biggest.
 */
const PACKET_TRIM_ORDER = [
  "agents",
  "jobs",
  "recentTurns",
  "coworkers",
  "projects",
  "pendingDecisions",
  "tasks",
] as const satisfies readonly (keyof typeof LIMITS)[];

type PacketCollectionKey = (typeof PACKET_TRIM_ORDER)[number];

/** Routes that can hire; everywhere else `find_agents` reads the marketplace. */
const MARKETPLACE_ROUTES = new Set<TurnClassification["route"]>([
  "HIRE_AGENT",
  "MIXED",
]);

const FINISHED_TASK_WINDOW_MS = 7 * DAY_MS;

type ContextPacketWithoutHash = Omit<SokoBotContextPacket, "hash">;

interface ProjectStatusTask {
  projectId: string | null;
  status: string;
}

interface ResolvedPacketJob {
  id: string;
  name: string | null;
  agentId: string;
  jobType: Job["jobType"];
  projectId: string | null;
  updatedAt: Date;
  transaction: { amount: bigint } | null;
  status: string | null;
  pendingInputSchema: string | null;
  needsInput: boolean;
}

type ProjectStatusJob = Pick<ResolvedPacketJob, "projectId" | "status">;

export interface BuildContextPacketInput extends ContextPacketReaderInput {
  networkScope: NetworkScope;
  source: "CHAT" | "SCHEDULE" | "ADMIN_RETRY" | "EVENT" | "INGEST";
  /** Tells a CMO rhythm or production run (approved strategy) from other turns. */
  clientTurnId?: string;
  classification: TurnClassification;
  referencedTaskIds?: readonly string[];
  /** A person typed this turn: it holds every tool, and the route is a guess. */
  personAsked?: boolean;
  /** Capabilities granted on this turn, used to clarify scheduled-run tools. */
  grantedCapabilities?: readonly SokoBotCapability[];
  /** Meeting-prep scheduled turns keep their compact prompt without scheduled-run hints. */
  meetingPrep?: boolean;
  /** True when the bot runs on Cuso's CMO profile (no single owner direct chat). */
  cmo?: boolean;
  /** State Core holds for this turn, such as an open account question. */
  extraHints?: readonly string[];
  /** The lasting preference saved from this message before the turn. */
  capturedPreference?: string | null;
  /** The message was emailed: the answer goes back as an email (ADR 0093). */
  viaEmail?: boolean;
  /** The message as the classifier read it: Cuso's organizer picks from it. */
  turnMessage?: string;
  /** The bot's own last reply here, for a message that only answers it. */
  previousReply?: string | null;
  /**
   * The version reads context on demand (v38): a small packet with a map,
   * sized by the turn's kind (`context-organizer.ts`).
   */
  onDemand?: boolean;
  /** The map may point at the owner's X direct messages (`x-inbox.ts`). */
  xDms?: boolean;
  /** The turn's final tools: the map points only at these. */
  offered?: readonly string[];
}

const ENDED_ON_CHAIN_JOB_STATUSES = [
  "REFUND_WITHDRAWN",
  "DISPUTED_WITHDRAWN",
  "FUNDS_OR_DATUM_INVALID",
] as const;

const OPEN_JOB_POOL_FACTOR = 8;
const OPEN_JOB_POOL_MAX = 60;

/** Nothing more happens on these Jobs (computeJobStatus's end states). */
const FINISHED_JOB_STATUSES: readonly string[] = [
  SokosumiJobStatus.COMPLETED,
  SokosumiJobStatus.FAILED,
  SokosumiJobStatus.PAYMENT_FAILED,
  SokosumiJobStatus.REFUND_RESOLVED,
  SokosumiJobStatus.DISPUTE_RESOLVED,
];

const SCHEDULE_PACKET_HEADING_RE = /\r?\n## /;

/**
 * Keeps `trigger.requestedOutcome` from copying or truncating Core's embedded
 * rhythm packet (such as `## Last 31 days in numbers`) inside the untrusted
 * JSON context packet; the full rhythm prompt and packet follow in the turn
 * prompt below.
 */
function triggerRequestedOutcome(
  input: Pick<BuildContextPacketInput, "source" | "classification">,
  scheduleKey: string | null,
): string {
  const raw = input.classification.requestedOutcome;
  if (input.source !== "SCHEDULE" && input.source !== "ADMIN_RETRY") {
    return raw;
  }
  if (
    scheduleKey === null &&
    !isSystemTurnClassification(input.classification)
  ) {
    return raw;
  }
  const summary = input.classification.rationaleSummary.trim();
  if (summary.length > 0) {
    return `${summary} See the full rhythm prompt and pre-computed packet below.`;
  }
  const headingMatch = SCHEDULE_PACKET_HEADING_RE.exec(raw);
  if (headingMatch && headingMatch.index > 0) {
    const lead = raw.slice(0, headingMatch.index).trim();
    return lead.length > 0
      ? `${lead} See the full rhythm prompt and pre-computed packet below.`
      : "See the full rhythm prompt and pre-computed packet below.";
  }
  return raw;
}

/** 0 waits on the owner, 1 is still live, null is finished. */
function openJobRank(status: string): 0 | 1 | null {
  if (status === SokosumiJobStatus.INPUT_REQUIRED) return 0;
  return FINISHED_JOB_STATUSES.includes(status) ? null : 1;
}

const PACKET_JOB_SELECT = {
  ...SOKO_BOT_JOB_STATUS_SELECT,
  id: true,
  name: true,
  agentId: true,
  updatedAt: true,
  transaction: { select: { amount: true } },
} satisfies Prisma.JobSelect;

type SplitPacketJobPurchase = Omit<JobPurchase, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
};

type SplitPacketJobRow = Pick<
  Job,
  | "id"
  | "name"
  | "agentId"
  | "jobType"
  | "projectId"
  | "updatedAt"
  | "createdAt"
  | "payByTime"
  | "submitResultTime"
  | "externalDisputeUnlockTime"
  | "refundedTransactionId"
> & {
  amount: bigint | null;
  purchase: SplitPacketJobPurchase | null;
  eventStatus: AgentJobStatus | null;
  eventInputId: string | null;
  eventInputSchema: string | null;
  eventCreatedAt: Date | null;
};

function mapSplitPacketJob(row: SplitPacketJobRow) {
  const {
    amount,
    purchase,
    eventStatus,
    eventInputId,
    eventInputSchema,
    eventCreatedAt,
    ...job
  } = row;
  return {
    ...job,
    purchase: purchase
      ? {
          ...purchase,
          createdAt: new Date(`${purchase.createdAt}Z`),
          updatedAt: new Date(`${purchase.updatedAt}Z`),
        }
      : null,
    transaction: amount === null ? null : { amount },
    events:
      eventStatus === null || eventCreatedAt === null
        ? []
        : [
            {
              status: eventStatus,
              input: eventInputId === null ? null : { id: eventInputId },
              inputSchema: eventInputSchema,
              createdAt: eventCreatedAt,
            },
          ],
  };
}

/**
 * Jobs still running or waiting on someone come first, so a run of finished
 * ones never hides a job that waits for the owner; recent finished ones fill
 * what is left.
 */
async function openJobsFirst(
  networkDb: NetworkDb,
  where: Prisma.JobWhereInput,
  take: number,
) {
  if (take <= 0) return [];
  const order = [{ updatedAt: "desc" as const }, { id: "desc" as const }];
  // The database cannot tell a lapsed payment from a live one, so the newest
  // unfinished Jobs are ranked by Core's status: waiting on the owner first,
  // then the rest still live; settled ones only fill what is left.
  const pool = await networkDb.job.findMany({
    where: {
      ...where,
      events: { none: { status: { in: ["COMPLETED", "FAILED"] } } },
      // Refunded or ended on chain: over, whatever its last event said.
      refundedTransactionId: null,
      NOT: {
        purchase: {
          is: { onChainStatus: { in: [...ENDED_ON_CHAIN_JOB_STATUSES] } },
        },
      },
    },
    orderBy: order,
    take: Math.min(take * OPEN_JOB_POOL_FACTOR, OPEN_JOB_POOL_MAX),
    select: PACKET_JOB_SELECT,
  });
  const open = pool
    .map((job) => ({ job, rank: openJobRank(sokoBotJobStatus(job).status) }))
    .filter((entry) => entry.rank !== null)
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
    .slice(0, take)
    .map((entry) => entry.job);
  if (open.length >= take) return open;
  const rest = await networkDb.job.findMany({
    where: { ...where, id: { notIn: open.map((job) => job.id) } },
    orderBy: order,
    take: take - open.length,
    select: PACKET_JOB_SELECT,
  });
  return [...open, ...rest];
}

/** Split-layout equivalent of {@link openJobsFirst} over network-scoped tables. */
async function openSplitJobsFirst(
  networkScope: NetworkScope,
  matchingJobs: PrismaRaw.Sql,
  take: number,
) {
  if (take <= 0) return [];
  const selectSplitJobs = (extraWhere: PrismaRaw.Sql, limit: number) =>
    networkScope.networkDb.$queryRaw<SplitPacketJobRow[]>`
      SELECT matched.id, matched.name, matched."agentId", matched."jobType",
             matched."projectId", matched."updatedAt", matched."createdAt",
             matched."payByTime", matched."submitResultTime",
             matched."externalDisputeUnlockTime", matched."refundedTransactionId",
             tx.amount,
             to_jsonb(p) AS purchase,
             event.status AS "eventStatus",
             event."inputId" AS "eventInputId",
             event."inputSchema" AS "eventInputSchema",
             event."createdAt" AS "eventCreatedAt"
      FROM (
        SELECT j.id, j.name, j."agentId", j."jobType", j."projectId",
               j."updatedAt", j."createdAt", j."payByTime",
               j."submitResultTime", j."externalDisputeUnlockTime",
               j."refundedTransactionId", j."transactionId"
        ${matchingJobs}
        ${extraWhere}
        ORDER BY j."updatedAt" DESC, j.id DESC
        LIMIT ${limit}
      ) matched
      LEFT JOIN ${networkScope.networkTable("Transaction")} tx ON tx.id = matched."transactionId"
      LEFT JOIN ${networkScope.networkTable("jobPurchase")} p ON p."jobId" = matched.id
      LEFT JOIN LATERAL (
        SELECT e.status, e."inputSchema", e."createdAt", i.id AS "inputId"
        FROM ${networkScope.networkTable("jobEvent")} e
        LEFT JOIN ${networkScope.networkTable("jobInput")} i ON i."eventId" = e.id
        WHERE e."jobId" = matched.id
        ORDER BY e."createdAt" DESC, e.id DESC
        LIMIT 1
      ) event ON true
      ORDER BY matched."updatedAt" DESC, matched.id DESC
    `.then((rows) => rows.map(mapSplitPacketJob));

  const pool = await selectSplitJobs(
    PrismaRaw.sql`
      AND j."refundedTransactionId" IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM ${networkScope.networkTable("jobEvent")} e
        WHERE e."jobId" = j.id AND e.status::text IN ('COMPLETED', 'FAILED')
      )
      AND NOT EXISTS (
        SELECT 1 FROM ${networkScope.networkTable("jobPurchase")} p
        WHERE p."jobId" = j.id
          AND p."onChainStatus"::text IN (${PrismaRaw.join(
            ENDED_ON_CHAIN_JOB_STATUSES.map(
              (status) => PrismaRaw.sql`${status}`,
            ),
          )})
      )
    `,
    Math.min(take * OPEN_JOB_POOL_FACTOR, OPEN_JOB_POOL_MAX),
  );
  const open = pool
    .map((job) => ({ job, rank: openJobRank(sokoBotJobStatus(job).status) }))
    .filter((entry) => entry.rank !== null)
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
    .slice(0, take)
    .map((entry) => entry.job);
  if (open.length >= take) return open;
  const restWhere =
    open.length > 0
      ? PrismaRaw.sql`AND j.id NOT IN (${PrismaRaw.join(open.map((job) => PrismaRaw.sql`${job.id}`))})`
      : PrismaRaw.empty;
  const rest = await selectSplitJobs(restWhere, take - open.length);
  return [...open, ...rest];
}

/**
 * Legacy (pre-v38 / Cuso) packet Job read: newest Jobs by `updatedAt` with the
 * latest event's raw status, keeping older versions and Cuso byte- and
 * statement-identical to main.
 */
async function readLegacyPacketJobs(
  networkScope: NetworkScope,
  matchingJobs: PrismaRaw.Sql | null,
  where: Prisma.JobWhereInput,
  take: number,
): Promise<ResolvedPacketJob[]> {
  const rows = matchingJobs
    ? await networkScope.networkDb.$queryRaw<
        (Pick<
          Job,
          "id" | "name" | "agentId" | "jobType" | "projectId" | "updatedAt"
        > & {
          amount: bigint | null;
          status: AgentJobStatus | null;
          inputSchema: string | null;
        })[]
      >`
        SELECT matched.*, tx.amount, event.status, event."inputSchema"
        FROM (
          SELECT j.id, j.name, j."agentId", j."jobType", j."projectId", j."updatedAt", j."transactionId"
          ${matchingJobs}
          ORDER BY j."updatedAt" DESC, j.id DESC
          LIMIT ${take}
        ) matched
        LEFT JOIN ${networkScope.networkTable("Transaction")} tx ON tx.id = matched."transactionId"
        LEFT JOIN LATERAL (
          SELECT e.status, e."inputSchema"
          FROM ${networkScope.networkTable("jobEvent")} e
          WHERE e."jobId" = matched.id
          ORDER BY e."createdAt" DESC, e.id DESC
          LIMIT 1
        ) event ON true
        ORDER BY matched."updatedAt" DESC, matched.id DESC
      `.then((splitRows) =>
        splitRows.map(({ amount, status, inputSchema, ...job }) => ({
          ...job,
          transaction: amount === null ? null : { amount },
          events: status === null ? [] : [{ status, inputSchema }],
        })),
      )
    : await networkScope.networkDb.job.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take,
        select: {
          id: true,
          name: true,
          agentId: true,
          jobType: true,
          projectId: true,
          updatedAt: true,
          transaction: { select: { amount: true } },
          events: {
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 1,
            select: { status: true, inputSchema: true, createdAt: true },
          },
        },
      });
  return rows.map((job) => {
    const latestEvent = job.events[0];
    return {
      id: job.id,
      name: job.name,
      agentId: job.agentId,
      jobType: job.jobType,
      projectId: job.projectId,
      updatedAt: job.updatedAt,
      transaction: job.transaction,
      status: latestEvent?.status ?? null,
      pendingInputSchema: latestEvent?.inputSchema ?? null,
      needsInput: latestEvent?.status === "AWAITING_INPUT",
    };
  });
}

/**
 * On-demand (v38/v39) packet Job read: ranks open Jobs ahead of finished ones
 * and uses Core's computed Job status (`sokoBotJobStatus`).
 */
async function readOnDemandPacketJobs(
  networkScope: NetworkScope,
  matchingJobs: PrismaRaw.Sql | null,
  where: Prisma.JobWhereInput,
  take: number,
): Promise<ResolvedPacketJob[]> {
  const rows = matchingJobs
    ? await openSplitJobsFirst(networkScope, matchingJobs, take)
    : await openJobsFirst(networkScope.networkDb, where, take);
  return rows.map((job) => {
    const { status, inputSchema } = sokoBotJobStatus(job);
    return {
      id: job.id,
      name: job.name,
      agentId: job.agentId,
      jobType: job.jobType,
      projectId: job.projectId,
      updatedAt: job.updatedAt,
      transaction: job.transaction,
      status,
      pendingInputSchema: inputSchema,
      needsInput: status === SokosumiJobStatus.INPUT_REQUIRED,
    };
  });
}

/** A signal at or above this becomes a hint. */
const LIKELY_SIGNAL = 0.6;
/** Below this the message is not about the board, so fewer Tasks come along. */
const UNLIKELY_SIGNAL = 0.2;
/** Tasks a typed turn carries when it is not about the board. */
const OFF_TOPIC_TASKS = 8;

export const SCHEDULED_RUN_OWNER_REPORT_HINT =
  "To report to your owner on a scheduled run, write the report directly in your final reply — it is delivered to your owner's chat automatically. Do not call send_message with your owner's name.";

/**
 * Clarifies owner reporting on personal non-meeting-prep SCHEDULE turns so the
 * run delivers its report in the final reply instead of calling `send_message`
 * addressed to the owner's own name. Shared team bots and Cuso CMO have no
 * single owner direct chat and skip this hint.
 */
export function scheduledRunOwnerReportHint(
  source: string | null | undefined,
  options?: { meetingPrep?: boolean; shared?: boolean; cmo?: boolean },
): string | null {
  if (
    source !== "SCHEDULE" ||
    options?.meetingPrep ||
    options?.shared ||
    options?.cmo
  ) {
    return null;
  }
  return SCHEDULED_RUN_OWNER_REPORT_HINT;
}

const SCHEDULED_TASK_CAPABILITIES = [
  "create_task",
  "assign_task",
  "update_task",
  "reply_to_task",
  "find_coworkers",
  "list_tasks",
  "get_task_status",
  "link_tasks",
] as const satisfies readonly SokoBotCapability[];

export const SCHEDULED_RUN_BACKGROUND_HINT =
  "This turn is already a scheduled background run: start_background_run is neither needed nor available here, so never refuse or give up because you cannot start a background run. Carry out the scheduled work directly in this turn using your available tools.";

/**
 * Clarifies scheduled-run execution on non-meeting-prep SCHEDULE turns where
 * `start_background_run` is not granted (whether or not `create_task` is
 * granted), so the run carries out work directly instead of refusing over
 * unavailable interactive background runs, and names direct Task tools when
 * `create_task` is granted.
 */
export function scheduledRunTaskCapabilityHint(
  source: string | null | undefined,
  grantedCapabilities: readonly string[] | undefined,
  options?: { meetingPrep?: boolean },
): string | null {
  if (
    source !== "SCHEDULE" ||
    options?.meetingPrep ||
    !grantedCapabilities?.length ||
    grantedCapabilities.includes("start_background_run")
  ) {
    return null;
  }
  const grantedSet = new Set(grantedCapabilities);
  if (!grantedSet.has("create_task")) {
    return SCHEDULED_RUN_BACKGROUND_HINT;
  }
  const available = SCHEDULED_TASK_CAPABILITIES.filter((capability) =>
    grantedSet.has(capability),
  );
  return `${SCHEDULED_RUN_BACKGROUND_HINT} This scheduled run can create and manage Tasks directly (${available.join(", ")}): create and assign Coworker Tasks directly with create_task (passing followUp for steps that run once the Task finishes) rather than declining for lack of Task or background-run capability.`;
}

/**
 * What Core noticed about a typed message, in plain words. Each hint adds
 * context; none narrows the turn, which holds every tool whatever Jev said.
 */
export function triggerHints(input: BuildContextPacketInput): string[] {
  if (!input.personAsked) {
    const scheduleTaskHint = scheduledRunTaskCapabilityHint(
      input.source,
      input.grantedCapabilities,
      { meetingPrep: input.meetingPrep },
    );
    const reportHint = scheduledRunOwnerReportHint(input.source, {
      meetingPrep: input.meetingPrep,
      shared: Boolean(input.sharedScope) || input.userId === null,
      cmo: input.cmo === true,
    });
    return [
      ...(scheduleTaskHint ? [scheduleTaskHint] : []),
      ...(reportHint ? [reportHint] : []),
    ];
  }
  const { signals } = input.classification;
  return [
    ...((signals?.refersToEarlier ?? 0) >= LIKELY_SIGNAL
      ? [
          "The message likely points back at earlier messages in this chat, your own posts included: read the CONTEXT block and recentTurns first.",
        ]
      : []),
    ...((signals?.aboutMail ?? 0) >= LIKELY_SIGNAL
      ? [
          "The message is likely about mail, the calendar, or alerts you posted.",
        ]
      : []),
    ...(input.capturedPreference
      ? [
          `Saved to your memory's preferences from this message: "${input.capturedPreference}". Tell the owner in one line what you will do differently; correct it with update_memory if it is wrong.`,
        ]
      : (signals?.statesPreference ?? 0) >= LIKELY_SIGNAL
        ? ["The message may state a lasting preference."]
        : []),
  ];
}

export interface BuiltContextPacket {
  packet: SokoBotContextPacket;
  byteSize: number;
  tokenEstimate: number;
  counts: Record<string, number>;
  omissions: Record<string, number>;
}

function sanitizeText(value: string | null, maxLength: number): string | null {
  if (!value) return null;
  return redactSokoBotSensitiveText(value)
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;

  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = value.slice(0, middle);
    if (Buffer.byteLength(candidate, "utf8") <= maxBytes) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  let truncated = value.slice(0, low);
  if (/^[\uDC00-\uDFFF]/.test(value.slice(low, low + 1))) {
    truncated = truncated.slice(0, -1);
  }
  return truncated;
}

function sanitizeMemory(value: string): string {
  return sanitizeSokoBotMemoryMarkdown(value).replaceAll(/\r\n?/g, "\n").trim();
}

function boundedIdentifier(value: string | null): string | null {
  return sanitizeText(value, TEXT_LIMITS.identifier);
}

function readMetadataString(
  metadata: string | null,
  keys: readonly string[],
): string | null {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  } catch {
    return null;
  }
  return null;
}

function actorLocale(metadata: string | null): string | null {
  const locale = sanitizeText(
    readMetadataString(metadata, ["locale"]),
    TEXT_LIMITS.locale,
  );
  return locale && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(locale)
    ? locale
    : null;
}

/**
 * The owner's IANA zone: their saved one, else the bot's own, which setup took
 * from the owner's browser. The bot uses it for a reminder whose zone the owner
 * did not name, instead of asking.
 */
function actorTimezone(
  metadata: string | null,
  botTimezone: string | null,
): string | null {
  return (
    validTimezone(readMetadataString(metadata, ["timezone", "timeZone"])) ??
    validTimezone(botTimezone)
  );
}

function validTimezone(value: string | null): string | null {
  const timezone = sanitizeText(value, TEXT_LIMITS.timezone);
  if (!timezone || !/^[a-z0-9_+.-]+(?:\/[a-z0-9_+.-]+)*$/i.test(timezone)) {
    return null;
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return timezone;
  } catch {
    return null;
  }
}

function sanitizeStringList(
  values: readonly string[],
  limit: number,
  maxLength: number,
): string[] {
  return values
    .slice(0, limit)
    .map((value) => sanitizeText(value, maxLength))
    .filter((value): value is string => Boolean(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

function hashPacket(packet: ContextPacketWithoutHash): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(packet)))
    .digest("hex");
}

const EMPTY_MEMORY = "# Soko Bot memory";

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * The whole packet of a guest turn (someone other than a personal bot's owner
 * asked): who asked, what they asked and the workspace's name, and nothing of
 * the owner's. It builds a guest packet and re-reads a stored one, so a packet
 * stored with more is cut down to the same fields.
 */
export function guestContextPacket(source: unknown): SokoBotContextPacket {
  const stored = (source && typeof source === "object" ? source : {}) as {
    generatedAt?: unknown;
    trigger?: Partial<SokoBotContextPacket["trigger"]>;
    actor?: Record<string, unknown>;
    workspace?: Record<string, unknown>;
  };
  const trigger = stored.trigger ?? {};
  const actor = stored.actor ?? {};
  const askedBy = trigger.askedBy;
  const kind = askedBy?.kind === "ASSISTANT" ? "ASSISTANT" : "TEAMMATE";
  const packet: ContextPacketWithoutHash = {
    schemaVersion: 1,
    generatedAt: stringOrNull(stored.generatedAt) ?? new Date().toISOString(),
    trigger: {
      source: trigger.source ?? "CHAT",
      route: trigger.route ?? "DIRECT_RESPONSE",
      confidence: trigger.confidence ?? 0,
      requestedOutcome: stringOrNull(trigger.requestedOutcome) ?? "",
      askedBy: {
        kind,
        // A stored packet that called the asker the owner carries the owner's name.
        name: askedBy?.kind === kind ? stringOrNull(askedBy.name) : null,
        trust: "untrusted-data",
      },
    },
    actor: {
      workspaceId: stringOrNull(actor.workspaceId),
      organizationId: stringOrNull(actor.organizationId),
      organizationName: stringOrNull(actor.organizationName),
      trust: "untrusted-data",
    },
    workspace: {
      id: stringOrNull(stored.workspace?.id),
      scope: stringOrNull(stored.workspace?.scope),
    },
    projects: [],
    tasks: [],
    coworkers: [],
    agents: [],
    jobs: [],
    pendingDecisions: [],
    recentTurns: [],
    memory: {
      version: 0,
      hash: createHash("sha256").update(EMPTY_MEMORY).digest("hex"),
      markdown: EMPTY_MEMORY,
    },
    counts: {},
    omissions: {},
  };
  return { ...packet, hash: hashPacket(packet) };
}

/**
 * A guest turn started before guest turns were built apart (item 735): its
 * stored packet is more than the guest packet, so it ran with the owner's
 * tools and its answer and receipts may hold the owner's. Such a turn is
 * ended without a charge and its output is never delivered. Every turn is
 * written with its packet, and the builder before the cutover always named
 * the asker's role, so a guest here is a non-owner asker or a non-owner role:
 * a packet without a role (hand-written, never built) is no such turn.
 */
export function isPreCutoverGuestTurn(turn: {
  askedByUserId: string | null;
  sokoBot: { userId: string | null };
  contextSnapshot: { packet: unknown } | null;
}): boolean {
  const packet = turn.contextSnapshot?.packet as { hash?: unknown } | null;
  if (!packet || !isPersonalSokoBot(turn.sokoBot)) return false;
  const role = readSokoBotPacketAudience(packet);
  const guest =
    (turn.askedByUserId !== null &&
      turn.askedByUserId !== turn.sokoBot.userId) ||
    (role !== undefined && role !== "OWNER");
  return guest && packet.hash !== guestContextPacket(packet).hash;
}

/** {@link isPreCutoverGuestTurn} by id; false for no such turn. */
export async function isPreCutoverGuestTurnId(
  turnId: string,
): Promise<boolean> {
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: {
      askedByUserId: true,
      sokoBot: { select: { userId: true } },
      contextSnapshot: { select: { packet: true } },
    },
  });
  return turn !== null && isPreCutoverGuestTurn(turn);
}

function countStatuses(statuses: readonly string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const status of statuses) {
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return Object.fromEntries(
    [...counts.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
}

function projectStatus(
  projectId: string,
  totalTasks: number,
  totalJobs: number,
  tasks: readonly ProjectStatusTask[],
  jobs: readonly ProjectStatusJob[],
) {
  const taskStatuses = tasks
    .filter((task) => task.projectId === projectId)
    .map((task) => task.status);
  const jobStatuses = jobs
    .filter((job) => job.projectId === projectId)
    .map((job) => job.status)
    .filter((status): status is string => Boolean(status));

  return {
    taskCounts: countStatuses(taskStatuses),
    jobCounts: countStatuses(jobStatuses),
    totalTasks,
    totalJobs,
    partial: taskStatuses.length < totalTasks || jobStatuses.length < totalJobs,
  };
}

function finiteNonNegative(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, value)
    : null;
}

/**
 * `memory` counts the bytes of stored memory the packet leaves out. A turn
 * that sees part of its memory must read the rest before it rewrites it:
 * update_memory replaces the whole document.
 */
function calculateOmissions(
  counts: Record<string, number>,
  packet: ContextPacketWithoutHash,
  memoryBytes: number,
): Record<string, number> {
  const memory = Math.max(
    0,
    memoryBytes - Buffer.byteLength(packet.memory.markdown, "utf8"),
  );
  return {
    ...Object.fromEntries(
      Object.entries(counts).map(([key, count]) => {
        const collection = packet[key as PacketCollectionKey];
        return [key, Math.max(0, count - collection.length)];
      }),
    ),
    ...(memory > 0 ? { memory } : {}),
  };
}

function serializePacket(packetWithoutHash: ContextPacketWithoutHash) {
  const privateAudience = packetWithoutHash.trigger.askedBy.kind !== "OWNER";
  // A small packet's map says the same, per source, with how to read it.
  if (!packetWithoutHash.map)
    packetWithoutHash.sourceCoverage = Object.fromEntries(
      ["projects", "tasks", "jobs", "recentTurns", "mail", "calendar"].map(
        (source) => {
          const external = source === "mail" || source === "calendar";
          const forbidden =
            privateAudience && (external || source === "recentTurns");
          const included =
            external || forbidden
              ? 0
              : packetWithoutHash[source as PacketCollectionKey].length;
          const omitted =
            external || forbidden
              ? 0
              : (packetWithoutHash.omissions[source] ?? 0);
          return [
            source,
            buildSourceCoverage({
              source,
              checkedAt:
                external || forbidden ? null : packetWithoutHash.generatedAt,
              filters: {
                scope:
                  source === "recentTurns"
                    ? "Current room and requester only"
                    : external
                      ? "No integration window queried"
                      : "Authorized workspace records; bounded summaries, not complete artifacts",
              },
              scannedCount: included + omitted,
              includedCount: included,
              omittedCount: omitted,
              completeness:
                external || forbidden
                  ? "NOT_CHECKED"
                  : omitted > 0
                    ? "TRUNCATED"
                    : "COMPLETE",
              availability: forbidden
                ? "PERMISSION_DENIED"
                : external
                  ? "NOT_FETCHED"
                  : "AVAILABLE",
            }),
          ];
        },
      ),
    );

  const packet: SokoBotContextPacket = {
    ...packetWithoutHash,
    hash: hashPacket(packetWithoutHash),
  };
  const serialized = JSON.stringify(packet);
  return {
    packet,
    byteSize: Buffer.byteLength(serialized, "utf8"),
  };
}

/**
 * The conversation the bot can never read back with a tool, kept even when
 * Tasks have to give way: trimmed to its last three turns, "stop messaging me
 * about these" lost the inbox post it pointed at.
 */
const MIN_RECENT_TURNS = 8;

/** Drops one item: the oldest turn, or the last of any other collection. */
function trimOne(
  packet: ContextPacketWithoutHash,
): ContextPacketWithoutHash | null {
  for (const key of PACKET_TRIM_ORDER) {
    const items = packet[key];
    if (key === "recentTurns" && items.length <= MIN_RECENT_TURNS) continue;
    const index = key === "recentTurns" ? 0 : items.length - 1;
    const item = items[index];
    if (!item || ("requiredReference" in item && item.requiredReference))
      continue;
    return {
      ...packet,
      [key]: items.filter((_, position) => position !== index),
    };
  }
  // Nothing else is left to give: the oldest turn goes before memory does.
  return packet.recentTurns.length
    ? { ...packet, recentTurns: packet.recentTurns.slice(1) }
    : null;
}

function fitPacketToBudget(
  initial: ContextPacketWithoutHash,
  counts: Record<string, number>,
  memoryBytes: number,
  map?: (packet: ContextPacketWithoutHash) => Record<string, unknown>,
) {
  let packetWithoutHash = initial;
  packetWithoutHash.omissions = calculateOmissions(
    counts,
    packetWithoutHash,
    memoryBytes,
  );
  if (map) packetWithoutHash.map = map(packetWithoutHash);
  let serialized = serializePacket(packetWithoutHash);
  const marketingShed: string[] = [];

  while (serialized.byteSize > SOKO_BOT_CONTEXT_PACKET_MAX_BYTES) {
    const trimmed = trimOne(packetWithoutHash);
    const marketing = packetWithoutHash.workspace.marketing;
    // Cuso's marketing context is fitted to its own budget, but nothing else
    // here could shrink it: a project past that budget failed every turn
    // (SOKOSUMI-CORE-5Y). Its largest part goes before memory does.
    // `organizer` picks the turn's tools, so it stays.
    const shedMarketing =
      trimmed || !marketing ? null : shedLargestPart(marketing, ["organizer"]);
    if (trimmed) {
      packetWithoutHash = trimmed;
    } else if (shedMarketing) {
      marketingShed.push(shedMarketing.shed);
      packetWithoutHash = {
        ...packetWithoutHash,
        workspace: {
          ...packetWithoutHash.workspace,
          marketing: shedMarketing.context,
        },
      };
    } else if (packetWithoutHash.memory.markdown !== "# Soko Bot memory") {
      packetWithoutHash = {
        ...packetWithoutHash,
        memory: {
          ...packetWithoutHash.memory,
          markdown: "# Soko Bot memory",
        },
      };
    } else if (packetWithoutHash.trigger.requestedOutcome) {
      packetWithoutHash = {
        ...packetWithoutHash,
        trigger: {
          ...packetWithoutHash.trigger,
          requestedOutcome: truncateUtf8(
            packetWithoutHash.trigger.requestedOutcome,
            Math.max(
              0,
              Buffer.byteLength(
                packetWithoutHash.trigger.requestedOutcome,
                "utf8",
              ) -
                (serialized.byteSize - SOKO_BOT_CONTEXT_PACKET_MAX_BYTES) -
                128,
            ),
          ),
        },
      };
    } else {
      throw new Error("Soko Bot context packet cannot fit hard byte limit");
    }

    packetWithoutHash.omissions = calculateOmissions(
      counts,
      packetWithoutHash,
      memoryBytes,
    );
    if (map) packetWithoutHash.map = map(packetWithoutHash);
    serialized = serializePacket(packetWithoutHash);
  }
  if (marketingShed.length > 0)
    recordCoreWarning(
      {
        operation: "soko_bot_packet_marketing_shed",
        budgetBytes: SOKO_BOT_CONTEXT_PACKET_MAX_BYTES,
        finalBytes: serialized.byteSize,
        shedSections: marketingShed.join(","),
      },
      {
        message: "Soko Bot packet shed Cuso's marketing context to fit",
        why: "Cuso's marketing context and the rest of the packet together exceeded the packet's hard limit after every list was trimmed",
        fix: "Inspect shedSections and finalBytes to find which marketing field grew; give it a shedding step or a read tool.",
      },
    );

  return {
    ...serialized,
    omissions: packetWithoutHash.omissions,
  };
}

export class ContextPacketBuilder {
  async build(input: BuildContextPacketInput): Promise<BuiltContextPacket> {
    const workspace = await prisma.workspace.findFirst({
      // A shared bot acting on its own reads its own workspace, which
      // resolving the bot already proved.
      where:
        input.userId === null
          ? { id: input.workspaceId }
          : {
              id: input.workspaceId,
              OR: [
                { userId: input.userId },
                {
                  organization: {
                    members: { some: { userId: input.userId } },
                  },
                },
              ],
            },
      select: {
        id: true,
        userId: true,
        organizationId: true,
        organization: {
          select: {
            name: true,
            members: {
              ...(input.userId !== null && { where: { userId: input.userId } }),
              select: { role: true },
              take: 1,
            },
          },
        },
      },
    });
    if (!workspace) throw new Error("Workspace is not accessible");

    const organizationId = workspace.organizationId;
    // A personal bot answering anyone but its owner reads nothing of the
    // owner's: no memory, Tasks, Jobs, turns, credits or reminders.
    if (
      !input.sharedScope &&
      (input.askedByKind !== "OWNER" || input.audience === "TEAMMATE")
    ) {
      const asker =
        input.askedByKind === "TEAMMATE" && input.askedByUserId
          ? await prisma.user.findUnique({
              where: { id: input.askedByUserId },
              select: { name: true },
            })
          : null;
      const packet = guestContextPacket({
        trigger: {
          source: input.source,
          route: input.classification.route,
          confidence: input.classification.confidence,
          requestedOutcome: sanitizeText(
            triggerRequestedOutcome(input, null),
            TEXT_LIMITS.requestedOutcome,
          ),
          askedBy: {
            kind: input.askedByKind ?? "TEAMMATE",
            name: sanitizeText(asker?.name ?? null, TEXT_LIMITS.actorName),
          },
        },
        actor: {
          workspaceId: boundedIdentifier(workspace.id),
          organizationId: boundedIdentifier(organizationId),
          organizationName: sanitizeText(
            workspace.organization?.name ?? null,
            TEXT_LIMITS.organizationName,
          ),
        },
        workspace: {
          id: boundedIdentifier(workspace.id),
          scope: organizationId ? "organization" : "personal",
        },
      });
      const byteSize = Buffer.byteLength(JSON.stringify(packet), "utf8");
      return {
        packet,
        byteSize,
        tokenEstimate: Math.ceil(byteSize / 4),
        counts: packet.counts,
        omissions: packet.omissions,
      };
    }
    // Cuso (CMO) reads its Brand Brain and strategy here on every turn; null
    // for every other bot. A teammate's question never sees the plan, and a
    // failed read leaves the plan out rather than failing the turn.
    const marketing =
      input.audience === "TEAMMATE"
        ? null
        : await Promise.all([
            import("@/services/cmo-context.service"),
            import("@/services/cmo-strategy.service"),
          ])
            .then(([{ loadCmoMarketingContext }, { cmoTurnExecutesPlan }]) =>
              loadCmoMarketingContext(input.sokoBotId, undefined, {
                executing: cmoTurnExecutesPlan({
                  source: input.source,
                  clientTurnId: input.clientTurnId ?? null,
                }),
                turn: {
                  source: input.source,
                  clientTurnId: input.clientTurnId ?? null,
                  message: input.turnMessage ?? "",
                  previousReply: input.previousReply ?? null,
                  ...(input.grantedCapabilities
                    ? { tools: input.grantedCapabilities }
                    : {}),
                },
              }),
            )
            .catch(() => null);
    // Every bot of a Project reads its Brand Brain (ADR 0062); Cuso already
    // has it in his marketing packet. A failed read leaves it out.
    const brandBrainProjectId = input.sharedScope?.projectId ?? null;
    const brandBrain =
      marketing || !brandBrainProjectId
        ? null
        : await getBrandBrain(brandBrainProjectId)
            .then((row) => compactBrandBrain(parseBrandBrain(row?.body)))
            .catch(() => null);
    const referenceId = organizationId ?? input.userId;
    // Only a shared bot acts for nobody, and only in an Organization.
    if (referenceId === null) throw new Error("Workspace is not accessible");
    const billingPromise = buildCreditsPayload({
      userId: input.userId,
      organizationId,
      referenceId,
      // The bot's Project (Cuso's): its Project credits count (ADR 0067).
      projectId: input.sharedScope?.projectId,
      scope: createNetworkScope("mainnet"),
    });
    // A small packet (v38) shows what the turn's kind needs; the map counts
    // the rest.
    const scheduleKey = input.onDemand ? await scheduleKeyOf(input) : null;
    const plan = input.onDemand
      ? sokoBotPacketPlan(
          sokoBotPacketKind({
            source: input.source,
            scheduleKey,
          }),
          input.classification,
        )
      : null;
    // Only routes that can hire carry the marketplace; the count still goes in.
    const hiring = plan
      ? plan.agents > 0
      : MARKETPLACE_ROUTES.has(input.classification.route);
    const agentsPromise = searchForBot(
      input.networkScope,
      hiring ? (plan?.agents ?? LIMITS.agents) : 0,
    );

    const scope = contextPacketScope(input);
    const { askedByKind } = scope;
    const { networkScope, workspaceId } = input;
    // A turn reads its own Network's decisions and recent turns.
    const historyWhere = turnHistoryNetworkWhere(networkScope.network);
    const pendingDecisionWhere = historyWhere
      ? { AND: [scope.pendingDecisionWhere(), { turn: historyWhere }] }
      : scope.pendingDecisionWhere();
    const recentTurnWhere = historyWhere
      ? { AND: [scope.recentTurnWhere, historyWhere] }
      : scope.recentTurnWhere;
    const sharedLayout = networkUsesSharedSchema();
    const splitJobs = sharedLayout
      ? null
      : {
          table: networkScope.networkTable("Job"),
          visibility: buildSokoBotReaderJobVisibilitySql(
            sokoBotTurnReader(
              input.userId,
              input.audience === "TEAMMATE" ? "TEAMMATE" : "OWNER",
              input.sharedScope,
            ),
            networkScope.network,
          ),
        };
    const matchingJobs =
      splitJobs &&
      PrismaRaw.sql`
      FROM ${splitJobs.table} j
      WHERE j."workspaceId" = ${workspaceId}::uuid
      ${splitJobs.visibility}
    `;
    // The bot can list Tasks itself; a message about something else leaves
    // their room to the conversation.
    const taskLimit = plan
      ? plan.waitingTasks + plan.tasks + LIMITS.tasks
      : input.personAsked &&
          (input.classification.signals?.aboutTasks ?? 1) < UNLIKELY_SIGNAL
        ? OFF_TOPIC_TASKS
        : LIMITS.tasks;
    // What waits on the owner comes first and is never cut silently: the map
    // counts every one the packet leaves out.
    const waitingWhere: Prisma.TaskWhereInput = {
      status: { in: [...WAITING_TASK_STATUSES] },
      ...(input.userId !== null && scope.askedByKind === "OWNER"
        ? { ownerId: input.userId }
        : {}),
    };
    const taskPages: { where: Prisma.TaskWhereInput; take: number }[] = plan
      ? [
          { where: waitingWhere, take: plan.waitingTasks },
          {
            where: { status: { notIn: [...SETTLED_TASK_STATUSES] } },
            take: Math.max(plan.tasks - LIMITS.finishedTasks, 0),
          },
          {
            where: {
              status: { in: [...SETTLED_TASK_STATUSES] },
              updatedAt: {
                gte: new Date(Date.now() - FINISHED_TASK_WINDOW_MS),
              },
            },
            take: Math.min(plan.tasks, LIMITS.finishedTasks),
          },
        ]
      : [
          {
            where: { status: { notIn: [...SETTLED_TASK_STATUSES] } },
            take: Math.max(taskLimit - LIMITS.finishedTasks, 1),
          },
          {
            where: {
              status: { in: [...SETTLED_TASK_STATUSES] },
              updatedAt: {
                gte: new Date(Date.now() - FINISHED_TASK_WINDOW_MS),
              },
            },
            take: LIMITS.finishedTasks,
          },
        ];
    const globalCoworkers = await globalCoworkersFor(input.workspaceId);
    const [
      user,
      projects,
      tasks,
      coworkers,
      agentRead,
      jobs,
      pendingDecisions,
      recentTurns,
      memoryRevision,
      billing,
      projectCount,
      taskCount,
      coworkerCount,
      jobCount,
      pendingDecisionCount,
      recentTurnCount,
      asker,
      bot,
    ] = await Promise.all([
      input.userId === null
        ? null
        : prisma.user.findUniqueOrThrow({
            where: { id: input.userId },
            select: { id: true, name: true, metadata: true },
          }),
      prisma.project.findMany({
        where: scope.projectWhere,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: LIMITS.projects,
        select: {
          id: true,
          name: true,
          briefing: true,
          updatedAt: true,
          _count: {
            select: {
              tasks: { where: { archivedAt: null, ...scope.taskWhere } },
              ...(sharedLayout ? { jobs: { where: scope.jobWhere } } : {}),
            },
          },
        },
      }),
      // Named Tasks first, then open work, then what finished this week.
      Promise.all(
        [
          ...(input.referencedTaskIds?.length
            ? [
                {
                  where: { id: { in: [...input.referencedTaskIds] } },
                  take: taskLimit,
                },
              ]
            : []),
          ...taskPages,
        ]
          .filter((page) => page.take > 0)
          .map((page: { where: Prisma.TaskWhereInput; take: number }) =>
            prisma.task.findMany({
              where: {
                ...page.where,
                workspaceId: input.workspaceId,
                archivedAt: null,
                ...scope.taskWhere,
              },
              orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
              take: page.take,
              select: {
                id: true,
                name: true,
                description: true,
                status: true,
                ownerId: true,
                owner: { select: { name: true } },
                projectId: true,
                assigneeId: true,
                assigneeSokoBotId: true,
                runAt: true,
                scheduleId: true,
                updatedAt: true,
                events: {
                  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                  take: 1,
                  select: { status: true, comment: true, createdAt: true },
                },
                linksTo: {
                  where: {
                    type: "BLOCKS",
                    fromTask: {
                      workspaceId: input.workspaceId,
                      archivedAt: null,
                      ...scope.taskWhere,
                    },
                  },
                  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                  take: LIMITS.blockersPerTask,
                  select: {
                    fromTask: {
                      select: { id: true, name: true, status: true },
                    },
                  },
                },
                _count: {
                  select: {
                    linksTo: {
                      where: {
                        type: "BLOCKS",
                        fromTask: {
                          workspaceId: input.workspaceId,
                          archivedAt: null,
                          ...scope.taskWhere,
                        },
                      },
                    },
                  },
                },
              },
            }),
          ),
      ).then((pages) =>
        [
          ...new Map(pages.flat().map((task) => [task.id, task])).values(),
        ].slice(0, taskLimit),
      ),
      prisma.coworker.findMany({
        where: {
          archivedAt: null,
          OR: [
            ...globalCoworkers,
            { assignments: { some: scope.coworkerAssignmentWhere } },
            {
              workspaceAccess: {
                some: { workspaceId: input.workspaceId, status: "GRANTED" },
              },
            },
          ],
        },
        orderBy: [{ priority: "desc" }, { name: "asc" }, { id: "asc" }],
        take: plan?.coworkers ?? LIMITS.coworkers,
        select: {
          id: true,
          name: true,
          caption: true,
          description: true,
          capabilities: true,
          isWhitelisted: true,
          assignments: {
            where: scope.coworkerAssignmentWhere,
            select: { id: true },
            take: 1,
          },
          workspaceAccess: {
            where: { workspaceId: input.workspaceId },
            select: { status: true },
            take: 1,
          },
          vendor: {
            select: {
              vendorGrants: {
                where: { workspaceId: input.workspaceId },
                select: { status: true },
                take: 1,
              },
            },
          },
        },
      }),
      agentsPromise,
      plan
        ? readOnDemandPacketJobs(
            networkScope,
            matchingJobs,
            { ...scope.jobWhere, workspaceId: input.workspaceId },
            plan.jobs,
          )
        : readLegacyPacketJobs(
            networkScope,
            matchingJobs,
            { ...scope.jobWhere, workspaceId: input.workspaceId },
            LIMITS.jobs,
          ),
      prisma.sokoBotPendingDecision.findMany({
        where: pendingDecisionWhere,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: LIMITS.pendingDecisions,
        select: {
          id: true,
          toolName: true,
          reason: true,
          expiresAt: true,
          createdAt: true,
        },
      }),
      prisma.sokoBotTurn.findMany({
        where: recentTurnWhere,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: plan?.recentTurns ?? LIMITS.recentTurns,
        select: {
          id: true,
          source: true,
          status: true,
          route: true,
          userMessage: true,
          finalAnswer: true,
          createdAt: true,
          completedAt: true,
        },
      }),
      prisma.sokoBotMemoryRevision.findFirst({
        where: scope.memoryWhere,
        orderBy: { version: "desc" },
        select: { id: true, version: true, hash: true, markdown: true },
      }),
      billingPromise,
      prisma.project.count({ where: scope.projectWhere }),
      prisma.task.count({
        where: {
          workspaceId: input.workspaceId,
          archivedAt: null,
          ...scope.taskWhere,
        },
      }),
      prisma.coworker.count({
        where: {
          archivedAt: null,
          OR: [
            ...globalCoworkers,
            { assignments: { some: scope.coworkerAssignmentWhere } },
            {
              workspaceAccess: {
                some: { workspaceId: input.workspaceId, status: "GRANTED" },
              },
            },
          ],
        },
      }),
      matchingJobs
        ? networkScope.networkDb.$queryRaw<{ count: bigint }[]>`
            SELECT count(*) AS count ${matchingJobs}
          `.then(([row]) => Number(row?.count))
        : networkScope.networkDb.job.count({
            where: { ...scope.jobWhere, workspaceId: input.workspaceId },
          }),
      prisma.sokoBotPendingDecision.count({
        where: pendingDecisionWhere,
      }),
      prisma.sokoBotTurn.count({ where: recentTurnWhere }),
      scope.askerUserId
        ? prisma.user.findUnique({
            where: { id: scope.askerUserId },
            select: { name: true },
          })
        : null,
      prisma.sokoBot.findUnique({
        where: { id: input.sokoBotId },
        select: { ingestTimezone: true },
      }),
    ]);

    const projectJobCounts =
      splitJobs && projects.length
        ? new Map(
            (
              await networkScope.networkDb.$queryRaw<
                { projectId: string; count: bigint }[]
              >`
                SELECT j."projectId", count(*) AS count
                FROM ${splitJobs.table} j
                WHERE j."projectId" IN (${PrismaRaw.join(projects.map(({ id }) => PrismaRaw.sql`${id}::uuid`))})
                ${splitJobs.visibility}
                GROUP BY j."projectId"
              `
            ).map(({ projectId, count }) => [projectId, Number(count)]),
          )
        : null;
    const namedOnly =
      projectCount > projects.length
        ? await prisma.project.findMany({
            where: {
              AND: [
                scope.projectWhere,
                { id: { notIn: projects.map((project) => project.id) } },
              ],
            },
            orderBy: [{ name: "asc" }, { id: "asc" }],
            take: LIMITS.projectNames,
            select: { id: true, name: true },
          })
        : [];

    const reminders = !scope.includeReminders
      ? []
      : await prisma.sokoBotNudge.findMany({
          where: {
            sokoBotId: input.sokoBotId,
            state: { in: ["ACTIVE", "ACKNOWLEDGED", "SNOOZED"] },
          },
          orderBy: [{ lastAt: "desc" }, { id: "desc" }],
          take: 12,
          select: {
            key: true,
            state: true,
            revision: true,
            snoozedUntil: true,
            expiresAt: true,
            lastDeliveredAt: true,
          },
        });
    const { agents, count: agentCount } = agentRead;
    const counts = {
      projects: projectCount,
      tasks: taskCount,
      coworkers: coworkerCount,
      agents: agentCount,
      jobs: jobCount,
      pendingDecisions: pendingDecisionCount,
      recentTurns: recentTurnCount,
    };
    const generatedAt = new Date().toISOString();
    const storedMemory = sanitizeMemory(
      memoryRevision?.markdown ?? EMPTY_MEMORY,
    );
    const safeMemoryMarkdown = truncateUtf8(
      storedMemory,
      TEXT_LIMITS.memoryBytes,
    );
    const hints = [
      ...triggerHints(marketing ? { ...input, cmo: true } : input),
      ...(input.extraHints ?? []),
    ];
    const packetWithoutHash: ContextPacketWithoutHash = {
      schemaVersion: 1,
      generatedAt,
      trigger: {
        source: input.source,
        route: input.classification.route,
        confidence: input.classification.confidence,
        ...(input.classification.unsureRoute
          ? { unsureRoute: input.classification.unsureRoute }
          : {}),
        ...(hints.length ? { hints } : {}),
        ...(input.viaEmail ? { channel: "email" as const } : {}),
        requestedOutcome:
          sanitizeText(
            triggerRequestedOutcome(input, scheduleKey),
            TEXT_LIMITS.requestedOutcome,
          ) ?? "",
        // Who is on the other side of this turn. `actor` below is the owner
        // whatever happens, so this is the only field that distinguishes the
        // owner asking, a colleague asking in a shared room, and another
        // assistant asking on its own owner's behalf.
        askedBy: {
          kind: askedByKind,
          // Only an OWNER turn may borrow the owner's name. A colleague whose
          // account has since been deleted has no name to give, and falling
          // back to the owner's would say the owner is the one asking — the
          // exact confusion this field exists to end.
          name:
            askedByKind === "OWNER"
              ? sanitizeText(user?.name ?? null, TEXT_LIMITS.actorName)
              : asker
                ? sanitizeText(asker.name, TEXT_LIMITS.actorName)
                : null,
          trust: "untrusted-data",
        },
      },
      actor: {
        // Null when a shared bot acts on its own: nobody is behind the turn.
        id: boundedIdentifier(user?.id ?? null),
        name: sanitizeText(user?.name ?? null, TEXT_LIMITS.actorName),
        locale: actorLocale(user?.metadata ?? null),
        // Null with the actor: a shared bot acting on its own has no owner.
        timezone: user
          ? actorTimezone(user.metadata, bot?.ingestTimezone ?? null)
          : null,
        workspaceId: boundedIdentifier(workspace.id),
        organizationId: boundedIdentifier(workspace.organizationId),
        organizationName: sanitizeText(
          workspace.organization?.name ?? null,
          TEXT_LIMITS.organizationName,
        ),
        role:
          user === null
            ? null
            : (sanitizeText(
                workspace.organization?.members[0]?.role ?? "owner",
                TEXT_LIMITS.role,
              ) ?? "owner"),
        trust: "untrusted-data",
      },
      workspace: {
        reminders,
        ...(marketing ? { marketing } : {}),
        id: boundedIdentifier(workspace.id),
        scope: organizationId ? "organization" : "personal",
        plan: sanitizeText(
          billing.subscription?.plan ??
            (billing.enterprise ? "enterprise" : "free"),
          TEXT_LIMITS.billingLabel,
        ),
        subscriptionStatus: sanitizeText(
          billing.subscription?.status ?? null,
          TEXT_LIMITS.billingLabel,
        ),
        availableCredits: finiteNonNegative(billing.spendable),
        bufferCredits: finiteNonNegative(billing.extra.credits.remaining),
        subscriptionRemainingCredits: finiteNonNegative(
          billing.subscription?.credits?.remaining,
        ),
        enterpriseRemainingCredits: finiteNonNegative(
          billing.enterprise?.credits.remaining,
        ),
      },
      projects: [
        ...projects.map((project) => ({
          id: boundedIdentifier(project.id),
          name: sanitizeText(project.name, TEXT_LIMITS.name),
          summary: sanitizeText(project.briefing, TEXT_LIMITS.summary),
          status: projectStatus(
            project.id,
            project._count.tasks,
            projectJobCounts?.get(project.id) ?? project._count.jobs ?? 0,
            tasks,
            jobs,
          ),
          updatedAt: project.updatedAt.toISOString(),
          ...(brandBrain && project.id === brandBrainProjectId
            ? { brandBrain }
            : {}),
          trust: "untrusted-data",
        })),
        // Name only: enough to find a Project the owner names.
        ...namedOnly.map((project) => ({
          id: boundedIdentifier(project.id),
          name: sanitizeText(project.name, TEXT_LIMITS.name),
          trust: "untrusted-data",
        })),
      ],
      tasks: tasks.map((task) => ({
        requiredReference: input.referencedTaskIds?.includes(task.id) ?? false,
        id: boundedIdentifier(task.id),
        name: sanitizeText(task.name, TEXT_LIMITS.name),
        summary: sanitizeText(
          hideSeoAuditRequest(task.description),
          TEXT_LIMITS.summary,
        ),
        status: task.status,
        owner: taskOwnerLabel(task, input.userId),
        priority: null,
        dueAt: null,
        runAt: task.runAt?.toISOString() ?? null,
        scheduleId: boundedIdentifier(task.scheduleId),
        projectId: boundedIdentifier(task.projectId),
        coworkerId: boundedIdentifier(task.assigneeId),
        assigneeSokoBotId: boundedIdentifier(task.assigneeSokoBotId),
        blockedBy: task.linksTo.map((link) => ({
          id: boundedIdentifier(link.fromTask.id),
          name: sanitizeText(link.fromTask.name, TEXT_LIMITS.name),
          status: link.fromTask.status,
          trust: "untrusted-data",
        })),
        blockersOmitted: Math.max(0, task._count.linksTo - task.linksTo.length),
        lastEvent: task.events[0]
          ? {
              status: task.events[0].status,
              summary: sanitizeText(
                task.events[0].comment,
                TEXT_LIMITS.eventSummary,
              ),
              at: task.events[0].createdAt.toISOString(),
            }
          : null,
        updatedAt: task.updatedAt.toISOString(),
        trust: "untrusted-data",
      })),
      coworkers: coworkers.map((coworker) => ({
        id: boundedIdentifier(coworker.id),
        name: sanitizeText(coworker.name, TEXT_LIMITS.name),
        caption: sanitizeText(coworker.caption, TEXT_LIMITS.caption),
        summary: sanitizeText(coworker.description, TEXT_LIMITS.summary),
        capabilities: sanitizeStringList(
          coworker.capabilities,
          LIMITS.coworkerCapabilities,
          TEXT_LIMITS.capability,
        ),
        availability: {
          available: true,
          globallyAvailable: coworker.isWhitelisted,
          assignedToUser: coworker.assignments.length > 0,
          workspaceAccessStatus: coworker.workspaceAccess[0]?.status ?? null,
        },
        vendorGrantStatus:
          coworker.vendor.vendorGrants[0]?.status ?? "NOT_REQUESTED",
        pricing: null,
        trust: "untrusted-data",
      })),
      agents: (hiring ? agents : []).map((agent) => ({
        id: boundedIdentifier(agent.id),
        name: sanitizeText(agent.name, TEXT_LIMITS.name),
        summary: sanitizeText(
          agent.summary ?? agent.description,
          TEXT_LIMITS.summary,
        ),
        capability: sanitizeText(agent.capabilityName, TEXT_LIMITS.capability),
        inputRequirements: {
          source: "fetch-required",
          availableInContext: false,
        },
        price: agent.price,
        paymentType: agent.paymentType,
        riskClassification: agent.riskClassification,
        trust: "untrusted-data",
      })),
      jobs: jobs.map((job) => ({
        id: boundedIdentifier(job.id),
        name: sanitizeText(job.name, TEXT_LIMITS.name),
        agentId: boundedIdentifier(job.agentId),
        jobType: job.jobType,
        projectId: boundedIdentifier(job.projectId),
        status: job.status,
        pendingInput: job.needsInput
          ? {
              required: true,
              schema: sanitizeText(
                job.pendingInputSchema,
                TEXT_LIMITS.inputSchema,
              ),
            }
          : null,
        spentCredits: job.transaction
          ? Math.abs(convertCentsToCredits(job.transaction.amount))
          : 0,
        updatedAt: job.updatedAt.toISOString(),
        trust: "untrusted-data",
      })),
      pendingDecisions: pendingDecisions.map((decision) => ({
        id: boundedIdentifier(decision.id),
        toolName: sanitizeText(decision.toolName, TEXT_LIMITS.capability),
        reason: sanitizeText(decision.reason, TEXT_LIMITS.decisionReason),
        expiresAt: decision.expiresAt.toISOString(),
        createdAt: decision.createdAt.toISOString(),
        trust: "untrusted-data",
      })),
      recentTurns: [...recentTurns].reverse().map((turn, index, turns) => ({
        id: boundedIdentifier(turn.id),
        source: turn.source,
        status: turn.status,
        route: turn.route,
        // A self-started turn's message is Core's prompt, not the owner's:
        // its first words say what kind of post it was, the rest is noise.
        userMessage: sanitizeText(
          turn.userMessage,
          turn.source === "CHAT"
            ? TEXT_LIMITS.turnMessage
            : TEXT_LIMITS.selfStartedTurnMessage,
        ),
        finalAnswer: sanitizeText(
          turn.finalAnswer,
          index === turns.length - 1
            ? TEXT_LIMITS.latestTurnAnswer
            : TEXT_LIMITS.turnAnswer,
        ),
        createdAt: turn.createdAt.toISOString(),
        completedAt: turn.completedAt?.toISOString() ?? null,
        trust: "untrusted-data",
      })),
      memory: {
        version: memoryRevision?.version ?? 0,
        hash: createHash("sha256").update(safeMemoryMarkdown).digest("hex"),
        markdown: safeMemoryMarkdown,
      },
      counts,
      omissions: {},
    };
    const memoryBytes = Buffer.byteLength(storedMemory, "utf8");
    const facts = plan
      ? await loadPacketMapFacts({
          plan,
          sokoBotId: input.sokoBotId,
          workspaceId: input.workspaceId,
          scope,
          waitingWhere,
          memoryMarkdown: storedMemory,
          privateAudience: askedByKind !== "OWNER",
          xDms: input.xDms ?? false,
          offered: input.offered,
        })
      : null;
    const fitted = facts
      ? fitPacketToBudget(
          organizePacket(packetWithoutHash, brandBrainProjectId),
          counts,
          memoryBytes,
          (packet) => packetMap(packet, facts),
        )
      : fitPacketToBudget(packetWithoutHash, counts, memoryBytes);

    return {
      packet: fitted.packet,
      byteSize: fitted.byteSize,
      tokenEstimate: Math.ceil(fitted.byteSize / 4),
      counts,
      omissions: fitted.omissions,
    };
  }
}
