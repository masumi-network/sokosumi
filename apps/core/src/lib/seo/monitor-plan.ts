import { z } from "@hono/zod-openapi";
import { hideSeoAuditRequest, seoFullAuditAutoPages } from "@sokosumi/utils";
import { conflict, unprocessableEntity } from "@/helpers/error";
import { seoAuditTextUnchanged } from "@/helpers/seo-task-execution";
import { toLocalDateKey } from "@/helpers/task-schedule";
import {
  requestSeoAnalysisSchema,
  seoIdSchema,
} from "@/schemas/project-seo.schema";
import {
  SEO_MAX_MONITOR_RUNS,
  type SeoMonitorRule,
  seoMonitorRuleSchema,
} from "@/schemas/project-seo-monitor.schema";
import {
  type SeoLightAuditPrice,
  seoLightAuditPriceSchema,
} from "@/schemas/seo-audit-price.schema";
import type { UpdateTaskScheduleRequest } from "@/schemas/task-schedule.schema";
import { requireSeoFullAuditPriceApproval } from "./analysis-price";
import { seoMonitorRepeat } from "./monitor-cron";

export const SEO_MONITOR_MARKER = "seo_monitor: ";
/** The fixed 09:00 rules of packets saved before a monitor stored its own rule. */
const LEGACY_SEO_MONITOR_CRON = {
  daily: "0 9 * * *",
  weekly: "0 9 * * 1",
} as const;
const planFields = {
  requiresApprovalRecord: z.literal(true).optional(),
  scopeVersion: z.number().int().nonnegative(),
  analysis: requestSeoAnalysisSchema,
  autoPages: z.number().int().min(0).max(seoFullAuditAutoPages(1)).optional(),
  lightAuditPrice: seoLightAuditPriceSchema.optional(),
};
const legacyRuleFields = {
  cadence: z.enum(["daily", "weekly"]),
  timeZone: z.string(),
  targetRunCount: z.number().int().min(1).max(SEO_MAX_MONITOR_RUNS),
};
/** Version 1 belongs to a Project, version 2 to an Audit. */
function ownerVersions<T extends z.ZodRawShape>(fields: T) {
  return z.discriminatedUnion("version", [
    z.object({ version: z.literal(1), ...fields }).strict(),
    z
      .object({ version: z.literal(2), auditId: seoIdSchema, ...fields })
      .strict(),
  ]);
}
const seoMonitorPacketSchema = z.union([
  ownerVersions({ ...planFields, rule: seoMonitorRuleSchema }),
  ownerVersions({
    ...planFields,
    autoPages: z.never().optional(),
    lightAuditPrice: z.never().optional(),
    ...legacyRuleFields,
  }),
]);

export type SeoMonitorPlan = (
  | { version: 1 }
  | { version: 2; auditId: string }
) & {
  requiresApprovalRecord?: true;
  rule: SeoMonitorRule;
  scopeVersion: number;
  analysis: z.infer<typeof requestSeoAnalysisSchema>;
  autoPages?: number;
  lightAuditPrice?: SeoLightAuditPrice;
};

