import type { z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import {
  SEO_ALERT_CRITICAL_REASONS,
  SEO_FULL_AUDIT_CREDITS,
  seoFullAuditPrice,
  seoReportFileFormat,
} from "@sokosumi/utils";
import {
  SEO_PRICE_PENDING_COMMENTS,
  seoBillingCtes,
} from "@/helpers/admin-seo-billing";
import {
  SEO_PAGE_RUN_FAILURE_PREFIX,
  SEO_REPORT_IMPORT_REJECTED,
} from "@/helpers/project-seo-public-report";
import prisma from "@/lib/db/prisma";
import {
  type adminSeoAlertQuery,
  adminSeoAlertReason,
  adminSeoAlerts,
  SEO_ALERT_FAILED_PAGES_MAX,
  SEO_ALERT_MESSAGE_MAX,
  SEO_ALERTS_PAGE_SIZE,
  SEO_IMPORT_GRACE_MINUTES,
  SEO_PAGE_FAILURE_PERCENT,
  SEO_WORKER_DEADLINE_MINUTES,
} from "@/schemas/admin-seo-alerts.schema";
import { seoExperimentSchema } from "@/schemas/experiment.schema";
import {
  SEO_LIGHT_AUDIT_PRICE,
  seoAuditTimelineSchema,
  seoFullAuditCostDetailSchema,
  seoFullAuditRecoverySchema,
} from "@/schemas/seo-audit-price.schema";
import { seoRecheckSummarySchema } from "@/schemas/seo-recheck.schema";
import { withDeliveryTiming } from "./admin-seo-delivery-timing";
import {
  seoExperimentRows,
  seoExperimentSummaries,
} from "./seo-experiment-outcomes";

const REASON_ORDER = adminSeoAlertReason.options;
/** One fixed rule for a run and for an alert: any critical reason makes it critical, only skipped consent makes it info. */
const severityOf = (reasons: ReturnType<typeof PrismaRaw.sql>) =>
  PrismaRaw.sql`CASE WHEN ${reasons} && ${[...SEO_ALERT_CRITICAL_REASONS]}::text[] THEN 'critical' WHEN ${reasons} <@ ARRAY['gscSkipped'] THEN 'info' ELSE 'warning' END`;
type Sort = z.output<typeof adminSeoAlertQuery>["sort"];
type Order = z.output<typeof adminSeoAlertQuery>["order"];
// Fixed fragments only: a sort key from the URL never reaches SQL as text.
const direction = (order: Order) =>
  order === "asc" ? PrismaRaw.sql`ASC` : PrismaRaw.sql`DESC`;
/** Descending severity puts critical first. Every order ends on newest, then id, so pages never overlap. */
function alertOrder(sort: Sort, order: Order) {
  const urgency = PrismaRaw.sql`CASE severity WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END`;
  switch (sort) {
    case "severity":
      return PrismaRaw.sql`${urgency} ${order === "asc" ? PrismaRaw.sql`DESC` : PrismaRaw.sql`ASC`}, at DESC, id`;
    case "at":
      return PrismaRaw.sql`at ${direction(order)}, id`;
    case "customer":
      return PrismaRaw.sql`"workspaceName" ${direction(order)} NULLS LAST, at DESC, id`;
    case "pages":
      return PrismaRaw.sql`"failedPages" ${direction(order)}, at DESC, id`;
    default:
      // Critical alerts by their newest critical run, so the notify read finds fresh critical runs on the first pages.
      return PrismaRaw.sql`${urgency}, critical_at DESC NULLS LAST, at DESC, id`;
  }
}
function billingOrder(sort: Sort, order: Order) {
  const cost = PrismaRaw.sql`((cost ->> 'gatewayMicroUsd')::numeric + (cost ->> 'directModelMicroUsd')::numeric + (cost ->> 'dataForSeoMicroUsd')::numeric + (cost ->> 'otherApiMicroUsd')::numeric)`;
  switch (sort) {
    case "status":
      return PrismaRaw.sql`status ${direction(order)}, at DESC, id`;
    case "customer":
      return PrismaRaw.sql`"workspaceName" ${direction(order)} NULLS LAST, at DESC, id`;
    case "charged":
      // The same value the table shows: an attempted charge with nothing charged is 0.
      return PrismaRaw.sql`coalesce("chargedCredits", CASE WHEN "attemptedCredits" IS NOT NULL THEN 0 END) ${direction(order)} NULLS LAST, at DESC, id`;
    case "cost":
      return PrismaRaw.sql`${cost} ${direction(order)} NULLS LAST, at DESC, id`;
    case "at":
      return PrismaRaw.sql`at ${direction(order)}, id`;
    default:
      return PrismaRaw.sql`at DESC, id`;
  }
}
function connectionOrder(sort: Sort, order: Order) {
  switch (sort) {
    case "status":
      return PrismaRaw.sql`status ${direction(order)}, "updatedAt" DESC, id`;
    case "provider":
      return PrismaRaw.sql`provider ${direction(order)}, "updatedAt" DESC, id`;
    case "customer":
      return PrismaRaw.sql`"workspaceName" ${direction(order)} NULLS LAST, "updatedAt" DESC, id`;
    case "at":
      return PrismaRaw.sql`"updatedAt" ${direction(order)}, id`;
    default:
      return PrismaRaw.sql`status DESC, "updatedAt" DESC, id`;
  }
}

// Full audits and explicitly approved paid Light audits are billed runs, each on its own stored terms; custom checks stay out.
const visibleAudit = PrismaRaw.sql`(a.kind = 'audit_full' OR (a.kind = 'audit_lite' AND a.request -> 'lightAudit' = 'true'::jsonb)) AND au."deletedAt" IS NULL AND au."archivedAt" IS NULL`;
function meteredAudit() {
  const newPrice = JSON.stringify(seoFullAuditPrice());
  const cappedPrice = JSON.stringify(seoFullAuditPrice(SEO_FULL_AUDIT_CREDITS));
  const lightPrice = JSON.stringify(SEO_LIGHT_AUDIT_PRICE);
  return PrismaRaw.sql`coalesce((a.request -> 'price') IN (${newPrice}::jsonb, ${cappedPrice}::jsonb, ${lightPrice}::jsonb)
    OR (a.kind='audit_full' AND jsonb_typeof(a.request #> '{price,markets}')='array'
      AND (CASE WHEN jsonb_typeof(a.request->'price')='object' THEN (a.request->'price')-'markets' END)='{"kind":"cost_plus","version":2,"minimumCredits":750,"marketMinimumCredits":500,"markupPercent":50}'::jsonb), false)`;
}

/** Project-only analyses predate named audits. Each is a distinct run. */
export async function listAdminSeoAlerts(
  {
    period,
    page,
    view,
    severity,
    sort,
    order,
    state,
  }: z.output<typeof adminSeoAlertQuery>,
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
) {
  const stateFilter =
    state === "open"
      ? PrismaRaw.sql`handled IS NULL`
      : state === "handled"
        ? PrismaRaw.sql`handled IS NOT NULL`
        : state === "reopened"
          ? PrismaRaw.sql`reopened IS NOT NULL`
          : PrismaRaw.sql`true`;
  const periodCondition =
    period === "all"
      ? PrismaRaw.sql`true`
      : PrismaRaw.sql`(overdue OR price_pending OR needs_credits OR retrying OR billing_attention OR at >= (now() AT TIME ZONE 'UTC') - make_interval(days => ${Number(period)}::int))`;
  const periodFilter = PrismaRaw.sql`AND ${periodCondition}`;
  const handling = PrismaRaw.sql`jsonb_build_object('at', to_char(hd."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'byName', hu.name, 'note', hd.note)`;
  const [result] = await client.$queryRaw<
    Record<string, unknown>[]
  >(PrismaRaw.sql`
    WITH workspaces AS (
      SELECT w.id, w."userId" AS "workspaceUserId", org.slug AS "workspaceOrganizationSlug", coalesce(org.name, owner.name) AS "workspaceName"
      FROM ${sharedTable("workspace")} w LEFT JOIN ${sharedTable("organization")} org ON org.id = w."organizationId"
      LEFT JOIN ${sharedTable("user")} owner ON owner.id = w."userId"
    ), runs AS (
      SELECT coalesce(a."auditId", a.id) AS id, a.id AS run, a."createdAt", a."taskId", a."auditId", a."projectId",
        a."requestedBy", a.request, a.status, a.kind, a."failureReason" = ${SEO_REPORT_IMPORT_REJECTED} AS rejected,
        left(a."failureReason", ${SEO_ALERT_MESSAGE_MAX}::int) AS failure_reason, coalesce(au.name, p.name) AS "auditName", p."websiteUrl" AS "siteUrl",
        t.name AS task_name, rq.name AS requester_name, rq.email AS requester_email,
        CASE WHEN t.status = 'FAILED' THEN left(terminal.comment, ${SEO_ALERT_MESSAGE_MAX}::int) END AS worker_message,
        t.status AS task_status, a.request #>> '{fullAuditBillingContext,coworkerId}' AS approved_worker, coalesce(au."workspaceId", p."workspaceId") AS workspace, w."workspaceOrganizationSlug", w."workspaceUserId", w."workspaceName",
        terminal."coworkerId" = t."assigneeId" AS worker_failed,
        terminal."coworkerId" AS event_coworker,
        ${meteredAudit()} AS metered,
        a.kind = 'audit_lite' AND a.request -> 'lightAudit' = 'true'::jsonb AS light_audit,
        marker."createdAt" IS NOT NULL AND marker.status IS NULL AND t.status NOT IN ('COMPLETED','FAILED','CANCELED') AS price_pending,
        marker.status = 'OUT_OF_CREDITS' AND t.status NOT IN ('OUT_OF_CREDITS','COMPLETED','FAILED','CANCELED') AS balance_retry,
        terminal.cents AS attempted_charge,
        coalesce(terminal."createdAt", t."updatedAt") AS settled_at,
        greatest(a."updatedAt", marker."createdAt", coalesce(terminal."createdAt", t."updatedAt")) AS at,
        -- Only events count as a change after handling: a row write (a rename, a recovery note) is not one.
        greatest(marker."createdAt", terminal."createdAt") AS changed_at
      -- PostgreSQL decompresses a stored document again for every field read from it. The recorded timeline is most
      -- of it, so rows carry an empty object in its place. OFFSET 0 keeps this one pass; read spans from the table.
      FROM (
        SELECT id, "auditId", "projectId", "requestedBy", status, "taskId", kind, "createdAt", "updatedAt", "failureReason",
          CASE WHEN jsonb_typeof(request #> '{fullAuditCostDetail,timeline}') = 'object'
            THEN jsonb_set(request, '{fullAuditCostDetail,timeline}', '{}') ELSE request END AS request
        FROM ${sharedTable("project_seo_analysis")} WHERE kind IN ('audit_full', 'audit_lite') OFFSET 0
      ) a
      LEFT JOIN ${sharedTable("seo_audit")} au ON au.id = a."auditId"
      -- An audit's own Project names its site when the run itself has none.
      LEFT JOIN ${sharedTable("project")} p ON p.id = coalesce(a."projectId", au."projectId")
      LEFT JOIN ${sharedTable("user")} rq ON rq.id = a."requestedBy"
      LEFT JOIN workspaces w ON w.id = coalesce(au."workspaceId",p."workspaceId")
      LEFT JOIN ${sharedTable("task")} t ON t.id = a."taskId"
      LEFT JOIN LATERAL (SELECT e."createdAt", e."coworkerId",e.cents,e.comment FROM ${sharedTable("taskEvent")} e
        WHERE e."taskId" = t.id AND e.status = t.status AND t.status IN ('FAILED','COMPLETED','RUNNING','OUT_OF_CREDITS')
        ORDER BY e."createdAt" DESC, e.id DESC LIMIT 1) terminal ON true
      LEFT JOIN LATERAL (SELECT e."createdAt", e.status FROM ${sharedTable("taskEvent")} e
        WHERE e."taskId" = t.id AND e."coworkerId" = a.request #>> '{fullAuditBillingContext,coworkerId}'
          AND e."userId" IS NULL AND e."sokoBotId" IS NULL
          AND ((e.status IS NULL AND e.comment = ANY(${[...SEO_PRICE_PENDING_COMMENTS]}::text[]))
            OR (e.status = 'OUT_OF_CREDITS' AND e.cents > 0 AND NOT EXISTS (SELECT 1 FROM ${netTable("mainnet", "task_event_charge")} l WHERE l."taskEventId"=e.id)))
          AND a.request #>> '{price,kind}' = 'cost_plus'
          AND NOT EXISTS(SELECT 1 FROM ${sharedTable("taskEvent")} closed WHERE closed."taskId"=t.id
            AND closed.status IN ('FAILED','COMPLETED','CANCELED') AND closed."createdAt" >= e."createdAt")
        ORDER BY e."createdAt" DESC, e.id DESC LIMIT 1) marker ON true
      WHERE ${visibleAudit}
    ), progress AS (
      SELECT *, (metered AND balance_retry) IS TRUE AS retrying, (metered AND task_status = 'OUT_OF_CREDITS' AND event_coworker=approved_worker AND attempted_charge > 0) IS TRUE AS needs_credits,
        (status NOT IN ('completed','failed') AND task_status = 'RUNNING' AND worker_failed
        AND settled_at <= (now() AT TIME ZONE 'UTC') - make_interval(mins => ${SEO_WORKER_DEADLINE_MINUTES}::int)) AS overdue
      FROM runs
    ), ${seoBillingCtes()}, priced_runs AS (
      SELECT p.*, b.cap AS "approvedMaxCredits", b.billing_status, b.cost, b.attempted_credits, b.charged_credits, b.data_budget, b.over_budget,
        coalesce(b.billing_status IN ('unverified', 'abandoned') OR b.over_budget, false) AS billing_attention
      FROM progress p LEFT JOIN billing_summary b USING(run)
    ), ranked_runs AS (
      SELECT *, row_number() OVER (PARTITION BY id ORDER BY "createdAt" DESC, run DESC) AS recency FROM priced_runs
      WHERE billing_attention OR (metered AND price_pending) OR needs_credits OR retrying OR overdue OR status IN ('completed','failed') OR task_status = 'FAILED' OR
        (task_status = 'COMPLETED' AND settled_at <= (now() AT TIME ZONE 'UTC') - make_interval(mins => ${SEO_IMPORT_GRACE_MINUTES}::int))
    ), latest AS (
      -- Every run of an audit with a run in the period. Only these runs pay for the evidence reads below.
      SELECT * FROM ranked_runs WHERE ${period === "all" ? PrismaRaw.sql`true` : PrismaRaw.sql`id IN (SELECT id FROM ranked_runs WHERE ${periodCondition})`}
    ), billing_runs AS (
      SELECT run AS id,"taskId","auditId","projectId",workspace AS "workspaceId","workspaceName","workspaceOrganizationSlug","workspaceUserId","auditName","siteUrl",at,"approvedMaxCredits",
        request -> 'seoExperiment' AS experiment,
        billing_status AS status,cost,CASE WHEN cost IS NOT NULL AND jsonb_typeof(request -> 'fullAuditCostDetail')='object' THEN (request -> 'fullAuditCostDetail') - 'timeline' END AS "costDetail",
        coalesce((cost IS NOT NULL AND jsonb_typeof(request #> '{fullAuditCostDetail,timeline}')='object') OR status='failed' OR task_status IN ('FAILED','CANCELED'), false) AS "hasTimeline",request -> 'fullAuditRecovery' AS recovery,attempted_credits AS "attemptedCredits",charged_credits AS "chargedCredits",data_budget AS "dataBudgetUsd",billing_attention
      FROM priced_runs WHERE metered ${periodFilter}
    ), current_connections AS (
      SELECT c.id,c."userId",u.name AS "userName",u.email AS "userEmail",c.provider,c.status,c."updatedAt",c."workspaceId",w."workspaceOrganizationSlug",w."workspaceUserId",w."workspaceName",audits.n AS "auditCount"
      FROM ${sharedTable("seo_connection")} c LEFT JOIN workspaces w ON w.id=c."workspaceId"
      LEFT JOIN ${sharedTable("user")} u ON u.id = c."userId"
      CROSS JOIN LATERAL (SELECT count(DISTINCT r.id)::int AS n FROM runs r WHERE NOT r.light_audit AND r.workspace = c."workspaceId" AND r."requestedBy" = c."userId") audits
      WHERE c.provider IN ('ga4','search_console') AND c.status IN ('NEEDS_RECONNECT','DISCONNECTED') AND audits.n > 0
    ), evidence AS (
      -- The period picks which alerts list, never which run is newest or which run a completed run replaced.
      SELECT l.*, ${periodCondition} AS in_period, jsonb_typeof(l.request -> 'searchConsoleAccess') AS consent,
        page_errors.failed_page_urls, gsc.status AS gsc_status, gsc."updatedAt" AS gsc_since,
        receipt.not_connected, receipt.needs_property, receipt.unavailable, report."pageIds" IS NOT NULL AS imported,
        coalesce(cardinality(report."pageIds"), 0) AS completed_pages,
        CASE WHEN jsonb_typeof(report.payload -> 'specialistFailures') = 'array' THEN report.payload -> 'specialistFailures' END AS specialists,
        CASE WHEN jsonb_typeof(report.payload -> 'sourceFailures') = 'array' THEN report.payload -> 'sourceFailures' END AS sources,
        CASE WHEN jsonb_typeof(report.payload -> 'pageRunFailures') = 'number' AND
          (report.payload ->> 'pageRunFailures') ~ '^(20|1[0-9]|[0-9])$'
        THEN (report.payload ->> 'pageRunFailures')::int ELSE page_errors.failed_pages END AS failed_pages
      FROM latest l
      LEFT JOIN LATERAL (
        -- Only the keys read here: a key missing from this list reads as absent.
        SELECT o."pageIds", CASE WHEN jsonb_typeof(o.payload) = 'object' THEN (
          SELECT coalesce(jsonb_object_agg(key, value), '{}') FROM jsonb_each(o.payload)
          WHERE key IN ('specialistFailures', 'sourceFailures', 'pageRunFailures', 'pageUrls', 'notes')
        ) ELSE o.payload END AS payload
        FROM ${sharedTable("project_seo_observation")} o
        WHERE o."sourceTaskId" = l."taskId" AND o.kind = l.kind AND o.source = 'seo_coworker'
          AND o."auditId" IS NOT DISTINCT FROM l."auditId" AND o."projectId" IS NOT DISTINCT FROM l."projectId"
        ORDER BY o."createdAt" DESC, o.id DESC LIMIT 1
      ) report ON true
      LEFT JOIN LATERAL (
        SELECT bool_or(o.payload #>> '{receipt,status}' = 'not_connected') AS not_connected,
          bool_or(o.payload #>> '{receipt,status}' = 'needs_property') AS needs_property,
          bool_or(o.payload #>> '{receipt,status}' = 'unavailable' AND
            o.payload -> 'providerAnsweredAll' IS DISTINCT FROM 'true'::jsonb) AS unavailable
        FROM ${sharedTable("project_seo_observation")} o
        WHERE o."sourceTaskId" = l."taskId" AND o.source = 'search_console' AND o.kind = 'index_inspection'
          AND o."ownerId" = l."requestedBy" AND o."auditId" IS NOT DISTINCT FROM l."auditId"
          AND o."projectId" IS NOT DISTINCT FROM l."projectId"
      ) receipt ON true
      -- Historical imports kept per-page exceptions in a fixed note keyed to the
      -- approved URL. Match the producer's exact prefix. Only approved URLs leave
      -- SQL: the note's own text can hold a stack trace or a forged URL.
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS failed_pages,
          coalesce((array_agg(url ORDER BY url))[1:${SEO_ALERT_FAILED_PAGES_MAX}::int], '{}') AS failed_page_urls
        FROM (SELECT DISTINCT url
        FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(l.request -> 'pageUrls') = 'array' THEN l.request -> 'pageUrls' ELSE '[]' END) approved(url)
        WHERE NOT (report.payload ? 'pageRunFailures') AND NOT (coalesce(report.payload -> 'pageUrls', '[]'::jsonb) ? url)
          AND EXISTS(SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(report.payload -> 'notes') = 'array' THEN report.payload -> 'notes' ELSE '[]' END) n(note)
            WHERE starts_with(note, 'Page not audited: ' || url || ' (' || ${SEO_PAGE_RUN_FAILURE_PREFIX}))) failed
      ) page_errors ON true
      LEFT JOIN LATERAL (
        SELECT c.status, c."updatedAt" FROM ${sharedTable("seo_connection")} c
        WHERE c."workspaceId" = l.workspace AND c."userId" = l."requestedBy" AND c.provider = 'search_console'
      ) gsc ON true
    ), classified AS (
      SELECT id AS group_id, run, recency, in_period, changed_at,
        billing_attention OR (metered AND price_pending) OR needs_credits OR retrying AS billing_flag, status = 'completed' AS finished, "taskId", "auditId", "projectId", workspace AS "workspaceId", "workspaceUserId", "workspaceOrganizationSlug", "workspaceName", at, failed_pages AS "failedPages", completed_pages + failed_pages AS "attemptedPages",
        "auditName", "siteUrl", "requestedBy" AS "requesterId", requester_name AS "requesterName", requester_email AS "requesterEmail",
        CASE WHEN light_audit THEN 'light' ELSE 'full' END AS kind, "createdAt" AS started_at, task_name AS "taskName", task_status::text AS "taskStatus",
        failure_reason AS "failureReason", worker_message AS "workerMessage", failed_page_urls AS "failedPageUrls",
        CASE WHEN gsc_status IS NOT NULL THEN jsonb_build_object('status', gsc_status, 'since', to_char(gsc_since, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END AS "searchConsole",
        array_remove(ARRAY[
          CASE WHEN billing_status='unverified' THEN 'priceUnverified'
               WHEN billing_status='abandoned' THEN 'priceUnpaid'
               WHEN needs_credits THEN 'priceNeedsCredits'
               WHEN retrying THEN 'priceRetry'
               WHEN metered AND price_pending THEN 'priceReceiptPending' END,
          CASE WHEN overdue AND NOT imported AND NOT (metered AND coalesce(price_pending, false)) THEN 'workerOverdue'
               WHEN task_status = 'FAILED' AND worker_failed THEN 'workerFailed'
               WHEN status = 'failed' AND rejected THEN 'reportRejected'
               WHEN status = 'failed' OR task_status = 'FAILED' THEN 'auditFailed'
               WHEN task_status = 'COMPLETED' AND NOT imported AND settled_at <= (now() AT TIME ZONE 'UTC') - make_interval(mins => ${SEO_IMPORT_GRACE_MINUTES}::int) THEN 'reportMissing' END,
          CASE WHEN over_budget THEN 'dataBudgetExceeded' END,
          CASE WHEN failed_pages > 0 THEN 'pageException' END,
          CASE WHEN failed_pages > 0 AND failed_pages * 100 >= ${SEO_PAGE_FAILURE_PERCENT}::int * (completed_pages + failed_pages) THEN 'pageFailureRate' END,
          CASE WHEN specialists ? 'seasonal' THEN 'seasonalFailed' END,
          CASE WHEN specialists ? 'exploration' THEN 'explorationFailed' END,
          CASE WHEN specialists ? 'searchInvestigation' THEN 'investigationFailed' END,
          CASE WHEN specialists ? 'speedPages' THEN 'speedPagesFailed' END,
          CASE WHEN specialists ? 'editorialGemini' THEN 'editorialGemini' END,
          CASE WHEN specialists ? 'editorialCodex' THEN 'editorialCodex' END,
          CASE WHEN specialists ? 'editorialValidation' THEN 'editorialValidation' END,
          CASE WHEN sources ? 'webRiskNotRun' THEN 'webRiskNotRun' END,
          CASE WHEN sources ? 'webRiskFailed' THEN 'webRiskFailed' END,
          CASE WHEN sources ? 'lighthouseFailed' THEN 'lighthouseFailed' END,
          -- A Light audit has no Search Console step, so its absent consent is not a skipped one.
          CASE WHEN NOT light_audit AND consent = 'null' THEN 'gscSkipped' END,
          CASE WHEN NOT light_audit AND consent IS DISTINCT FROM 'null' AND not_connected THEN 'gscDisconnected' END,
          CASE WHEN NOT light_audit AND consent IS DISTINCT FROM 'null' AND needs_property THEN 'gscProperty' END,
          CASE WHEN NOT light_audit AND consent IS DISTINCT FROM 'null' AND unavailable THEN 'gscUnavailable' END
        ], NULL) AS reasons
      FROM evidence
    ), finished AS (
      SELECT group_id, min(recency) AS finished_recency FROM classified WHERE finished GROUP BY group_id
    ), alert_runs AS (
      -- A run alerts until a newer run of its audit completes; a run that has no result yet replaces nothing.
      -- A billing problem alerts on any run.
      SELECT c.*, ${severityOf(PrismaRaw.sql`c.reasons`)} AS severity FROM classified c LEFT JOIN finished k USING (group_id)
      WHERE cardinality(c.reasons) > 0 AND (k.finished_recency IS NULL OR c.recency <= k.finished_recency OR c.billing_flag)
    ), heads AS (
      SELECT DISTINCT ON (group_id) * FROM alert_runs ORDER BY group_id, recency
    ), page_heads AS (
      -- Page counts and URLs come from the newest run with the strongest page problem, so they match the reason they explain.
      SELECT DISTINCT ON (group_id) group_id, "failedPages", "attemptedPages", "failedPageUrls" FROM alert_runs
      WHERE reasons && ARRAY['pageException', 'pageFailureRate'] ORDER BY group_id, 'pageFailureRate' = ANY(reasons) DESC, recency
    ), group_runs AS (
      SELECT group_id, max(at) AS at, max(at) FILTER (WHERE severity = 'critical') AS critical_at, max(changed_at) AS changed_at, bool_or(in_period) AS in_period,
        jsonb_agg(jsonb_build_object('id', run, 'taskId', "taskId", 'at', to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'severity', severity, 'reasons', to_jsonb(reasons)) ORDER BY recency) AS runs
      FROM alert_runs GROUP BY group_id
    ), group_reasons AS (
      SELECT group_id, array_agg(reason ORDER BY array_position(${REASON_ORDER}::text[], reason)) AS reasons
      FROM (SELECT DISTINCT group_id, unnest(reasons) AS reason FROM alert_runs) u GROUP BY group_id
    ), alerts AS (
      SELECT h.group_id AS id, h.run AS "runId", h."taskId", h."auditId", h."projectId", h."workspaceId", h."workspaceUserId", h."workspaceOrganizationSlug", h."workspaceName",
        coalesce(p."failedPages", h."failedPages") AS "failedPages", coalesce(p."attemptedPages", h."attemptedPages") AS "attemptedPages", h."auditName", h."siteUrl", h."requesterId", h."requesterName", h."requesterEmail", h.kind, h.started_at,
        h."taskName", h."taskStatus", h."failureReason", h."workerMessage", coalesce(p."failedPageUrls", h."failedPageUrls") AS "failedPageUrls", h."searchConsole",
        g.at, g.critical_at, g.runs, r.reasons, ${severityOf(PrismaRaw.sql`r.reasons`)} AS severity,
        CASE WHEN hd."alertId" IS NOT NULL AND hd.cause IS NULL THEN ${handling} END AS handled,
        CASE WHEN hd.cause IS NOT NULL THEN ${handling} || jsonb_build_object('cause', hd.cause) END AS reopened
      FROM heads h JOIN group_runs g USING (group_id) JOIN group_reasons r USING (group_id) LEFT JOIN page_heads p USING (group_id)
      -- Handled holds while no alerting run of this audit is newer than the run staff saw, no reason is new,
      -- and no alerting run had a new event after the handling. Otherwise the stored handling shows as reopened,
      -- with the first of these causes that applies.
      LEFT JOIN LATERAL (
        SELECT hd.*, CASE
          WHEN seen.id IS NULL OR (h.started_at, h.run) > (seen."createdAt", seen.id) THEN 'newRun'
          WHEN NOT r.reasons <@ coalesce(hd.reasons, '{}') THEN 'newReason'
          WHEN g.changed_at > hd."handledAt" THEN 'newEvent' END AS cause
        FROM ${sharedTable("seo_alert_handled")} hd
        LEFT JOIN ${sharedTable("project_seo_analysis")} seen ON seen.id = hd."runId" AND coalesce(seen."auditId", seen.id) = h.group_id
        WHERE hd."alertId" = h.group_id
      ) hd ON true
      LEFT JOIN ${sharedTable("user")} hu ON hu.id = hd."handledBy"
      WHERE g.in_period
    )
    SELECT ${view === "billing" ? seoExperimentRows() : PrismaRaw.sql`NULL`} AS experiments,
      count(*) FILTER (WHERE ${stateFilter})::int AS total, count(*) FILTER (WHERE ${stateFilter} AND severity='critical')::int AS critical,
      count(*) FILTER (WHERE ${stateFilter} AND severity='warning')::int AS warning, count(*) FILTER (WHERE ${stateFilter} AND severity='info')::int AS info,
      count(*) FILTER (WHERE handled IS NOT NULL)::int AS handled, count(*) FILTER (WHERE reopened IS NOT NULL)::int AS reopened,
      (SELECT count(*)::int FROM billing_runs) AS "billingTotal",
      (SELECT count(*)::int FROM billing_runs WHERE billing_attention OR status IN ('receiptsPending','needsCredits','retrying')) AS "pricingAttention",
      coalesce((SELECT jsonb_agg((to_jsonb(b) - 'ord') || jsonb_build_object('files',(
        SELECT jsonb_agg(jsonb_build_object('name',f.name,'mimeType',f."mimeType"))
        FROM ${sharedTable("task_file")} f JOIN ${sharedTable("task")} t ON t.id=f."taskId"
        WHERE t.id=b."taskId" AND t."workspaceId"=b."workspaceId" AND t.visibility='PUBLIC'
          AND t.status='COMPLETED' AND f.status='READY'
          AND f."uploadedByCoworkerId"=t."assigneeId" AND f."fileUrl" IS NOT NULL AND f.size>0
          AND f.name LIKE 'seo-report-%'
      ), 'recheck', (
        SELECT o."checkSummary" -> 'recheck'
        FROM ${sharedTable("project_seo_observation")} o
        JOIN ${sharedTable("task")} t ON t.id = o."sourceTaskId"
        JOIN ${sharedTable("project_seo_analysis")} a ON a.id = b.id AND a."taskId" = t.id
        WHERE t.id = b."taskId" AND t."workspaceId" = b."workspaceId" AND t.visibility = 'PUBLIC'
          AND t.status = 'COMPLETED' AND t."ownerId" = a."requestedBy" AND a.status = 'completed'
          AND (t."projectId" IS NULL OR t."projectId" = b."projectId")
          AND o.source = 'seo_coworker' AND o.kind = a.kind AND o."ownerId" IS NULL
          AND o."auditId" IS NOT DISTINCT FROM b."auditId" AND o."projectId" IS NOT DISTINCT FROM b."projectId"
        ORDER BY o."createdAt" DESC, o.id DESC LIMIT 1
      )) ORDER BY b.ord) FROM (
        SELECT id,"taskId","auditId","projectId","workspaceId","workspaceName","workspaceOrganizationSlug","workspaceUserId","auditName","siteUrl","approvedMaxCredits",status,cost,"costDetail","hasTimeline",experiment,recovery,"attemptedCredits","chargedCredits","dataBudgetUsd",to_char(at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
          row_number() OVER (ORDER BY ${billingOrder(sort, order)}) AS ord FROM billing_runs
        ORDER BY ord LIMIT ${view === "billing" ? SEO_ALERTS_PAGE_SIZE : 0} OFFSET ${(page - 1) * SEO_ALERTS_PAGE_SIZE}) b), '[]'::jsonb) AS billing,
      (SELECT count(*)::int FROM current_connections) AS "connectionTotal",
      (SELECT count(*)::int FROM current_connections WHERE status = 'NEEDS_RECONNECT') AS reconnect,
      coalesce((SELECT jsonb_agg(to_jsonb(c) - 'ord' ORDER BY c.ord) FROM (
        SELECT id, "userId", "userName", "userEmail", "workspaceId", "workspaceUserId", "workspaceOrganizationSlug", "workspaceName", provider, status, "auditCount", to_char("updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
          row_number() OVER (ORDER BY ${connectionOrder(sort, order)}) AS ord FROM current_connections
        ORDER BY ord LIMIT ${view === "connections" ? SEO_ALERTS_PAGE_SIZE : 0} OFFSET ${(page - 1) * SEO_ALERTS_PAGE_SIZE}
      ) c), '[]'::jsonb) AS connections,
      coalesce((SELECT jsonb_agg(to_jsonb(rows) - 'ord' ORDER BY rows.ord) FROM (
        SELECT id, "runId", runs, handled, reopened, "taskId", "auditId", "projectId", "workspaceId", "workspaceUserId", "workspaceOrganizationSlug", "workspaceName", to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, severity, reasons, "failedPages", "attemptedPages",
          "auditName", "siteUrl", "requesterId", "requesterName", "requesterEmail", kind, to_char(started_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startedAt",
          "taskName", "taskStatus", "failureReason", "workerMessage", "failedPageUrls", "searchConsole",
          row_number() OVER (ORDER BY ${alertOrder(sort, order)}) AS ord
        FROM alerts WHERE ${stateFilter} AND ${severity ? PrismaRaw.sql`severity = ${severity}` : PrismaRaw.sql`true`}
        ORDER BY ord LIMIT ${view === undefined ? SEO_ALERTS_PAGE_SIZE : 0} OFFSET ${(page - 1) * SEO_ALERTS_PAGE_SIZE}
      ) rows), '[]'::jsonb) AS items FROM alerts
  `);
  return adminSeoAlerts.parse({
    ...result,
    experiments: seoExperimentSummaries(result?.experiments),
    // Stored worker JSON: a detail that no longer parses reads as absent.
    billing: Array.isArray(result?.billing)
      ? result.billing.map((row) => ({
          ...row,
          reportFormats: Array.isArray(row.files)
            ? [
                ...new Set(
                  row.files.flatMap(
                    (f: { name: string; mimeType: string | null }) => {
                      const format = seoReportFileFormat(
                        row.taskId,
                        f.name,
                        f.mimeType,
                      );
                      return format ? [format] : [];
                    },
                  ),
                ),
              ]
            : [],
          experiment: seoExperimentSchema.safeParse(row.experiment).data,
          recheck: seoRecheckSummarySchema.safeParse(row.recheck).data,
          costDetail:
            seoFullAuditCostDetailSchema.safeParse(row?.costDetail).data ??
            null,
          recovery:
            seoFullAuditRecoverySchema.safeParse(row?.recovery).data ?? null,
        }))
      : result?.billing,
    pageSize: SEO_ALERTS_PAGE_SIZE,
    failurePercent: SEO_PAGE_FAILURE_PERCENT,
    importGraceMinutes: SEO_IMPORT_GRACE_MINUTES,
  });
}

/** One run per request. A billing page can contain 25 large timelines. */
export async function readAdminSeoTimeline(
  runId: string,
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
) {
  const run = await readSeoRecording(runId, client);
  if (!run) return;
  return withDeliveryTiming(run.taskId, run.timeline);
}

export async function readSeoRecording(
  runId: string,
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
) {
  const row = await readSeoRun(runId, client);
  const timeline = seoAuditTimelineSchema.safeParse(row?.timeline).data;
  return row && timeline ? { ...row, timeline } : undefined;
}

export async function readSeoRun(
  runId: string,
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
) {
  const [row] = await client.$queryRaw<
    {
      artifactAccess: boolean;
      timeline: unknown;
      taskId: string | null;
      auditId: string | null;
      projectId: string | null;
      workspaceId: string | null;
      organizationId: string | null;
    }[]
  >(PrismaRaw.sql`
    SELECT coalesce(t."workspaceId"=w.id AND t.visibility='PUBLIC'
      AND (t."projectId" IS NULL OR t."projectId"=p.id)
      AND (au.id IS NOT NULL OR p.id IS NOT NULL),false) AS "artifactAccess",
      CASE
      WHEN (a.request ? 'fullAuditCost' OR a.request ? 'pendingFullAuditCost')
        AND jsonb_typeof(a.request #> '{fullAuditCostDetail,timeline}')='object'
      THEN a.request #> '{fullAuditCostDetail,timeline}'
      WHEN a.status='failed' OR t.status IN ('FAILED','CANCELED')
      THEN jsonb_build_object('omitted',0,'spans',jsonb_build_array(jsonb_build_object(
        'step', CASE WHEN t.status='CANCELED' THEN 'request.canceled' ELSE 'request.failed' END,
        'failed',true,'startMs',floor(extract(epoch FROM a."createdAt")*1000),
        'endMs',floor(extract(epoch FROM greatest(a."createdAt",coalesce(last_event.at,a."updatedAt")))*1000)
      ))) END AS timeline, a."taskId",a."auditId",a."projectId",
      w.id AS "workspaceId", w."organizationId"
    FROM ${sharedTable("project_seo_analysis")} a
    LEFT JOIN ${sharedTable("seo_audit")} au ON au.id = a."auditId"
    LEFT JOIN ${sharedTable("project")} p ON p.id=coalesce(a."projectId",au."projectId")
    LEFT JOIN ${sharedTable("workspace")} w ON w.id=coalesce(au."workspaceId",p."workspaceId")
    LEFT JOIN ${sharedTable("task")} t ON t.id=a."taskId"
    LEFT JOIN LATERAL (
      SELECT max(e."createdAt") AS at FROM ${sharedTable("taskEvent")} e
      WHERE e."taskId"=t.id AND e.status=t.status AND t.status IN ('FAILED','CANCELED')
    ) last_event ON true
    WHERE a.id = ${runId}::uuid AND ${visibleAudit} AND ${meteredAudit()}
  `);
  return row;
}
