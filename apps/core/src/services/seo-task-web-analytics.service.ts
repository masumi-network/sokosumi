import { z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";

import {
  conflict,
  tooManyRequests,
  unprocessableEntity,
} from "@/helpers/error";
import { serializableTransaction } from "@/lib/db/transaction";
import { tryUseLogger } from "@/lib/evlog";
import { countedPages, WEB_ANALYTICS_ADAPTERS } from "@/lib/seo/web-analytics";
import type { AuthenticationContext } from "@/middleware/auth";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  SEO_CONNECTION_PROVIDERS,
  type SeoWebAnalyticsProvider,
} from "@/schemas/seo-connection.schema";
import {
  type SeoAuditTrafficAccess,
  type SeoTaskWebAnalyticsRead,
  type SeoTaskWebAnalyticsStatus,
  type SeoWebAnalyticsReport,
  seoWebAnalyticsReportSchema,
  storedSeoAuditTrafficSchema,
} from "@/schemas/seo-web-analytics.schema";
import { integrationFixtureMode } from "./composio-integration-tools.service";
import {
  canReadPrivateSeoMetrics,
  normalizeSeoUrl,
  seoOwnerData,
  seoOwnerUnique,
  sha256,
} from "./project-seo-store";
import {
  keyConnectionVersion,
  lockSeoKeyConnection,
  openSeoConnectionKey,
} from "./seo-key-connections.service";
import {
  requireSeoWorkerTaskAudit,
  type SeoTaskSearchConsoleExpected,
  seoTaskReadFingerprint,
} from "./seo-task-search-console-context";
import { runWebAnalytics } from "./seo-web-analytics-run";

const REFUSAL = "Only the configured SEO worker can read web analytics";
const BUDGET_KIND = "task_web_analytics_read_budget";
/** Durable per-Task budget over every source. */
const READ_BUDGET = 60;
const budgetSchema = z.object({ reads: z.number().int().nonnegative() });
const CHANGED = "The audit or analytics connection changed. Please retry.";

/** A stored value that does not parse is no grant: web analytics never blocks the audit. */
async function requireAudit(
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
  const grants =
    storedSeoAuditTrafficSchema.safeParse(gate.audit.analysis.request).data
      ?.trafficAccess ?? [];
  return { gate, audit: gate.audit, grants };
}

/** Only the key the audit was approved with counts. A newer key never serves an older audit. */
async function frozenKey(
  actor: SeoActor,
  grant: SeoAuditTrafficAccess[number],
  tx: Prisma.TransactionClient,
) {
  if (integrationFixtureMode() || !(await canReadPrivateSeoMetrics(actor, tx)))
    return { status: "UNAVAILABLE" as const };
  const connection = await lockSeoKeyConnection(actor, grant.provider, tx);
  return connection &&
    keyConnectionVersion(connection) === grant.connectionVersion
    ? { status: "CONNECTED" as const, connection }
    : { status: "RECONNECT" as const };
}

export async function getSeoTaskWebAnalyticsStatus(
  auth: AuthenticationContext,
  taskId: string,
): Promise<SeoTaskWebAnalyticsStatus> {
  return serializableTransaction(async (tx) => {
    const { audit, grants } = await requireAudit(auth, taskId, null, tx);
    const sources: SeoTaskWebAnalyticsStatus["sources"] = [];
    for (const grant of grants) {
      const { status } = await frozenKey(audit.actor, grant, tx);
      sources.push({
        provider: grant.provider,
        name: SEO_CONNECTION_PROVIDERS[grant.provider].name,
        siteName: grant.site.name,
        status,
      });
    }
    return { sources };
  }, CHANGED);
}

/** A running Task with the exact frozen account. Used before and after the provider call. */
async function requireRead(
  auth: AuthenticationContext,
  taskId: string,
  read: SeoTaskWebAnalyticsRead,
  tx: Prisma.TransactionClient,
) {
  const { gate, audit, grants } = await requireAudit(
    auth,
    taskId,
    {
      ownerId: read.expectedOwnerId,
      organizationId: read.expectedOrganizationId,
    },
    tx,
  );
  if (audit.task.status !== "RUNNING")
    throw conflict("Web analytics reads require a running audit Task");
  const grant = grants.find(({ provider }) => provider === read.provider);
  if (!grant)
    throw conflict("This audit was not approved with this source.", {
      kind: CORE_API_ERROR_KINDS.SEO_WEB_ANALYTICS_NOT_CONNECTED,
    });
  const state = await frozenKey(audit.actor, grant, tx);
  if (state.status === "UNAVAILABLE")
    throw conflict("Web analytics access could not be verified. Try again.", {
      kind: CORE_API_ERROR_KINDS.SEO_WEB_ANALYTICS_UNAVAILABLE,
    });
  if (state.status !== "CONNECTED")
    throw conflict("The audit's analytics connection is no longer current.", {
      kind: CORE_API_ERROR_KINDS.SEO_WEB_ANALYTICS_RECONNECT,
    });
  return {
    audit,
    grant,
    connection: state.connection,
    fingerprint: seoTaskReadFingerprint(
      taskId,
      gate,
      state,
      keyConnectionVersion(state.connection),
    ),
  };
}

