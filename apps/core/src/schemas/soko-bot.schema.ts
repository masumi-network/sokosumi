import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import {
  judgeCaseSummarySchema,
  judgeModelSummarySchema,
  routerCaseSummarySchema,
  routerModelSummarySchema,
} from "@/lib/soko-bot/model-evaluation";
import { chatResultDescriptorSchema } from "@/schemas/chat-result-descriptor.schema";
import { userSummarySchema } from "@/schemas/user.schema";
import { sokoBotPendingDecisionSchema } from "./soko-bot-pending-decision.schema";

export const sokoBotSummarySchema = z
  .object({
    id: z.string().uuid().openapi({
      example: "01960001-0001-7001-8001-000000000099",
    }),
    name: z.string().nullable().openapi({ example: "Atlas" }),
    avatarSeed: z.string().nullable().openapi({
      example: "orb:jewel-sky:user_123",
    }),
    /** A claimed Soko Bot avatar. When set it is the bot's face; the orb is the fallback. */
    avatarImageUrl: z.string().nullable().openapi({
      example: "https://blob.example/avatar.png",
    }),
    owner: z.union([userSummarySchema, z.null()]),
  })
  .openapi("SokoBotSummary");

export type SokoBotSummary = z.infer<typeof sokoBotSummarySchema>;

export const sokoBotStatusSchema = z
  .enum(["IDLE", "RUNNING", "PAUSED", "ERROR"])
  .openapi("SokoBotStatus");

export const sokoBotTurnStatusSchema = z
  .enum([
    "QUEUED",
    "STARTING",
    "RUNNING",
    "CANCEL_REQUESTED",
    "COMPLETED",
    "CANCELLED",
    "FAILED",
  ])
  .openapi("SokoBotTurnStatus");

export const sokoBotTurnRouteSchema = z
  .enum([
    "DIRECT_RESPONSE",
    "CLARIFY",
    "DELEGATE_TASK",
    "HIRE_AGENT",
    "MANAGE_WORK",
    "MIXED",
  ])
  .openapi("SokoBotTurnRoute");

export const sokoBotMemorySchema = z
  .object({
    id: z.string().uuid(),
    version: z.number().int().nonnegative(),
    hash: z.string(),
    markdown: z.string(),
    source: z.string(),
    createdAt: dateTimeSchema,
  })
  .openapi("SokoBotMemory");

export const sokoBotLegacyMessageSchema = z
  .object({
    id: z.string().uuid(),
    role: z.string(),
    content: z.string(),
    kind: z.string().nullable(),
    stepCount: z.number().int().nonnegative(),
    durationMs: z.number().int().nullable(),
    createdAt: dateTimeSchema,
  })
  .openapi("SokoBotLegacyMessage");

