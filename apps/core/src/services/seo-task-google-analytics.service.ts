import { z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";

import { getWebAppBaseUrl } from "@/config/env";
import {
  conflict,
  serviceUnavailable,
  tooManyRequests,
  unprocessableEntity,
} from "@/helpers/error";
import { serializableTransaction } from "@/lib/db/transaction";
import { recordCoreWarning, tryUseLogger } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  GA4_TASK_READ_BUDGET,
  ga4TaskFunnelArguments,
  ga4TaskFunnelReplyBody,
  ga4TaskReadRecord,
  ga4TaskReplyBody,
  ga4TaskToolArguments,
} from "@/lib/seo/google-analytics-task-read";
import { GA4_FUNNEL_TOOL, GA4_STATS_TOOL } from "@/lib/seo/native-statistics";
import { withDeadline } from "@/lib/with-deadline";
import type { AuthenticationContext } from "@/middleware/auth";
import type {
  SeoTaskGoogleAnalyticsRead,
  SeoTaskGoogleAnalyticsReply,
  SeoTaskGoogleAnalyticsStatus,
} from "@/schemas/seo-task-google-analytics.schema";
import { storedSeoAuditAnalyticsSchema } from "@/schemas/seo-task-indexing.schema";
import { readNativeSeoTool } from "./project-seo-statistics.service";
import { seoOwnerData, seoOwnerUnique, sha256 } from "./project-seo-store";
import {
  connectionVersion,
  recordSeoConnectionFailure,
} from "./seo-connections.service";
import {
  frozenConnectionState,
  requireSeoWorkerTaskAudit,
  type SeoTaskSearchConsoleExpected,
  seoTaskReadFingerprint,
} from "./seo-task-search-console-context";

/** The whole provider step, including tool discovery. */
const GA4_TASK_READ_TIMEOUT_MS = 45_000;
const BUDGET_KIND = "task_ga4_read_budget";
const DAY_MS = 86_400_000;
/** The oldest start date a Task report accepts, counted back from today. */
const GA4_TASK_START_MAX_DAYS = 1100;
const REFUSAL = "Only the configured SEO worker can read Google Analytics";
const budgetSchema = z.object({ runReport: z.number().int().nonnegative() });

/** The web Task page the worker shows the owner, the same one Search Console uses. */
function authenticationUrl(taskId: string) {
  return `${getWebAppBaseUrl().replace(/\/+$/, "")}/tasks/${encodeURIComponent(taskId)}?googleConnection=connect`;
}

/**
 * Lock and recheck the configured SEO worker, the assigned Task, its approved
 * full audit and the frozen GA4 account. An audit with no `analyticsAccess`
 * reads as NOT_CONNECTED.
 */
async function requireGoogleAnalyticsContext(
  auth: AuthenticationContext,
  taskId: string,
  expected: SeoTaskSearchConsoleExpected | null,
  tx: Prisma.TransactionClient,
) {
  const gate = await requireSeoWorkerTaskAudit(
    auth,
    taskId,
    expected,
    tx,
    REFUSAL,
  );
  const { audit } = gate;
  // A stored value that does not parse is no grant: GA4 never blocks the audit.
  const access = storedSeoAuditAnalyticsSchema.safeParse(audit.analysis.request)
    .data?.analyticsAccess;
  const state = access
    ? await frozenConnectionState(
        audit.actor,
        "ga4",
        access.connectionVersion,
        tx,
        access.cmo ? access : undefined,
      )
    : {
        status: "NOT_CONNECTED" as const,
        reason: "not_connected" as const,
        expiresAt: null,
        integration: null,
      };
  return {
    ...audit,
    access,
    ...state,
    fingerprint: seoTaskReadFingerprint(
      taskId,
      gate,
      state,
      state.integration && connectionVersion(state.integration),
    ),
  };
}

type Context = Awaited<ReturnType<typeof requireGoogleAnalyticsContext>>;

function requireConnected(context: Context) {
  if (context.status === "CONNECTED" && context.integration && context.access)
    return { integration: context.integration, access: context.access };
  if (context.status === "UNAVAILABLE")
    throw conflict(
      "Google Analytics access could not be verified. Try again.",
      {
        kind: CORE_API_ERROR_KINDS.SEO_GA4_UNAVAILABLE,
      },
    );
  if (context.reason === "reconnect")
    throw conflict(
      "The audit's Google Analytics account is no longer current.",
      { kind: CORE_API_ERROR_KINDS.SEO_GA4_RECONNECT },
    );
  throw conflict("This audit was not approved with Google Analytics.", {
    kind: CORE_API_ERROR_KINDS.SEO_GA4_NOT_CONNECTED,
  });
}

