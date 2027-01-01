"use server";

import type {
  ProjectSeoWorkspace,
  RequestProjectSeoAnalysisRequest,
} from "@sokosumi/core-client";
import {
  SEO_CRAWL_NEXT_MIN_CREDITS,
  SEO_FULL_AUDIT_CREDITS,
  SEO_MARKET_MIN_CREDITS,
} from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { type SeoCommand, seoReviewIdentity } from "@/lib/actions/seo/types";
import {
  CoreApiRequestError,
  toCoreApiActionError,
} from "@/lib/clients/core.client";
import type { SeoOwner } from "@/lib/seo/owner";
import {
  type SeoSearchConsolePropertyChoice,
  seoSearchConsolePropertyChoice,
} from "@/lib/seo/search-console-warning";
import { seoServiceNoRedirect } from "@/lib/services/seo.service";
import { taskScheduleService } from "@/lib/services/task-schedule.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

/** Core verifies the exact approved market bundle. Legacy single-market requests still get their default price here. */
function withFullAuditPrice(
  analysis: RequestProjectSeoAnalysisRequest,
  markets?: Extract<SeoCommand, { kind: "request_analysis" }>["markets"],
): RequestProjectSeoAnalysisRequest {
  // Keep old browsers on their original quote. Core rejects stale caps and invalid markets.
  if (analysis.fullAuditPrice?.version === 2) return analysis;
  if (analysis.kind !== "audit_full") return analysis;
  const { maxCredits } = analysis.fullAuditPrice ?? {};
  const estimate = {
    kind: "estimate",
    version: 1,
    minimumCredits: SEO_FULL_AUDIT_CREDITS,
    ...(maxCredits === undefined ? {} : { maxCredits }),
  } as const;
  return {
    ...analysis,
    fullAuditPrice: markets
      ? {
          ...estimate,
          version: 2,
          marketMinimumCredits: SEO_MARKET_MIN_CREDITS,
          markets,
        }
      : estimate,
  };
}

/** A batch audit refusal can name the focus page that needs its own Search Console property. */
export type SeoActionError = ActionError & {
  propertyChoice?: SeoSearchConsolePropertyChoice;
};

const scheduleRevision = z.number().int().nonnegative();
/** Monitor commands go straight to the Task Schedule routes: check their shape before the id goes into a path. */
const monitorCommandSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("monitor_state"),
      monitorId: z.uuid(),
      action: z.enum(["pause", "resume", "end"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("monitor_run_now"),
      monitorId: z.uuid(),
      expectedRevision: scheduleRevision,
      allowLimitedAudit: z.literal(true).optional(),
      searchConsolePropertyId: z.string().min(1).max(500).optional(),
      analyticsPropertyId: z.string().min(1).max(500).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("monitor_update"),
      monitorId: z.uuid(),
      expectedRevision: scheduleRevision,
      // Core checks the rule itself.
      rule: z.record(z.string(), z.unknown()),
    })
    .strict(),
]);

export const mutateSeo = withSession<
  AuthenticatedRequest & {
    owner: SeoOwner;
    command: SeoCommand;
    briefViewer?: {
      userId: string;
      organizationId: string | null;
      sessionId?: string;
    };
  },
  ActionResultDto<ProjectSeoWorkspace["analyses"] | null, SeoActionError>