function approvedRead(
  provider: SeoWebAnalyticsProvider,
  read: SeoTaskWebAnalyticsRead,
  { grant, audit }: Awaited<ReturnType<typeof requireRead>>,
) {
  const approved = new Set(audit.pageUrls.map(normalizeSeoUrl));
  const urls = read.pageUrls.map(normalizeSeoUrl);
  if (urls.some((url) => !approved.has(url)))
    throw unprocessableEntity("Read only the pages of this audit.");
  const pages = countedPages(provider, grant.site, urls);
  if (!pages.length)
    throw unprocessableEntity(
      "The connected analytics site does not count these pages.",
    );
  const funnelSteps = read.funnelSteps?.map((step) =>
    step.type === "page" ? { ...step, url: normalizeSeoUrl(step.url) } : step,
  );
  const counted = new Set(pages.map(({ href }) => normalizeSeoUrl(href)));
  const steps = funnelSteps?.filter((step) => step.type === "page");
  // Events alone would count people who never saw a page of this audit.
  if (steps && (!steps.length || steps.some(({ url }) => !counted.has(url))))
    throw unprocessableEntity(
      "A funnel needs a page step, and each page step must be a counted page of this read.",
    );
  return { pages, funnelSteps };
}

/** Durable and inside the Task lock, so parallel reads cannot pass the same budget. */
async function spendReadBudget(
  tx: Prisma.TransactionClient,
  taskId: string,
  actor: Awaited<ReturnType<typeof requireRead>>["audit"]["actor"],
) {
  const sourceKey = `task-web-analytics-reads:${taskId}`;
  const where = seoOwnerUnique(actor, "sourceKey", { sourceKey });
  const row = await tx.projectSeoObservation.findUnique({ where });
  const parsed = budgetSchema.safeParse(row ? row.payload : { reads: 0 });
  // A corrupt row must not reset the spent count to zero.
  if (
    !parsed.success ||
    (row && (row.kind !== BUDGET_KIND || row.ownerId !== actor.userId))
  )
    throw conflict("The web analytics read budget is unavailable");
  if (parsed.data.reads >= READ_BUDGET)
    throw tooManyRequests("This audit Task used its web analytics read budget");
  const payload = { reads: parsed.data.reads + 1 };
  const update = {
    payload,
    artifactHash: sha256(JSON.stringify(payload)),
    observedAt: new Date(),
  };
  await tx.projectSeoObservation.upsert({
    where,
    create: {
      ...seoOwnerData(actor),
      sourceKey,
      kind: BUDGET_KIND,
      source: "web_analytics",
      ownerId: actor.userId,
      visibility: "PRIVATE",
      pageIds: [],
      ...update,
    },
    update,
  });
}

async function runRead(
  auth: AuthenticationContext,
  taskId: string,
  read: SeoTaskWebAnalyticsRead,
): Promise<SeoWebAnalyticsReport> {
  const before = await serializableTransaction(async (tx) => {
    const checked = await requireRead(auth, taskId, read, tx);
    const approved = approvedRead(read.provider, read, checked);
    await spendReadBudget(tx, taskId, checked.audit.actor);
    return { ...checked, ...approved };
  }, CHANGED);
  const { grant, connection, pages, funnelSteps } = before;
  const recheck = () =>
    serializableTransaction(async (tx) => {
      const after = await requireRead(auth, taskId, read, tx);
      if (after.fingerprint !== before.fingerprint)
        throw conflict(
          "The audit or analytics connection changed during the read",
          { kind: "task_context_changed" },
        );
    }, CHANGED);
  let report: SeoWebAnalyticsReport;
  try {
    report = await runWebAnalytics(read.provider, async () =>
      seoWebAnalyticsReportSchema.parse({
        provider: read.provider,
        siteId: grant.site.id,
        siteName: grant.site.name,
        from: read.from,
        to: read.to,
        ...(await WEB_ANALYTICS_ADAPTERS[read.provider].read(
          await openSeoConnectionKey(connection),
          {
            site: grant.site,
            from: read.from,
            to: read.to,
            pages,
            funnelSteps,
          },
        )),
      }),
    );
  } catch (error) {
    // A revoked account now reads as a reconnect.
    await recheck();
    throw error;
  }
  await recheck();
  return report;
}

/**
 * One Task-scoped page report for the SEO worker. Core keeps the account, the
 * provider call runs outside any database transaction, and the reply leaves
 * Core only after the Task and connection are unchanged.
 */
export async function readSeoTaskWebAnalytics(
  auth: AuthenticationContext,
  taskId: string,
  read: SeoTaskWebAnalyticsRead,
): Promise<SeoWebAnalyticsReport> {
  const fields = {
    action: "seo-task.web-analytics.read",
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
      provider: read.provider,
      from: read.from,
      to: read.to,
      pagesSha256: read.pageUrls.map(sha256),
      ...(read.funnelSteps && { funnelSteps: read.funnelSteps.length }),
    },
  };
  const log = tryUseLogger();
  try {
    const report = await runRead(auth, taskId, read);
    log?.audit({
      ...fields,
      target: { ...fields.target, rows: report.pages.length },
      outcome: "success",
    });
    return report;
  } catch (error) {
    const status = error instanceof HTTPException ? error.status : 500;
    const kind =
      error instanceof HTTPException
        ? (error.cause as { kind?: unknown } | undefined)?.kind
        : undefined;
    const reason = typeof kind === "string" ? kind : `http_${status}`;
    if (status < 500) log?.audit.deny(reason, fields);
    else log?.audit({ ...fields, outcome: "failure", reason });
    throw error;
  }
}
