import { z } from "@hono/zod-openapi";
import {
  experimentSummarySchema,
  seoExperimentSchema,
} from "./experiment.schema";
import {
  seoFullAuditCostDetailSchema,
  seoFullAuditCostSchema,
  seoFullAuditRecoverySchema,
} from "./seo-audit-price.schema";
import { seoRecheckSummarySchema } from "./seo-recheck.schema";

export const SEO_ALERTS_PAGE_SIZE = 25;
export const SEO_PAGE_FAILURE_PERCENT = 25;
export const SEO_IMPORT_GRACE_MINUTES = 15;
// seo-bot DELIVERY_DEADLINE_MS, measured conservatively from the worker’s RUNNING event.
export const SEO_WORKER_DEADLINE_MINUTES = 120;
/** Longest stored failure text one alert carries. Worker messages can be long stack traces. */
export const SEO_ALERT_MESSAGE_MAX = 1000;
/** Most failed page URLs one alert lists. */
export const SEO_ALERT_FAILED_PAGES_MAX = 10;
/** Longest note staff can store when they mark an alert handled. */
export const SEO_ALERT_NOTE_MAX = 500;
/**
 * Sort keys for the three lists. A list ignores a key it has no column for and
 * keeps its default order. Each key maps to a fixed SQL expression in the service.
 */
export const ADMIN_SEO_ALERT_SORTS = [
  "at",
  "severity",
  "customer",
  "pages",
  "status",
  "provider",
  "charged",
  "cost",
] as const;
export const adminSeoAlertQuery = z.object({
  view: z.enum(["counts", "connections", "billing"]).optional(),
  period: z.enum(["7", "30", "90", "all"]).default("30"),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  /** Audit runs only: show one severity. The counts stay over all severities. */
  severity: z.enum(["critical", "warning", "info"]).optional(),
  sort: z.enum(ADMIN_SEO_ALERT_SORTS).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  /**
   * Audit runs only. `open` hides handled alerts, `handled` shows only them,
   * `reopened` shows the open alerts staff handled before a newer run, a new reason,
   * or a new event on an alerting run;
   * the severity counts and `total` follow it. Absent: every alert.
   */
  state: z.enum(["open", "handled", "reopened"]).optional(),
});
const count = z.number().int().nonnegative();
const seoAlertHandling = z.object({
  at: z.iso.datetime(),
  byName: z.string().nullable(),
  note: z.string().max(SEO_ALERT_NOTE_MAX).nullable(),
});
/** Why a stored handling no longer holds: a newer alerting run, a reason staff did not see, or a new event. */
export const SEO_ALERT_REOPEN_CAUSES = [
  "newRun",
  "newReason",
  "newEvent",
] as const;
const seoAlertReopened = seoAlertHandling.extend({
  cause: z.enum(SEO_ALERT_REOPEN_CAUSES),
});
const workspaceReference = {
  workspaceId: z.uuid().nullable(),
  workspaceOrganizationSlug: z.string().nullable(),
  workspaceUserId: z.string().nullable(),
  /** The organization name, or the owner's name for a personal workspace. */
  workspaceName: z.string().nullable(),
};
/** The audit a row belongs to, in words staff recognise. */
const auditReference = {
  /** The audit name, or the Project name for a Project-only analysis. */
  auditName: z.string().nullable(),
  /** The Project website. An audit without a Project has none. */
  siteUrl: z.string().nullable(),
};
const person = {
  requesterId: z.string().nullable(),
  requesterName: z.string().nullable(),
  requesterEmail: z.string().nullable(),
};
export const adminSeoAlertReason = z.enum([
  "priceUnverified",
  "priceUnpaid",
  "dataBudgetExceeded",
  "priceReceiptPending",
  "priceNeedsCredits",
  "priceRetry",
  "workerOverdue",
  "workerFailed",
  "auditFailed",
  "reportRejected",
  "pageException",
  "pageFailureRate",
  "seasonalFailed",
  "explorationFailed",
  "investigationFailed",
  "speedPagesFailed",
  "editorialGemini",
  "editorialCodex",
  "editorialValidation",
  "webRiskNotRun",
  "webRiskFailed",
  "lighthouseFailed",
  "reportMissing",
  "gscDisconnected",
  "gscProperty",
  "gscUnavailable",
  "gscSkipped",
]);
export const adminSeoBillingRow = z.object({
  id: z.uuid(),
  taskId: z.string().nullable(),
  auditId: z.uuid().nullable(),
  projectId: z.uuid().nullable(),
  workspaceId: z.uuid().nullable(),
  workspaceName: z.string().nullable(),
  workspaceOrganizationSlug: z.string().nullable(),
  workspaceUserId: z.string().nullable(),
  ...auditReference,
  at: z.iso.datetime(),
  status: z.enum([
    "inProgress",
    "receiptsPending",
    "needsCredits",
    "retrying",
    "settled",
    "closed",
    "abandoned",
    "unverified",
  ]),
  approvedMaxCredits: count.nullable(),
  attemptedCredits: z.number().nonnegative().nullable(),
  dataBudgetUsd: z.number().nonnegative().nullable(),
  chargedCredits: z.number().nonnegative().nullable(),
  cost: seoFullAuditCostSchema.nullable(),
  hasTimeline: z.boolean().optional(),
  reportFormats: z
    .array(z.enum(["pdf", "markdown", "json"]))
    .max(3)
    .optional(),
  experiment: seoExperimentSchema.optional(),
  recheck: seoRecheckSummarySchema.optional(),
  costDetail: z.union([seoFullAuditCostDetailSchema, z.null()]).optional(),
  recovery: z.union([seoFullAuditRecoverySchema, z.null()]).optional(),
});