>(async ({ owner, command, briefViewer, session }) => {
  if (
    !z
      .object({ kind: z.enum(["audit", "project"]), id: z.uuid() })
      .strict()
      .safeParse(owner).success ||
    !command ||
    (String(command.kind).startsWith("monitor_") &&
      !monitorCommandSchema.safeParse(command).success)
  ) {
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  }
  const reviewIdentity = seoReviewIdentity(command);
  if (
    reviewIdentity &&
    (!briefViewer ||
      briefViewer.userId !== session.user.id ||
      (reviewIdentity === "session" && !briefViewer.sessionId) ||
      (briefViewer.sessionId !== undefined &&
        briefViewer.sessionId !== session.session.id) ||
      briefViewer.organizationId !==
        (session.session.activeOrganizationId ?? null))
  ) {
    return toActionResult(
      err({
        code: CommonErrorCode.UNAUTHORIZED,
        status: 409,
        kind: "seo_viewer_changed",
      }),
    );
  }
  try {
    let analyses: ProjectSeoWorkspace["analyses"] | null = null;
    switch (command.kind) {
      case "add_page":
        await seoServiceNoRedirect.addPage(owner, command.body);
        break;
      case "create_scope":
        await seoServiceNoRedirect.createScope(owner, command.body);
        break;
      case "update_scope":
        await seoServiceNoRedirect.updateScope(
          owner,
          command.scopeId,
          command.body,
        );
        break;
      case "import_audit":
        await seoServiceNoRedirect.importAudit(owner, command.body);
        break;
      case "record_page_change":
        await seoServiceNoRedirect.recordPageChange(owner, command.body);
        break;
      case "save_brand_terms":
        await seoServiceNoRedirect.saveBrandTerms(owner, command.body);
        break;
      case "create_monitor":
        await seoServiceNoRedirect.createMonitor(owner, {
          ...command.body,
          analysis: withFullAuditPrice(command.body.analysis),
        });
        break;
      // A monitor is a Task Schedule: Core checks the same access and revision as on the schedule page.
      case "monitor_state":
        await taskScheduleService.changeScheduleState(
          command.monitorId,
          command.action,
        );
        break;
      case "monitor_run_now":
        await taskScheduleService.runNow(command.monitorId, {
          expectedRevision: command.expectedRevision,
          ...(command.allowLimitedAudit && { allowLimitedAudit: true }),
          ...(command.searchConsolePropertyId && {
            searchConsolePropertyId: command.searchConsolePropertyId,
          }),
          ...(command.analyticsPropertyId && {
            analyticsPropertyId: command.analyticsPropertyId,
          }),
        });
        break;
      case "monitor_update":
        await taskScheduleService.updateSchedule(command.monitorId, {
          expectedRevision: command.expectedRevision,
          rule: command.rule,
        });
        break;
      case "request_analysis": {
        const workspace = await seoServiceNoRedirect.requestAnalysis(
          owner,
          withFullAuditPrice(command.body, command.markets),
        );
        if (command.body.kind === "page_check") analyses = workspace.analyses;
        if (command.body.kind === "audit_full")
          analyses =
            workspace?.analyses?.filter(
              (row) =>
                row.kind === "audit_full" &&
                row.taskId &&
                (row.status === "requested" || row.status === "running"),
            ) ?? null;
        break;
      }
      case "continue_crawl":
        await seoServiceNoRedirect.continueCrawl(owner, {
          continues: command.continues,
          price: {
            kind: "estimate",
            version: 1,
            minimumCredits: SEO_CRAWL_NEXT_MIN_CREDITS,
          },
          idempotencyKey: command.idempotencyKey,
        });
        break;
      case "save_keyword":
        await seoServiceNoRedirect.saveKeyword(owner, command.body);
        break;
      case "save_competitor":
        await seoServiceNoRedirect.saveCompetitor(owner, command.body);
        break;
      case "acknowledge_review":
        await seoServiceNoRedirect.acknowledgeReview(owner, command.body);
        break;
      case "set_review_dismissed":
        await seoServiceNoRedirect.setReviewDismissed(owner, command.body);
        break;
      case "set_action_dismissed":
        await seoServiceNoRedirect.setActionDismissed(owner, {
          actionId: command.actionId,
          observationId: command.observationId,
          dismissed: command.dismissed,
          reason: command.reason,
        });
        break;
      case "create_action_task":
        await seoServiceNoRedirect.createActionTask(owner, command.body);
        break;
      case "sync_statistics":
        await seoServiceNoRedirect.syncStatistics(owner, command.body);
        break;
      default:
        return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    revalidatePath("/seo");
    if (
      command.kind === "create_action_task" ||
      command.kind === "request_analysis" ||
      command.kind === "continue_crawl" ||
      command.kind === "monitor_run_now"
    )
      revalidatePath("/tasks");
    if (command.kind.includes("monitor")) revalidatePath("/schedules");
    return toActionResult(ok(analyses));
  } catch (error) {
    const refusal = toCoreApiActionError(error);
    if (
      command.kind === "request_analysis" ||
      command.kind === "continue_crawl" ||
      command.kind === "create_monitor" ||
      command.kind === "monitor_run_now" ||
      command.kind === "set_action_dismissed" ||
      command.kind === "set_review_dismissed"
    ) {
      const propertyChoice =
        command.kind === "request_analysis" &&
        error instanceof CoreApiRequestError
          ? seoSearchConsolePropertyChoice(refusal.kind, error.details)
          : undefined;
      return toActionResult(
        err({
          code: refusal.code,
          kind: refusal.kind,
          ...(error instanceof CoreApiRequestError && { status: error.status }),
          ...(propertyChoice && { propertyChoice }),
        }),
      );
    }
    return toActionResult(err(refusal));
  }
});