export async function getSeoTaskGoogleAnalyticsStatus(
  auth: AuthenticationContext,
  taskId: string,
): Promise<SeoTaskGoogleAnalyticsStatus> {
  const context = await serializableTransaction(
    (tx) => requireGoogleAnalyticsContext(auth, taskId, null, tx),
    "The audit or Google connection changed. Please retry.",
  );
  const reason =
    context.reason === "limited_audit" ? undefined : context.reason;
  return {
    provider: "google-analytics",
    status: context.status,
    ...(reason && { reason }),
    authenticationUrl: authenticationUrl(taskId),
    expiresAt: context.expiresAt,
    propertyId:
      context.status === "CONNECTED" && context.access
        ? context.access.propertyId
        : null,
    includePropertyTotals: context.access?.includePropertyTotals === true,
  };
}

/** Refuse a read outside the frozen property, the owner's choices or GA4's retention, before any budget is spent. */
function requireApprovedReport(
  read: SeoTaskGoogleAnalyticsRead,
  access: NonNullable<Context["access"]>,
  pageUrls: readonly string[],
) {
  if (read.propertyId !== access.propertyId)
    throw conflict(
      "Read only the audit's approved Google Analytics property.",
      {
        kind: CORE_API_ERROR_KINDS.SEO_GA4_PROPERTY,
      },
    );
  const now = Date.now();
  // A day of slack each way: the property's time zone can be a day off UTC.
  const today = new Date(now + DAY_MS).toISOString().slice(0, 10);
  const oldest = new Date(now - (GA4_TASK_START_MAX_DAYS + 1) * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const dateRanges =
    read.operation === "runReport"
      ? read.report.dateRanges
      : [read.funnel.dateRange];
  if (
    dateRanges.some(
      (range) => range.endDate > today || range.startDate < oldest,
    )
  )
    throw unprocessableEntity(
      `Each date range ends by today and starts within ${GA4_TASK_START_MAX_DAYS} days`,
    );
  if (read.operation === "runFunnelReport")
    return ga4TaskFunnelArguments(
      read.funnel,
      access.propertyId,
      access.cmo ? pageUrls.slice(0, 1) : pageUrls,
      !access.cmo && access.includePropertyTotals === true,
    );
  return ga4TaskToolArguments(
    read.report,
    access.propertyId,
    access.cmo
      ? pageUrls.slice(0, 1)
      : access.includePropertyTotals
        ? null
        : pageUrls,
  );
}

/** Durable and inside the Task lock, so parallel reads cannot pass the same budget. */
async function spendReadBudget(tx: Prisma.TransactionClient, context: Context) {
  const sourceKey = `task-ga4-reads:${context.taskId}`;
  const where = seoOwnerUnique(context.actor, "sourceKey", { sourceKey });
  const row = await tx.projectSeoObservation.findUnique({ where });
  const parsed = budgetSchema.safeParse(row ? row.payload : { runReport: 0 });
  // A corrupt row must not reset the spent count to zero.
  if (
    !parsed.success ||
    (row && (row.kind !== BUDGET_KIND || row.ownerId !== context.actor.userId))
  )
    throw conflict("The Google Analytics read budget is unavailable");
  const spent = parsed.data.runReport;
  if (spent >= GA4_TASK_READ_BUDGET)
    throw tooManyRequests(
      "This audit Task used its Google Analytics read budget",
    );
  const payload = { runReport: spent + 1 };
  const update = {
    payload,
    artifactHash: sha256(JSON.stringify(payload)),
    observedAt: new Date(),
  };
  // No page ids and no source Task: audit readers and page-scope checks never see this row.
  await tx.projectSeoObservation.upsert({
    where,
    create: {
      ...seoOwnerData(context.actor),
      sourceKey,
      kind: BUDGET_KIND,
      source: "ga4",
      ownerId: context.actor.userId,
      visibility: "PRIVATE",
      pageIds: [],
      ...update,
    },
    update,
  });
}

/** A running Task with the exact frozen account. Used before and after the provider call. */
async function requireRunning(
  auth: AuthenticationContext,
  taskId: string,
  expected: SeoTaskSearchConsoleExpected,
  tx: Prisma.TransactionClient,
) {
  const context = await requireGoogleAnalyticsContext(
    auth,
    taskId,
    expected,
    tx,
  );
  if (context.task.status !== "RUNNING")
    throw conflict("Google Analytics reads require a running audit Task");
  return { context, ...requireConnected(context) };
}

function recheck(
  auth: AuthenticationContext,
  taskId: string,
  expected: SeoTaskSearchConsoleExpected,
  before: Context,
) {
  return serializableTransaction(async (tx) => {
    const { context } = await requireRunning(auth, taskId, expected, tx);
    if (context.fingerprint !== before.fingerprint)
      throw conflict("The audit or Google connection changed during the read", {
        kind: "task_context_changed",
      });
  }, "The audit or Google connection changed during the read. Please retry.");
}

/** How far the provider step went, for the audit entry. Same meaning as for Search Console reads. */
interface ReadTrace {
  providerStep: "not_started" | "no_answer" | "answered";
}

async function runRead(
  auth: AuthenticationContext,
  taskId: string,
  read: SeoTaskGoogleAnalyticsRead,
  trace: ReadTrace,
): Promise<SeoTaskGoogleAnalyticsReply> {
  const expected = {
    ownerId: read.expectedOwnerId,
    organizationId: read.expectedOrganizationId,
  };
  const {
    context: before,
    integration,
    args,
  } = await serializableTransaction(async (tx) => {
    const checked = await requireRunning(auth, taskId, expected, tx);
    const args = requireApprovedReport(
      read,
      checked.access,
      checked.context.pageUrls,
    );
    await spendReadBudget(tx, checked.context);
    return { ...checked, args };
  }, "The audit or Google connection changed. Please retry.");
  let reply: SeoTaskGoogleAnalyticsReply;
  trace.providerStep = "no_answer";
  try {
    const data = await withDeadline(
      readNativeSeoTool(
        integration,
        read.operation === "runReport" ? GA4_STATS_TOOL : GA4_FUNNEL_TOOL,
        args,
      ),
      GA4_TASK_READ_TIMEOUT_MS,
      "Google Analytics read timed out",
    );
    trace.providerStep = "answered";
    reply =
      read.operation === "runReport"
        ? ga4TaskReplyBody(data)
        : ga4TaskFunnelReplyBody(data, read.funnel.steps);
  } catch (error) {
    if (error instanceof HTTPException && error.status === 502) throw error;
    // Upstream errors can hold account data. Only safe fields reach the log.
    recordCoreWarning(
      { operation: "seo_task_google_analytics_read" },
      {
        message: "A Task-scoped Google Analytics read failed.",
        why: "The Composio tool call failed or its answer was not readable.",
      },
      { stage: read.operation, failure: messageSafeErrorFields(error) },
    );
    await recordSeoConnectionFailure(before.actor, "ga4", integration);
    // A revoked account now reads as a reconnect; anything else is retryable.
    await recheck(auth, taskId, expected, before);
    throw serviceUnavailable(
      "Google Analytics could not be read. Retry this read.",
    );
  }
  await recheck(auth, taskId, expected, before);
  return reply;
}

/** The audit entry of one read attempt, on the request's wide event. */
function auditRead(
  auth: AuthenticationContext,
  taskId: string,
  read: SeoTaskGoogleAnalyticsRead,
  result: ReadTrace & { rows?: number; error?: unknown },
) {
  const { providerStep, rows, error } = result;
  const fields = {
    action: "seo-task.google-analytics.read",
    actor:
      auth.actor === "coworker"
        ? { type: "agent" as const, id: auth.coworkerId }
        : auth.actor === "sokoBot"
          ? { type: "agent" as const, id: auth.sokoBotId }
          : { type: "user" as const, id: auth.userId },
    target: {
      type: "task",
      id: taskId,
      expectedOwnerId: read.expectedOwnerId,
      expectedOrganizationId: read.expectedOrganizationId,
      ...ga4TaskReadRecord(read),
      providerStep,
      ...(rows !== undefined && { rows }),
    },
  };
  const log = tryUseLogger();
  if (!("error" in result))
    return log?.audit({ ...fields, outcome: "success" });
  const status = error instanceof HTTPException ? error.status : 500;
  const kind =
    error instanceof HTTPException
      ? (error.cause as { kind?: unknown } | undefined)?.kind
      : undefined;
  const reason = typeof kind === "string" ? kind : `http_${status}`;
  if (status < 500) return log?.audit.deny(reason, fields);
  log?.audit({ ...fields, outcome: "failure", reason });
}

/**
 * One Task-scoped GA4 report for the SEO worker. Core keeps the account and
 * every credential. The provider call runs outside any database transaction,
 * and the reply leaves Core only after the Task and connection are unchanged.
 */
export async function readSeoTaskGoogleAnalytics(
  auth: AuthenticationContext,
  taskId: string,
  read: SeoTaskGoogleAnalyticsRead,
): Promise<SeoTaskGoogleAnalyticsReply> {
  const trace: ReadTrace = { providerStep: "not_started" };
  let reply: SeoTaskGoogleAnalyticsReply;
  try {
    reply = await runRead(auth, taskId, read, trace);
  } catch (error) {
    auditRead(auth, taskId, read, { ...trace, error });
    throw error;
  }
  const rows =
    read.operation === "runReport" ? reply.body.rows : reply.body.steps;
  // GA4 leaves `rows` out when a report matches nothing.
  auditRead(auth, taskId, read, {
    ...trace,
    rows: Array.isArray(rows) ? rows.length : 0,
  });
  return reply;
}