/** The approved plan, with the rule of an older packet read as it ran. */
export function parseSeoMonitorPlan(
  description: string | null,
): SeoMonitorPlan | null {
  if (!description?.startsWith(SEO_MONITOR_MARKER)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(description.slice(SEO_MONITOR_MARKER.length));
  } catch {
    throw new Error("The SEO monitor blueprint is not valid JSON");
  }
  const parsed = seoMonitorPacketSchema.safeParse(raw);
  if (
    !parsed.success ||
    Boolean(parsed.data.analysis.lightAudit) !==
      Boolean(parsed.data.lightAuditPrice) ||
    parsed.data.analysis.scopeId ||
    parsed.data.analysis.setupGoal ||
    parsed.data.analysis.sharedBrief ||
    parsed.data.analysis.searchConsolePropertyId !== undefined ||
    parsed.data.analysis.allowLimitedAudit !== undefined ||
    parsed.data.analysis.includeSitemaps !== undefined ||
    parsed.data.analysis.includePropertyTotals !== undefined ||
    parsed.data.analysis.includePageDiscovery !== undefined ||
    !parsed.data.analysis.pageIds?.length ||
    !parsed.data.analysis.coworkerId
  )
    throw new Error(
      "The SEO monitor blueprint is not a bounded public analysis",
    );
  const data = parsed.data;
  const owner =
    data.version === 2
      ? { version: 2 as const, auditId: data.auditId }
      : { version: 1 as const };
  const rule: SeoMonitorRule =
    "rule" in data
      ? data.rule
      : {
          expr: LEGACY_SEO_MONITOR_CRON[data.cadence],
          timezone: data.timeZone,
          endsMode: "AFTER",
          targetRunCount: data.targetRunCount,
        };
  return {
    ...owner,
    ...(data.requiresApprovalRecord && {
      requiresApprovalRecord: true as const,
    }),
    rule,
    scopeVersion: data.scopeVersion,
    analysis: data.analysis,
    ...(data.autoPages !== undefined && { autoPages: data.autoPages }),
    ...(data.lightAuditPrice && { lightAuditPrice: data.lightAuditPrice }),
  };
}