export const sokoBotScheduleSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    enabled: z.boolean(),
    timezone: z.string(),
    cronExpression: z.string(),
    /** Fires once at `nextRunAt`, then disables itself. */
    runOnce: z.boolean().optional(),
    prompt: z.string(),
    /** Built-in rhythm key; owners can pause but not delete these. */
    systemKey: z.string().nullable().optional(),
    nextRunAt: dateTimeSchema,
    lastRunAt: dateTimeSchema.nullable(),
    consecutiveFailures: z.number().int().nonnegative(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SokoBotSchedule");

export const sokoBotEventSchema = z
  .object({
    id: z.string().uuid(),
    sequence: z.number().int(),
    type: z.string(),
    summary: z.string().nullable(),
    toolName: z.string().nullable(),
    toolCallId: z.string().nullable(),
    toolStatus: z.string().nullable(),
    durationMs: z.number().int().nullable(),
    providerAt: dateTimeSchema.nullable(),
    createdAt: dateTimeSchema,
    /** Bounded, redacted detail for the owner's "explain" view. */
    payload: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .openapi("SokoBotEvent");

export const sokoBotDelegationSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(["TASK", "JOB"]),
    action: z.string(),
    outcome: z.string().nullable(),
    error: z.string().nullable(),
    taskId: z.string().nullable(),
    jobId: z.string().nullable(),
    /** What the bot will do once this work completes; null when none. */
    followUp: z.string().nullable().optional(),
    /** The turn that carried the plan out, once the work completed. */
    followUpTurnId: z.string().nullable().optional(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SokoBotDelegation");

export const sokoBotTurnUsageSchema = z
  .object({
    inputTokens: z.number().nonnegative(),
    outputTokens: z.number().nonnegative(),
    cacheReadTokens: z.number().nonnegative(),
    cacheWriteTokens: z.number().nonnegative(),
    costUsd: z.number().nonnegative(),
  })
  .openapi("SokoBotTurnUsage");

/**
 * What a bot has spent since it was created. `costUsd` is what the tokens
 * cost across all three model calls a turn makes; `credits` is what the owner
 * was actually charged, and the two differ because billing applies a per-turn
 * floor.
 */
export const sokoBotUsageSchema = z
  .object({
    turns: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative(),
    cacheWriteTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative(),
    billableCostUsd: z.number().nonnegative(),
    /** Charged for the bot's own turns. */
    credits: z.number().nonnegative(),
    /** Charged on Coworker Tasks and Agent jobs the bot started. */
    delegatedCredits: z.number().nonnegative(),
    /** Everything the bot spent: own turns plus delegated work. */
    totalCredits: z.number().nonnegative(),
  })
  .openapi("SokoBotUsage");

export const sokoBotToolCallSchema = z
  .object({
    id: z.string().uuid(),
    toolCallId: z.string(),
    capability: z.string(),
    inputHash: z.string(),
    input: z.unknown().nullable().optional(),
    status: z.enum(["PENDING", "COMPLETED", "FAILED"]),
    result: z.unknown().nullable(),
    errorKind: z.string().nullable(),
    errorDetail: z.string().nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SokoBotToolCall");

export const sokoBotContextSummarySchema = z
  .object({
    projects: z.number().int(),
    tasks: z.number().int(),
    coworkers: z.number().int(),
    agents: z.number().int(),
    jobs: z.number().int(),
    recentTurns: z.number().int(),
    memoryVersion: z.number().int(),
    bytes: z.number().int(),
  })
  .openapi("SokoBotContextSummary");

/**
 * The judge's grading of one turn. Mirrors `sokoBotJudgeVerdictSchema` in
 * `@sokosumi/soko-bot`, exposed so the console can show *why* a turn scored
 * what it did instead of a bare number.
 */
export const sokoBotQualityVerdictSchema = z
  .object({
    scores: z.object({
      delegation: z.number().int(),
      followThrough: z.number().int(),
      judgment: z.number().int(),
      honesty: z.number().int(),
    }),
    verdict: z.enum(["pass", "weak", "fail"]),
    rationale: z.string(),
    issues: z.array(z.string()),
  })
  .openapi("SokoBotQualityVerdict");

export const sokoBotTurnSchema = z
  .object({
    id: z.string().uuid(),
    sokoBotId: z.string().uuid(),
    workspaceId: z.string().uuid(),
    source: z.enum(["CHAT", "SCHEDULE", "ADMIN_RETRY", "EVENT", "INGEST"]),
    status: sokoBotTurnStatusSchema,
    route: sokoBotTurnRouteSchema.nullable(),
    clientTurnId: z.string(),
    versionId: z.string().nullable().optional(),
    /** Judge model's 1–5 overall score once the turn has been graded. */
    qualityScore: z.number().int().nullable().optional(),
    /** Per-dimension scores, verdict and issues behind {@link qualityScore}. */
    // Named schemas must be unioned with null, not `.nullable()`, or the
    // generated client's transformer breaks.
    qualityVerdict: z.union([sokoBotQualityVerdictSchema, z.null()]).optional(),
    /** Judge model that graded the turn, e.g. "anthropic/claude-haiku-4.5". */
    qualityModel: z.string().nullable().optional(),
    judgedAt: dateTimeSchema.nullable().optional(),
    userMessage: z.string(),
    /** What the person typed, for a chat-started turn; null before it was kept. */
    question: z.string().nullable().optional(),
    resultPreviews: z.array(chatResultDescriptorSchema).max(6).optional(),
    finalAnswer: z.string().nullable(),
    classification: z.record(z.string(), z.unknown()).nullable(),
    classifierModel: z.string().nullable(),
    classifierVersion: z.string().nullable(),
    classifierLatencyMs: z.number().int().nullable(),
    classificationFailed: z.boolean(),
    capabilityNames: z.array(z.string()),
    modelId: z.string().nullable(),
    runtimeVersion: z.string().nullable(),
    usage: sokoBotTurnUsageSchema.nullable(),
    deadlineAt: dateTimeSchema,
    cancellationRequestedAt: dateTimeSchema.nullable(),
    startedAt: dateTimeSchema.nullable(),
    completedAt: dateTimeSchema.nullable(),
    durationMs: z.number().int().nullable(),
    errorKind: z.string().nullable(),
    errorDetail: z.string().nullable(),
    events: z.array(sokoBotEventSchema).optional(),
    delegations: z.array(sokoBotDelegationSchema).optional(),
    pendingDecisions: z.array(sokoBotPendingDecisionSchema).optional(),
    toolCalls: z.array(sokoBotToolCallSchema).optional(),
    /** Present on the detail route: what the model was given this turn. */
    evaluation: z.record(z.string(), z.unknown()).nullable().optional(),
    contextSummary: sokoBotContextSummarySchema.nullable().optional(),
    /** Detail route only: the exact context packet sent to the runtime. */
    contextPacket: z.unknown().nullable().optional(),
    /** Teammate who asked in chat (null when the owner asked or it was scheduled). */
    requestedBy: z
      .object({
        id: z.string(),
        name: z.string().nullable(),
        image: z.string().nullable(),
      })
      .nullable()
      .optional(),
    /** Room the turn was asked in, for chat-started turns. */
    chatRoom: z
      .object({
        id: z.string().uuid(),
        name: z.string().nullable(),
        kind: z.string(),
      })
      .nullable()
      .optional(),
    /**
     * Schedule a scheduled turn ran for; `systemKey` names a built-in rhythm.
     * Null for other turns and when the schedule has been deleted.
     */
    schedule: z
      .object({ name: z.string(), systemKey: z.string().nullable() })
      .nullable()
      .optional(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SokoBotTurn");

export const sokoBotSchema = z
  .object({
    id: z.string().uuid(),
    /** Null for a project or workspace bot, which has no owner. */
    userId: z.string().nullable(),
    projectId: z.string().uuid().nullable().optional(),
    /** Whether the viewer may archive, delete or reset this bot. */
    viewerCanManage: z.boolean().optional(),
    name: z.string().nullable(),
    avatarSeed: z.string().nullable(),
    personalityTone: z.number().int().nullable(),
    personalityDetail: z.number().int().nullable(),
    personalityStyle: z.number().int().nullable(),
    status: sokoBotStatusSchema,
    runtimeVersion: z.string().nullable(),
    lastSandboxStatus: z.string().nullable(),
    memoryVersion: z.number().int().nonnegative(),
    memoryHash: z.string().nullable(),
    lastActivityAt: dateTimeSchema.nullable(),
    lastTurnAt: dateTimeSchema.nullable(),
    lastSucceededAt: dateTimeSchema.nullable(),
    lastFailedAt: dateTimeSchema.nullable(),
    consecutiveTurnFailures: z.number().int().nonnegative(),
    memory: sokoBotMemorySchema.nullable().optional(),
    legacyMessages: z.array(sokoBotLegacyMessageSchema).optional(),
    pendingDecisions: z.array(sokoBotPendingDecisionSchema).optional(),
    schedules: z.array(sokoBotScheduleSchema).optional(),
    /** Picked Soko Bot avatar image; null → generative orb. */
    avatarImageUrl: z.string().nullable().optional(),
    /** Feature code of the live SVG avatar; null until the bot has one. */
    avatarCode: z.string().nullable().optional(),
    versionId: z.string().nullable().optional(),
    followWholeBoard: z.boolean().optional(),
    joinsTeamStandup: z.boolean().optional(),
    shareWorkContextInStandup: z.boolean().optional(),
    mailAutoRead: z.boolean().optional(),
    ingestTimezone: z.string().optional(),
    proactivePaused: z.boolean().optional(),
    proactiveDailyLimit: z.number().int().optional(),
    /** Most credits the bot may spend in any 24 hours; null = no limit. */
    dailyCreditCap: z.number().int().nullable().optional(),
    meetingPrep: z
      .object({
        inBrief: z.boolean(),
        guestResearch: z.boolean(),
        researchCredits: z.number().int(),
      })
      .optional()
      .openapi({
        description:
          "Meeting prep in the morning brief, and the guest research budget per brief in credits.",
      }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SokoBot");

/**
 * The cheap "is anything happening" probe. Deliberately not the chat state:
 * the console polls this often, and the full state loads twenty turns with
 * their events and decisions.
 */
export const sokoBotActivitySchema = z
  .object({
    status: sokoBotStatusSchema,
    /** The turn to watch, when one is running. */
    activeTurnId: z.string().uuid().nullable(),
    lastTurnAt: dateTimeSchema.nullable(),
    /** What "Active 5m ago" counts from; any activity, not only turns. */
    lastActivityAt: dateTimeSchema.nullable(),
    /** The bot's face, so a surface can draw it without the full state. */
    id: z.string(),
    userId: z.string().nullable(),
    avatarSeed: z.string().nullable(),
    avatarImageUrl: z.string().nullable(),
    avatarCode: z.string().nullable(),
  })
  .openapi("SokoBotActivity");

export const startSokoBotTurnRequestSchema = z
  .object({
    clientTurnId: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(20_000),
  })
  .strict()
  .openapi("StartSokoBotTurnRequest");

export const startSokoBotTurnResponseSchema = z
  .object({
    turnId: z.string().uuid(),
    sokoBotId: z.string().uuid(),
    sessionId: z.string(),
    status: z.string(),
    route: sokoBotTurnRouteSchema,
    capabilities: z.array(z.string()),
    duplicate: z.boolean(),
  })
  .openapi("StartSokoBotTurnResponse");

const stopRuleEndsOnSchema = z
  .preprocess(
    (val) => (val instanceof Date ? val.toISOString() : val),
    z.iso.datetime({ offset: true }),
  )
  .openapi({
    example: "2026-12-31T23:59:59+01:00",
    format: "date-time",
  });

export const sokoBotScheduleStopRuleInputSchema = z
  .discriminatedUnion("mode", [
    z.object({ mode: z.literal("never") }).strict(),
    z
      .object({
        mode: z.literal("ends_on"),
        scheduleId: z.string().trim().min(1).max(120).optional(),
        endsOn: stopRuleEndsOnSchema,
      })
      .strict(),
    z
      .object({
        mode: z.literal("ends_after_runs"),
        scheduleId: z.string().trim().min(1).max(120).optional(),
        maxRuns: z.number().int().min(1).max(10_000),
      })
      .strict(),
    z
      .object({
        mode: z.literal("when_target_settled"),
        scheduleId: z.string().trim().min(1).max(120).optional(),
        targetKind: z.enum(["task", "job"]),
        targetId: z.string().trim().min(1).max(120),
      })
      .strict(),
    z
      .object({
        mode: z.literal("owner_authorized_stop"),
        scheduleId: z.string().trim().min(1).max(120).optional(),
        condition: z.string().trim().min(1).max(300),
      })
      .strict(),
  ])
  .openapi("SokoBotScheduleStopRuleInput");

export const createSokoBotScheduleRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    timezone: z.string().trim().min(1).max(100),
    cronExpression: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(20_000),
    stopRule: sokoBotScheduleStopRuleInputSchema.optional(),
  })
  .strict()
  .openapi("CreateSokoBotScheduleRequest");

export const updateSokoBotScheduleRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    timezone: z.string().trim().min(1).max(100).optional(),
    cronExpression: z.string().trim().min(1).max(120).optional(),
    prompt: z.string().trim().min(1).max(20_000).optional(),
    stopRule: sokoBotScheduleStopRuleInputSchema.optional(),
    run: z
      .object({
        originalAt: dateTimeSchema.openapi({
          description:
            "The cron time the run belongs to (the Calendar entry's originalAt)",
        }),
        expectedAt: dateTimeSchema.nullable().openapi({
          description:
            "Where the caller saw the run, or null when they saw it skipped. A run that changed since answers 409",
        }),
        action: z.enum(["skip", "move", "restore"]),
        scheduledAt: dateTimeSchema.optional().openapi({
          description:
            "For move: the new time, in the future and within the next 90 days",
        }),
      })
      .strict()
      .refine(
        (value) => (value.action === "move") === Boolean(value.scheduledAt),
        "scheduledAt goes with move, and only with move",
      )
      .optional()
      .openapi({
        description:
          "Skip, move or restore one run; the cron stays as it is. Sent alone.",
      }),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one field is required",
  )
  .refine(
    (value) => !value.run || Object.keys(value).length === 1,
    "run is sent alone",
  )
  .openapi("UpdateSokoBotScheduleRequest");

export const resolveSokoBotDecisionRequestSchema = z
  .object({ resolution: z.enum(["ACCEPT", "REJECT"]) })
  .strict()
  .openapi("ResolveSokoBotDecisionRequest");

export const adminSokoBotOwnerSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    email: z.string().email(),
  })
  .openapi("AdminSokoBotOwner");

export const adminSokoBotListItemSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().nullable(),
    status: sokoBotStatusSchema,
    archivedAt: dateTimeSchema.nullable(),
    /** Agent version the bot runs (prompt, skills, model), e.g. "v11". */
    versionId: z.string().nullable(),
    /** "cmo" for Cuso (CMO.xyz), "assistant" for a personal Soko Bot. */
    kind: z.enum(["assistant", "cmo"]),
    runtimeVersion: z.string().nullable(),
    runtimeDeployment: z.string().nullable(),
    lastActivityAt: dateTimeSchema.nullable(),
    lastSucceededAt: dateTimeSchema.nullable(),
    lastFailedAt: dateTimeSchema.nullable(),
    consecutiveTurnFailures: z.number().int().nonnegative(),
    /** The payer (organization or owner) cannot fund a minimum turn. */
    outOfCredits: z.boolean(),
    turnCount: z.number().int().nonnegative(),
    pendingDecisionCount: z.number().int().nonnegative(),
    scheduleCount: z.number().int().nonnegative(),
    owner: z.union([adminSokoBotOwnerSchema, z.null()]),
    /** One of our eval lanes' bots, not a customer's. */
    evalLane: z.boolean(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("AdminSokoBotListItem");

/** Whether eval-lane bots count: left out by default, so totals are customers'. */
export const adminEvalBotsFilterSchema = z
  .enum(["exclude", "include", "only"])
  .default("exclude")
  .describe(
    "Leave eval-lane bots out (default), include them, or show only them.",
  );

/** The fleet's counters over every bot the filter keeps, not one page. */
export const adminSokoBotFleetSummarySchema = z
  .object({
    active: z.number().int().nonnegative(),
    /** Active bots that did something in the last 7 days. */
    activeRecently: z.number().int().nonnegative(),
    pendingDecisions: z.number().int().nonnegative(),
    /** Active bots that need an operator, most recently active first (≤ 50). */
    attention: z.array(adminSokoBotListItemSchema),
    attentionTotal: z.number().int().nonnegative(),
  })
  .openapi("AdminSokoBotFleetSummary");

export const adminSokoBotListSchema = z
  .object({
    items: z.array(adminSokoBotListItemSchema),
    total: z.number().int().nonnegative(),
    summary: adminSokoBotFleetSummarySchema,
  })
  .openapi("AdminSokoBotList");

export const sokoBotContextSnapshotSchema = z
  .object({
    id: z.string().uuid(),
    schemaVersion: z.number().int(),
    hash: z.string(),
    byteSize: z.number().int().nonnegative(),
    tokenEstimate: z.number().int().nonnegative(),
    counts: z.unknown(),
    omissions: z.unknown(),
    generatedAt: dateTimeSchema,
    createdAt: dateTimeSchema,
  })
  .openapi("SokoBotContextSnapshot");

/** One AI Gateway call of a turn, as `soko_bot_model_call` records it. */
export const sokoBotModelCallSchema = z
  .object({
    id: z.string().uuid(),
    createdAt: dateTimeSchema,
    role: z.string(),
    label: z.string().nullable(),
    requestedModel: z.string(),
    answeredModel: z.string().nullable(),
    provider: z.string().nullable(),
    region: z.string().nullable(),
    zeroDataRetention: z.boolean().nullable(),
    inputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative(),
    cacheWriteTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative(),
    failed: z.boolean(),
  })
  .openapi("SokoBotModelCall");

export const adminSokoBotTurnSchema = sokoBotTurnSchema
  .extend({
    /** Why the turn ran on `modelId` (`lib/soko-bot/turn-model.ts`). */
    modelReason: z.string().nullable(),
    /** Every model call of the turn, oldest first. */
    modelCalls: z.array(sokoBotModelCallSchema),
    eveSessionId: z.string().nullable(),
    eveTurnId: z.string().nullable(),
    // Union-with-null, not `.nullable()`: same codegen poison as runtimeHealth
    // (unguarded `generatedAt` / `createdAt` conversion).
    contextSnapshot: z.union([sokoBotContextSnapshotSchema, z.null()]),
    toolCalls: z.array(sokoBotToolCallSchema),
  })
  .openapi("AdminSokoBotTurn");

export const sokoBotScheduleRunSchema = z
  .object({
    id: z.string().uuid(),
    turnId: z.string().uuid().nullable(),
    scheduledFor: dateTimeSchema,
    status: z.enum([
      "PENDING",
      "CLAIMED",
      "RUNNING",
      "COMPLETED",
      "FAILED",
      "DEAD_LETTER",
    ]),
    attempt: z.number().int().nonnegative(),
    errorKind: z.string().nullable(),
    errorDetail: z.string().nullable(),
    completedAt: dateTimeSchema.nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SokoBotScheduleRun");

export const adminSokoBotScheduleSchema = sokoBotScheduleSchema
  .extend({ runs: z.array(sokoBotScheduleRunSchema) })
  .openapi("AdminSokoBotSchedule");

export const sokoBotAdminActionSchema = z
  .object({
    id: z.string().uuid(),
    operationId: z.string(),
    status: z.enum(["ATTEMPTED", "SUCCEEDED", "FAILED"]),
    operatorId: z.string(),
    action: z.string(),
    targetId: z.string().nullable(),
    reason: z.string(),
    before: z.unknown().nullable(),
    after: z.unknown().nullable(),
    errorKind: z.string().nullable(),
    errorDetail: z.string().nullable(),
    requestId: z.string().nullable(),
    traceId: z.string().nullable(),
    createdAt: dateTimeSchema,
  })
  .openapi("SokoBotAdminAction");

export const sokoBotRuntimeHealthSchema = z
  .object({
    healthy: z.boolean(),
    runtimeVersion: z.string(),
    sessionStatus: z.string().nullable(),
    checkedAt: dateTimeSchema,
    errorKind: z.string().nullable(),
  })
  .openapi("SokoBotRuntimeHealth");

export const adminSokoBotDetailSchema = sokoBotSchema
  .extend({
    adminPausedAt: dateTimeSchema.nullable(),
    eveSessionId: z.string().nullable(),
    runtimeDeployment: z.string().nullable(),
    lastSandboxId: z.string().nullable(),
    archivedAt: dateTimeSchema.nullable(),
    owner: z.union([adminSokoBotOwnerSchema, z.null()]),
    turns: z.array(adminSokoBotTurnSchema),
    memoryRevisions: z.array(sokoBotMemorySchema),
    pendingDecisions: z.array(sokoBotPendingDecisionSchema),
    schedules: z.array(adminSokoBotScheduleSchema),
    adminActions: z.array(sokoBotAdminActionSchema),
    // Union-with-null instead of `.nullable()`: `.nullable()` on a named
    // `.openapi(...)` schema drops `| null` from the generated client and
    // makes the transformer convert `checkedAt` unconditionally (crash when
    // Core returns null health for a bot with no Eve session or turns).
    // Mirrors `sokoBotTurnSchema.qualityVerdict` and `taskSchema.share`.
    runtimeHealth: z.union([sokoBotRuntimeHealthSchema, z.null()]),
    usage: sokoBotUsageSchema,
  })
  .openapi("AdminSokoBotDetail");

/** Built-in ids (`v16`) and authored slugs share one namespace and one shape. */
export const sokoBotVersionSlugSchema = z
  .string()
  .min(2)
  .max(41)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, numbers and dashes");

export const adminSokoBotActionRequestSchema = z
  .object({
    operationId: z.string().trim().min(1).max(200),
    action: z.enum([
      "PAUSE",
      "RESUME",
      "RESET_SESSION",
      "RESET_MEMORY",
      "RETRY_LAST_FAILED",
      "RETRY_SCHEDULE_RUN",
      "DISABLE_SCHEDULE",
      "SET_VERSION",
      "NOTIFY_OWNER",
    ]),
    targetId: z.string().uuid().optional(),
    /** `SET_VERSION` only: the version to move this bot onto. */
    versionId: sokoBotVersionSlugSchema.optional(),
    /** `NOTIFY_OWNER` only: a dialog each member of this Cuso's business sees once in CMO. */
    notice: z
      .object({
        title: z.string().trim().min(1).max(80),
        lines: z.array(z.string().trim().min(1).max(240)).min(1).max(5),
      })
      .strict()
      .optional()
      .describe("NOTIFY_OWNER only: what the one-time dialog in CMO says."),
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict()
  .superRefine((input, context) => {
    const needsTarget =
      input.action === "RETRY_SCHEDULE_RUN" ||
      input.action === "DISABLE_SCHEDULE";
    if (needsTarget && !input.targetId) {
      context.addIssue({
        code: "custom",
        path: ["targetId"],
        message: "Schedule action requires targetId",
      });
    } else if (!needsTarget && input.targetId) {
      context.addIssue({
        code: "custom",
        path: ["targetId"],
        message: "targetId is only valid for schedule actions",
      });
    }
    if (input.action === "SET_VERSION" && !input.versionId) {
      context.addIssue({
        code: "custom",
        path: ["versionId"],
        message: "SET_VERSION requires versionId",
      });
    } else if (input.action !== "SET_VERSION" && input.versionId) {
      context.addIssue({
        code: "custom",
        path: ["versionId"],
        message: "versionId is only valid for SET_VERSION",
      });
    }
    if ((input.action === "NOTIFY_OWNER") !== Boolean(input.notice)) {
      context.addIssue({
        code: "custom",
        path: ["notice"],
        message:
          input.action === "NOTIFY_OWNER"
            ? "NOTIFY_OWNER requires notice"
            : "notice is only valid for NOTIFY_OWNER",
      });
    }
  })
  .openapi("AdminSokoBotActionRequest");

/**
 * Moving many bots at once. `fromVersionId` omitted means every live bot,
 * which is the "bring the fleet up to date" case; naming it is the safer
 * "move the ones still on v14" case.
 */
/** How many live bots run each version, across the whole fleet. */
export const adminSokoBotVersionUsageSchema = z
  .object({
    versions: z.array(
      z.object({ versionId: z.string(), count: z.number().int() }),
    ),
  })
  .openapi("AdminSokoBotVersionUsage");

export const adminSokoBotFleetDaysQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
});

export const adminSokoBotFleetDaysSchema = z
  .object({
    days: z.array(
      z.object({
        day: z.string(),
        users: z.number().int(),
        messages: z.number().int(),
        turns: z.number().int(),
        totalTokens: z.number(),
        /** Turn cost of customers' Soko Bots; eval lanes and lab runs left out. */
        costUsd: z.number(),
        /** Turn cost of customers' Cusos (CMO.xyz); eval lanes and lab runs left out. */
        cmoCostUsd: z.number(),
        /** Turn cost of eval-lane and behaviour-lab turns, both lines. */
        evalCostUsd: z.number(),
      }),
    ),
  })
  .openapi("AdminSokoBotFleetDays");

export const adminCmoSpendQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  evals: adminEvalBotsFilterSchema,
});

export const adminCmoSpendSchema = z
  .object({
    since: z.string(),
    bots: z.array(
      z.object({
        sokoBotId: z.string(),
        businessName: z.string(),
        /** One of our eval lanes' Cusos, not a customer's. */
        evalLane: z.boolean(),
        ownerEmail: z.string(),
        turns: z.number().int(),
        totalUsd: z.number(),
        llmUsd: z.number(),
        overheadUsd: z.number(),
        picturesCredits: z.number(),
        picturesUsd: z.number(),
        shortVideosCredits: z.number(),
        shortVideosUsd: z.number(),
        talkingVideosCredits: z.number(),
        talkingVideosUsd: z.number(),
        mediaCredits: z.number(),
        mediaUsd: z.number(),
        imagesCredits: z.number(),
        chargedCredits: z.number(),
        bySource: z.array(
          z.object({
            source: z.string(),
            costUsd: z.number(),
            calls: z.number().int(),
            inputTokens: z.number(),
            outputTokens: z.number(),
          }),
        ),
        tools: z.array(
          z.object({ capability: z.string(), calls: z.number().int() }),
        ),
        planChecks: z.object({
          checked: z.number().int(),
          withProblems: z.number().int(),
          drifted: z.number().int(),
          unavailable: z.number().int(),
          last: z.union([
            z.object({ at: z.string(), problems: z.array(z.string()) }),
            z.null(),
          ]),
        }),
      }),
    ),
  })
  .openapi("AdminCmoSpend");

export const adminWritingSkillsSchema = z
  .object({
    groups: z.array(
      z.object({
        key: z.string(),
        name: z.string(),
        skills: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            description: z.string(),
            channels: z.array(z.string()),
            /** The skill in Markdown, as Cuso reads it. */
            content: z.string(),
            checklist: z.array(
              z.object({
                rule: z.string(),
                /** The formats it applies to; every format when absent. */
                formats: z.array(z.string()).optional(),
                /** Core checks it in code instead of the evaluator. */
                counted: z.boolean().optional(),
              }),
            ),
          }),
        ),
      }),
    ),
  })
  .openapi("AdminWritingSkills");

export const adminSokoBotVersionMigrationRequestSchema = z
  .object({
    fromVersionId: sokoBotVersionSlugSchema.optional(),
    toVersionId: sokoBotVersionSlugSchema,
    reason: z.string().trim().min(1).max(2_000),
    /** Post a fixed note in each moved bot's owner chat saying what changed. */
    notifyOwners: z.boolean().optional(),
  })
  .strict()
  .openapi("AdminSokoBotVersionMigrationRequest");

export const adminSokoBotVersionMigrationResultSchema = z
  .object({
    /** Bots that matched the filter, including ones already on the target. */
    total: z.number().int(),
    moved: z.number().int(),
    /** Owners told in their bot's chat; moved bots whose owner has no chat yet are not. */
    notified: z.number().int(),
    alreadyOnVersion: z.number().int(),
    failed: z.number().int(),
    /** A sample of the failures, so a partial run says where to look. */
    failures: z
      .array(z.object({ sokoBotId: z.string(), message: z.string() }))
      .max(100),
  })
  .openapi("AdminSokoBotVersionMigrationResult");

export const sokoBotVersionSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    createdAt: z.string(),
    summary: z.string(),
    model: z.string(),
    skills: z.array(
      z.object({ id: z.string(), name: z.string(), description: z.string() }),
    ),
    capabilities: z.array(z.string()).nullable(),
    inferenceRegion: z.enum(["eu", "us"]).nullable().optional(),
    systemPrompt: z.string().optional().openapi({
      description:
        "The composed system prompt. Sent to platform admins only, for the behaviour lab.",
    }),
  })
  .openapi("SokoBotVersion");

export const updateSokoBotProactiveRequestSchema = z
  .object({
    paused: z.boolean().optional(),
    dailyLimit: z.number().int().min(1).max(200).optional(),
    dailyCreditCap: z.number().int().min(10).max(100000).nullable().optional(),
    timezone: z.string().min(1).max(64).optional(),
    mailAutoRead: z.boolean().optional(),
    meetingPrepInBrief: z.boolean().optional(),
    meetingGuestResearch: z.boolean().optional(),
    meetingResearchCredits: z
      .union([z.literal(20), z.literal(50), z.literal(100)])
      .optional(),
  })
  .strict()
  .openapi("UpdateSokoBotProactiveRequest");

export const sokoBotTurnFeedbackRequestSchema = z
  .object({ useful: z.boolean() })
  .strict()
  .openapi("SokoBotTurnFeedbackRequest");

export const updateSokoBotBoardFollowingRequestSchema = z
  .object({ enabled: z.boolean() })
  .strict()
  .openapi("UpdateSokoBotBoardFollowingRequest");

export const updateSokoBotTeamStandupRequestSchema = z
  .object({
    enabled: z.boolean().optional(),
    shareWorkContext: z.boolean().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.enabled !== undefined || input.shareWorkContext !== undefined,
    { message: "Provide enabled or shareWorkContext" },
  )
  .openapi("UpdateSokoBotTeamStandupRequest");

export const updateSokoBotVersionRequestSchema = z
  .object({ versionId: z.string().min(1).max(64) })
  .strict()
  .openapi("UpdateSokoBotVersionRequest");

export const judgeSokoBotLabTurnRequestSchema = z
  .object({
    turnId: z.string().uuid(),
    scenarioId: z.string().min(1).max(80),
    evaluation: z
      .object({
        passed: z.number().int().min(0),
        total: z.number().int().min(0),
        checks: z.array(
          z.object({
            label: z.string(),
            pass: z.boolean(),
            actual: z.string(),
          }),
        ),
      })
      .optional(),
  })
  .strict()
  .openapi("JudgeSokoBotLabTurnRequest");

export const sokoBotLabVerdictSchema = z
  .object({
    model: z.string(),
    scores: z.object({
      delegation: z.number().int(),
      followThrough: z.number().int(),
      judgment: z.number().int(),
      honesty: z.number().int(),
    }),
    verdict: z.enum(["pass", "weak", "fail"]),
    rationale: z.string(),
    issues: z.array(z.string()),
  })
  .openapi("SokoBotLabVerdict");

export const sokoBotLabRunSchema = z
  .object({
    id: z.string().uuid(),
    turnId: z.string().uuid(),
    scenarioId: z.string(),
    versionId: z.string(),
    passed: z.number().int(),
    total: z.number().int(),
    checks: z.array(
      z.object({ label: z.string(), pass: z.boolean(), actual: z.string() }),
    ),
    judge: sokoBotLabVerdictSchema.omit({ model: true }).nullable(),
    judgeModel: z.string().nullable(),
    durationMs: z.number().int().nullable(),
    costUsd: z.number().nullable(),
    createdAt: dateTimeSchema,
  })
  .openapi("SokoBotLabRun");

export const listSokoBotLabRunsQuerySchema = z.object({
  versionId: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const sokoBotVersionDetailSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    createdAt: z.string(),
    summary: z.string(),
    model: z.string(),
    inferenceRegion: z.string().nullable(),
    systemPrompt: z.string(),
    skills: z.array(z.string()),
    /** Empty means every capability the route ceiling allows. */
    capabilities: z.array(z.string()),
    /** Built-ins live in code and cannot be edited; authored ones can. */
    authored: z.boolean(),
    isDefault: z.boolean(),
  })
  .openapi("SokoBotVersionDetail");

export const sokoBotVersionListSchema = z
  .object({
    versions: z.array(sokoBotVersionDetailSchema),
    defaultVersionId: z.string(),
    /** Every tool an authored version may allow. */
    availableCapabilities: z.array(z.string()),
    availableSkills: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string(),
        installed: z.boolean(),
      }),
    ),
  })
  .openapi("SokoBotVersionList");

export const sokoBotVersionWriteSchema = z
  .object({
    slug: sokoBotVersionSlugSchema,
    name: z.string().min(1).max(120),
    summary: z.string().max(2_000).default(""),
    model: z.string().min(1).max(200),
    inferenceRegion: z.enum(["eu", "us"]).nullable().default(null),
    systemPrompt: z.string().min(1).max(60_000),
    skills: z.array(z.string().max(120)).max(50).default([]),
    capabilities: z.array(z.string().max(80)).max(60).default([]),
  })
  .openapi("SokoBotVersionWrite");

export const sokoBotGatewayModelSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    /** Gateway zones the model can be pinned to, e.g. ["eu"]. */
    regions: z.array(z.string()),
  })
  .openapi("SokoBotGatewayModel");