export const adminSeoAlerts = z
  .object({
    total: count,
    critical: count,
    warning: count,
    info: count,
    /** Handled alerts in the period, whatever `state` the query asked for. */
    handled: count,
    /** Open alerts in the period that staff handled before, whatever `state` the query asked for. */
    reopened: count,
    pageSize: count,
    failurePercent: count,
    importGraceMinutes: count,
    billingTotal: count,
    pricingAttention: count,
    billing: z.array(adminSeoBillingRow),
    experiments: z.array(experimentSummarySchema).optional(),
    connectionTotal: count,
    reconnect: count,
    connections: z.array(
      z.object({
        id: z.uuid(),
        ...workspaceReference,
        userId: z.string(),
        userName: z.string().nullable(),
        userEmail: z.string().nullable(),
        provider: z.enum(["ga4", "search_console"]),
        status: z.enum(["NEEDS_RECONNECT", "DISCONNECTED"]),
        at: z.iso.datetime(),
        /** Full audits this person requested in this workspace. Each one reads this connection. */
        auditCount: count,
      }),
    ),
    items: z.array(
      z.object({
        id: z.uuid(),
        ...workspaceReference,
        auditId: z.uuid().nullable(),
        projectId: z.uuid().nullable(),
        taskId: z.string().nullable(),
        at: z.iso.datetime(),
        severity: z.enum(["critical", "warning", "info"]),
        /** Every reason of every run in `runs`, in the fixed order of `adminSeoAlertReason`. */
        reasons: z.array(adminSeoAlertReason).min(1),
        /** The newest run. Its evidence fills this row, and marking the alert handled covers it. */
        runId: z.uuid(),
        /** Every run of this audit that alerts now, newest first. `severity` and `at` cover them all. */
        runs: z
          .array(
            z.object({
              /** The run id. It keys the run's notification when the run has no Task. */
              id: z.uuid(),
              taskId: z.string().nullable(),
              at: z.iso.datetime(),
              severity: z.enum(["critical", "warning", "info"]),
              reasons: z.array(adminSeoAlertReason).min(1),
            }),
          )
          .min(1),
        /**
         * Staff marked this alert handled for the newest run and the reasons it had then.
         * A newer run, a new reason, or a new event on an alerting run opens the alert again and sets this to null.
         */
        handled: z.union([seoAlertHandling, z.null()]),
        /** The handling staff gave before this alert opened again. Null while handled or never handled. */
        reopened: z.union([seoAlertReopened, z.null()]),
        failedPages: count,
        attemptedPages: count,
        ...auditReference,
        ...person,
        kind: z.enum(["full", "light"]),
        /** When the run was requested. `at` is its last event. */
        startedAt: z.iso.datetime(),
        taskName: z.string().nullable(),
        taskStatus: z.string().nullable(),
        /** Why Core failed the run, as stored. Customers read this field too, so it holds only fixed sentences. */
        failureReason: z.string().max(SEO_ALERT_MESSAGE_MAX).nullable(),
        /** The comment of the Task's last FAILED event, written by the worker. */
        workerMessage: z.string().max(SEO_ALERT_MESSAGE_MAX).nullable(),
        /** Approved pages that started and failed, from the imported report. The worker's note text stays out: it can hold a stack trace. */
        failedPageUrls: z.array(z.string()).max(SEO_ALERT_FAILED_PAGES_MAX),
        /** The requester's Search Console connection in this workspace now. Null: none stored. */
        searchConsole: z.union([
          z.object({
            status: z.string(),
            since: z.iso.datetime(),
          }),
          z.null(),
        ]),
      }),
    ),
  })
  .openapi("AdminSeoAlerts");

export const adminSeoAlertParams = z.object({
  id: z.uuid().openapi({
    param: { name: "id", in: "path" },
    description:
      "Alert id: the audit id, or the analysis id of a Project-only run",
  }),
});
/** A handling time. PostgreSQL has no year 0000, so it fails here as a 422, not in the query as a 500. */
const seenAtSchema = z.iso
  .datetime()
  .refine(
    (value) => !value.startsWith("0000"),
    "Year 0000 is not a valid time",
  );
export const adminSeoAlertHandledBody = z.object({
  /** The newest run staff saw. A newer run opens the alert again. */
  runId: z.uuid(),
  /** The reasons staff saw. A reason outside this list opens the alert again. */
  reasons: z
    .array(adminSeoAlertReason)
    .min(1)
    .max(adminSeoAlertReason.options.length),
  note: z.string().trim().max(SEO_ALERT_NOTE_MAX).nullable().optional(),
  /** The `at` of the handling staff saw, or null when they saw none. A different stored handling refuses the save. */
  seenAt: seenAtSchema.nullable().optional(),
});
/** Reopen deletes only the handling staff saw: the `at` of the handled or reopened handling on the page. */
export const adminSeoAlertReopenQuery = z.object({
  seenAt: seenAtSchema,
});