/** Only a readable v2 packet can start a Run for a saved audit. UUID spelling does not change its owner. */
export function seoMonitorAuditId(description: string | null): string | null {
  try {
    const plan = parseSeoMonitorPlan(description);
    return plan?.version === 2 ? plan.auditId.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The schedule description that stores an approved plan. */
export function seoMonitorDescription(plan: SeoMonitorPlan): string {
  return `${SEO_MONITOR_MARKER}${JSON.stringify(seoMonitorPacketSchema.parse(plan))}`;
}

/** A saved card's summary: its 4,000-character cut can end inside a request line that holds price terms. */
export function savedScheduleSummaryForUser(
  summary: string | null,
): string | null {
  const at = summary?.search(/^seo_(?:audit|crawl_next):/m) ?? -1;
  return seoMonitorDescriptionForUser(
    summary && at >= 0 ? summary.slice(0, at).trimEnd() || null : summary,
  );
}

/**
 * The description a schedule edit writes. An SEO monitor keeps its plan, and a full audit's hidden request line
 * stays when the edit sends back the text a person saw.
 */
export function taskScheduleDescriptionForWrite(
  stored: string | null,
  input: UpdateTaskScheduleRequest,
): string | null | undefined {
  if (isSeoMonitorDescription(stored))
    return seoMonitorDescriptionWithRule(stored, input);
  return seoAuditTextUnchanged(stored, input.description)
    ? undefined
    : input.description;
}

/**
 * The description after an edit of an SEO monitor. An edit replaces the rule only: the pages, the check and its
 * allowance stay as a person approved them, and the rule must be one an SEO monitor may hold.
 */
export function seoMonitorDescriptionWithRule(
  description: string | null,
  {
    expectedRevision: _revision,
    rule,
    ...blueprint
  }: UpdateTaskScheduleRequest,
): string {
  if (!rule || Object.values(blueprint).some((value) => value !== undefined))
    throw conflict(
      "An SEO monitor edit changes only when it runs. Create a new monitor for other pages or checks.",
    );
  // The step goes to the schema as sent, so a step of 1 is refused here: the schedule's columns would keep it
  // while the packet could not, and every Run would then fail the release guard.
  const every = rule.intervalDays != null;
  const parsed = seoMonitorRuleSchema.safeParse({
    expr: rule.expr,
    timezone: rule.timezone,
    intervalDays: rule.intervalDays ?? null,
    anchorAt: every ? (rule.anchorAt ?? null) : null,
    endsMode: rule.endsMode,
    endsOn: rule.endsOn ?? null,
    targetRunCount: rule.targetRunCount ?? null,
  });
  if (!parsed.success)
    throw unprocessableEntity(
      parsed.error.issues[0]?.message ?? "Invalid SEO monitor rule",
    );
  let plan: SeoMonitorPlan | null;
  try {
    plan = parseSeoMonitorPlan(description);
  } catch (error) {
    throw conflict((error as Error).message);
  }
  if (!plan) throw conflict("This schedule is not an SEO monitor");
  return seoMonitorDescription({ ...plan, rule: parsed.data });
}

/** False only for an SEO monitor whose saved plan no longer parses: no Run may start from it. */
export function hasReadableSeoMonitorPlan(description: string | null): boolean {
  try {
    parseSeoMonitorPlan(description);
    return true;
  } catch {
    return false;
  }
}

export function isSeoMonitorDescription(description: string | null): boolean {
  return description?.startsWith(SEO_MONITOR_MARKER) ?? false;
}

/** The check and page count a client needs to write the plan sentence. Null for another schedule or a broken plan. */
export function seoMonitorSummary(
  description: string | null,
  readerIsOwner: boolean,
) {
  try {
    const plan = parseSeoMonitorPlan(description);
    return plan
      ? {
          kind: plan.analysis.kind,
          pageCount: plan.analysis.pageIds?.length ?? 0,
          ...(readerIsOwner &&
            plan.version === 2 &&
            plan.analysis.kind === "audit_full" && {
              auditId: plan.auditId,
            }),
        }
      : null;
  } catch {
    return null;
  }
}

/** English plan sentence for API readers. Web builds its own translated sentence from the rule. */
export function seoMonitorDescriptionForUser(
  description: string | null,
): string | null {
  if (!isSeoMonitorDescription(description))
    return hideSeoAuditRequest(description);
  try {
    const plan = parseSeoMonitorPlan(description)!;
    const checks = {
      page_check: "page checks",
      rankings: "ranking checks",
      links: "link checks",
      audit_lite: "selected SEO checks",
      audit_full: "SEO audits",
    } as const;
    const repeat = seoMonitorRepeat(plan.rule.expr);
    const cadence = plan.rule.intervalDays
      ? `Every ${plan.rule.intervalDays} days:`
      : repeat
        ? `${repeat[0]!.toUpperCase()}${repeat.slice(1)}`
        : "Scheduled";
    const count = plan.analysis.pageIds?.length ?? 0;
    const check = plan.analysis.lightAudit
      ? "Light audits"
      : checks[plan.analysis.kind];
    const ends =
      plan.rule.targetRunCount !== null
        ? `Ends after ${plan.rule.targetRunCount} scheduled runs.`
        : plan.rule.endsOn
          ? `Ends on ${toLocalDateKey(new Date(plan.rule.endsOn), plan.rule.timezone)}.`
          : "Runs until someone stops it.";
    return `${cadence} ${check} for ${count} saved ${count === 1 ? "page" : "pages"}. ${ends} Time zone: ${plan.rule.timezone}.`;
  } catch {
    return "SEO monitor. Review its saved plan before the next scheduled run.";
  }
}

/** New generic schedule writes must approve current pricing too; stored legacy plans keep their terms. */
export function requireSeoMonitorApprovalForWrite(
  description: string | null | undefined,
  previous?: string | null,
  approvedMonitor?: "interactive" | "cmo-subscription",
): void {
  if (
    !isSeoMonitorDescription(description ?? null) ||
    isSeoMonitorDescription(previous ?? null)
  )
    return;
  let plan: SeoMonitorPlan | null;
  try {
    plan = parseSeoMonitorPlan(description ?? null);
  } catch {
    throw unprocessableEntity("The SEO monitor blueprint is not valid");
  }
  if (plan)
    requireSeoFullAuditPriceApproval(
      plan.analysis,
      approvedMonitor === "cmo-subscription",
    );
  if (plan?.analysis.lightAudit && approvedMonitor !== "interactive")
    throw conflict(
      "Start the recurring Light audit from SEO to approve its price.",
    );
  if (plan?.analysis.kind === "audit_full" && !approvedMonitor)
    throw conflict(
      "Start the recurring full audit from SEO to approve its Search Console coverage.",
    );
}