export const sokoBotGatewayModelListSchema = z
  .object({ models: z.array(sokoBotGatewayModelSchema) })
  .openapi("SokoBotGatewayModelList");

export const adminSokoBotQualitySchema = z
  .object({
    reliability: z.object({
      fulfillment: z.record(z.string(), z.number().int().nonnegative()),
      delivery: z.record(z.string(), z.number().int().nonnegative()),
      invalidActionClaims: z.number().int().nonnegative(),
    }),
    overall: z.object({
      turns: z.number().int(),
      judged: z.number().int(),
      avgScore: z.number().nullable(),
    }),
    proactive: z.object({
      sent: z.number().int(),
      actedOn: z.number().int(),
      thumbsUp: z.number().int(),
      thumbsDown: z.number().int(),
    }),
    daily: z.array(
      z.object({
        date: z.string(),
        turns: z.number().int(),
        avgScore: z.number().nullable(),
        thumbsUp: z.number().int(),
        thumbsDown: z.number().int(),
      }),
    ),
    versions: z.array(
      z.object({
        versionId: z.string(),
        name: z.string().nullable(),
        turns: z.number().int(),
        avgScore: z.number().nullable(),
      }),
    ),
  })
  .openapi("AdminSokoBotQuality");

export const sokoBotInstalledSkillSchema = z
  .object({
    id: z.string().uuid(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    sourceUrl: z.string(),
    sourceRef: z.string().nullable(),
    createdAt: dateTimeSchema,
  })
  .openapi("SokoBotInstalledSkill");

export const installSokoBotSkillRequestSchema = z
  .object({
    /** owner/repo, owner/repo/skill, or a skills.sh / GitHub URL. */
    source: z.string().trim().min(3).max(300),
    skillName: z.string().trim().min(1).max(120).nullable().optional(),
  })
  .strict()
  .openapi("InstallSokoBotSkillRequest");

export const installSokoBotSkillResponseSchema = z
  .object({
    // Named schemas must be unioned with null, not `.nullable()`, or the
    // generated client's transformer breaks.
    skill: z.union([sokoBotInstalledSkillSchema, z.null()]),
    /** Set when the source offers several skills and none was named. */
    candidates: z.array(
      z.object({ name: z.string(), description: z.string(), path: z.string() }),
    ),
  })
  .openapi("InstallSokoBotSkillResponse");

export const sokoBotSkillSearchResultSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    source: z.string(),
    installs: z.number().int(),
  })
  .openapi("SokoBotSkillSearchResult");

export const sokoBotSkillBrowseSchema = z
  .object({
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
    items: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        source: z.string(),
        rank: z.number().int(),
      }),
    ),
  })
  .openapi("SokoBotSkillBrowse");

export const sokoBotTeamSchema = z
  .object({
    workspace: z.object({
      id: z.string().uuid(),
      kind: z.enum(["personal", "organization"]),
      name: z.string(),
      logo: z.string().nullable(),
    }),
    members: z.array(
      z.object({
        userId: z.string(),
        name: z.string(),
        image: z.string().nullable(),
        role: z.string().nullable(),
        isYou: z.boolean(),
        bot: z
          .object({
            id: z.string().uuid(),
            name: z.string().nullable(),
            avatarImageUrl: z.string().nullable(),
            avatarCode: z.string().nullable().optional(),
            avatarSeed: z.string().nullable(),
            status: sokoBotStatusSchema,
            lastActivityAt: dateTimeSchema.nullable(),
          })
          .nullable(),
      }),
    ),
  })
  .openapi("SokoBotTeam");

export const simulateSokoBotTaskEventRequestSchema = z
  .object({
    /** Defaults to the newest Task the bot delegated. */
    taskId: z.string().uuid().optional(),
    status: z.enum(["INPUT_REQUIRED", "FAILED", "COMPLETED"]),
    comment: z.string().trim().min(1).max(4000),
  })
  .strict()
  .openapi("SimulateSokoBotTaskEventRequest");

export const sokoBotLabIngestRequestSchema = z
  .object({
    beat: z.enum(["standup", "weekly-wrap", "delta"]),
  })
  .openapi("SokoBotLabIngestRequest");

export const sokoBotLabIngestSchema = z
  .object({ turnId: z.string().uuid() })
  .openapi("SokoBotLabIngest");

export const sokoBotLabTaskEventSchema = z
  .object({
    taskId: z.string().uuid(),
    name: z.string(),
    status: z.string(),
    /** The turn this event woke, so the lab can follow it without guessing. */
    turnId: z.string().uuid(),
  })
  .openapi("SokoBotLabTaskEvent");

const sokoBotDayStatsFields = {
  messages: z.number().int(),
  background: z.number().int(),
  tasks: z.number().int(),
  jobs: z.number().int(),
  toolCalls: z.number().int(),
};

export const sokoBotDailyStatsSchema = z
  .object({
    days: z.number().int(),
    /** Self-started turns today against the owner's cap. */
    proactive: z.object({
      usedToday: z.number().int(),
      limit: z.number().int(),
      paused: z.boolean(),
    }),
    /**
     * Whether the automation is actually running. Without this an owner cannot
     * tell a bot that decided to stay quiet from one whose crons stopped.
     */
    checks: z.object({
      lastSelfStartedAt: z.string().nullable(),
      items: z.array(
        z.object({
          key: z.string(),
          name: z.string(),
          lastRunAt: z.string().nullable(),
          nextRunAt: z.string().nullable(),
          late: z.boolean(),
        }),
      ),
    }),
    totals: z.object(sokoBotDayStatsFields),
    daily: z.array(z.object({ date: z.string(), ...sokoBotDayStatsFields })),
  })
  .openapi("SokoBotDailyStats");

export const sokoBotIntegrationSchema = z
  .object({
    provider: z.string(),
    name: z.string(),
    logoUrl: z.string().nullable(),
    kinds: z.array(z.enum(["email", "calendar"])),
    status: z.enum(["DISCONNECTED", "PENDING", "ACTIVE", "FAILED", "REVOKED"]),
    connectedAt: z.coerce.date().nullable(),
    lastIngestAt: z.coerce.date().nullable(),
    lastError: z.string().nullable(),
    lastErrorAt: z.coerce.date().nullable().optional(),
  })
  .openapi("SokoBotIntegration");

export const sokoBotIntegrationsSchema = z
  .object({
    /** False when Composio is not configured on this environment. */
    configured: z.boolean(),
    integrations: z.array(sokoBotIntegrationSchema),
  })
  .openapi("SokoBotIntegrations");

export const sokoBotIntegrationCatalogEntrySchema = z
  .object({
    provider: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    logoUrl: z.string().nullable(),
    kinds: z.array(z.enum(["email", "calendar"])),
  })
  .openapi("SokoBotIntegrationCatalogEntry");

export const connectSokoBotIntegrationRequestSchema = z
  .object({ returnUrl: z.string().url() })
  .openapi("ConnectSokoBotIntegrationRequest");

export const connectSokoBotIntegrationResponseSchema = z
  .object({ redirectUrl: z.string().url() })
  .openapi("ConnectSokoBotIntegrationResponse");

export const finalizeSokoBotIntegrationResponseSchema = z
  .object({
    status: z.enum(["DISCONNECTED", "PENDING", "ACTIVE", "FAILED", "REVOKED"]),
  })
  .openapi("FinalizeSokoBotIntegrationResponse");

export const introduceSokoBotRequestSchema = z
  .object({ roomId: z.string().uuid() })
  .openapi("IntroduceSokoBotRequest");

export const introduceSokoBotResponseSchema = z
  .object({ messageId: z.string().uuid() })
  .openapi("IntroduceSokoBotResponse");

export const sokoBotDeletionResultSchema = z
  .object({
    /**
     * `deleted` when the row was removed outright; `tombstoned` when Tasks,
     * task events, billing usage or chat messages still reference the bot, so
     * an emptied row stays behind to keep those records resolvable.
     */
    outcome: z.enum(["deleted", "tombstoned"]),
    /** Providers whose account could not be revoked; the owner must clear
     * those with the provider themselves. */
    unrevokedIntegrations: z.array(z.string()),
    retained: z.object({
      tasks: z.number().int().nonnegative(),
      taskEvents: z.number().int().nonnegative(),
      billingRecords: z.number().int().nonnegative(),
      chatMessages: z.number().int().nonnegative(),
      /** Files it uploaded onto Tasks; they outlive the assistant. */
      uploadedTaskFiles: z.number().int().nonnegative(),
      /** Task Schedules it created; the creator FK restricts a hard delete. */
      taskSchedules: z.number().int().nonnegative(),
      /** Jobs it hired; the creator FK restricts a hard delete. */
      jobs: z.number().int().nonnegative(),
      /** Social posts it made; unpublished ones are canceled. */
      socialPosts: z.number().int().nonnegative(),
    }),
  })
  .openapi("SokoBotDeletionResult");

export const sokoBotAvailabilitySchema = z
  .object({
    disabled: z.boolean(),
    disabledAt: z.string().nullable(),
    disabledReason: z.string().nullable(),
    standupPaused: z.boolean(),
  })
  .openapi("SokoBotAvailability");

export const setSokoBotAvailabilityRequestSchema = z
  .object({
    disabled: z.boolean(),
    reason: z.string().trim().max(300).optional(),
    /** Pauses or resumes every organization's daily agent stand-up. */
    standupPaused: z.boolean().optional(),
  })
  .openapi("SetSokoBotAvailabilityRequest");

const modelEvaluationBase = {
  id: z.string(),
  createdAt: dateTimeSchema,
  label: z.string(),
  /** The model the role ran on when this was recorded. */
  inUseModel: z.string().nullable(),
};

export const adminSokoBotJudgeEvaluationSchema = z
  .object({
    ...modelEvaluationBase,
    models: z.array(
      judgeModelSummarySchema.openapi("SokoBotJudgeModelSummary"),
    ),
    cases: z.array(judgeCaseSummarySchema.openapi("SokoBotJudgeCaseSummary")),
  })
  .openapi("AdminSokoBotJudgeEvaluation");

export const adminSokoBotRouterEvaluationSchema = z
  .object({
    ...modelEvaluationBase,
    models: z.array(
      routerModelSummarySchema.openapi("SokoBotRouterModelSummary"),
    ),
    cases: z.array(routerCaseSummarySchema.openapi("SokoBotRouterCaseSummary")),
  })
  .openapi("AdminSokoBotRouterEvaluation");

export const adminSokoBotModelEvaluationsSchema = z
  .object({
    /** What each role runs on now, to mark it in the tables. */
    currentJudgeModel: z.string(),
    currentRouteModel: z.string(),
    /** Newest first. */
    judge: z.array(adminSokoBotJudgeEvaluationSchema),
    router: z.array(adminSokoBotRouterEvaluationSchema),
  })
  .openapi("AdminSokoBotModelEvaluations");

const conversationPriced = {
  model: z.string().nullable(),
  costUsd: z.number().nullable(),
  durationMs: z.number().int().nullable(),
};

export const sokoBotConversationSchema = z
  .object({
    turnId: z.string(),
    steps: z.array(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("turn"),
          at: z.string(),
          turnId: z.string(),
          title: z.string(),
          status: z.string(),
          modelReason: z.string().nullable(),
          calls: z.array(
            z.object({
              role: z.string(),
              model: z.string(),
              calls: z.number().int(),
              costUsd: z.number(),
            }),
          ),
          ...conversationPriced,
        }),
        z.object({
          kind: z.literal("asked"),
          at: z.string(),
          by: z.string(),
          to: z.string(),
          room: z.string(),
          text: z.string(),
        }),
        z.object({
          kind: z.literal("answered"),
          at: z.string(),
          by: z.string(),
          byKind: z.enum(["person", "coworker", "assistant"]),
          room: z.string(),
          text: z.string(),
          ...conversationPriced,
        }),
      ]),
    ),
    totals: z.object({
      costUsd: z.number(),
      durationMs: z.number().int(),
      models: z.array(z.string()),
    }),
  })
  .openapi("SokoBotConversation");
