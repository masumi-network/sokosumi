"use client";

import type { SeoAuditBrief } from "@sokosumi/core-client";
import { Plus } from "lucide-react";
import { useTimeZone, useTranslations } from "next-intl";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import { seoResultFormat } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoBriefOutcomes } from "./seo-brief-outcomes";
import {
  SeoActionOutcome,
  SeoGoalInvestigation,
} from "./seo-goal-investigation";
import { SeoPageLink, seoSiteUrl } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

function useBriefState(model: SeoWorkspaceModel, brief = model.brief?.data) {
  // No brief and no failed read: the read is still running, so its button would not know its own label.
  const loading = brief === undefined && !model.brief?.error;
  // A failed read without a saved brief: the button retries the read instead of opening an empty editor.
  const failed = !brief?.revision && Boolean(model.brief?.error);
  const retrying = loading && model.brief?.retrying;
  const pageGoals = (brief?.pages ?? []).flatMap((goal) => {
    if (
      !model.data.scope.pageIds.includes(goal.pageId) ||
      (!goal.role && !goal.action)
    )
      return [];
    const page = model.data.pages.find((p) => p.id === goal.pageId);
    return page ? [{ page, goal }] : [];
  });
  return { brief, loading, failed, retrying, pageGoals };
}

/** Compact inline button for the Run full audit controls strip: "+ Add brief" or "Brief: <objective>". */
export function SeoBriefControl({
  model,
  brief: briefProp,
  edit,
}: {
  model: SeoWorkspaceModel;
  brief?: SeoAuditBrief;
  edit: () => void;
}) {
  const t = useTranslations("App.Seo");
  const { brief, loading, failed, retrying } = useBriefState(model, briefProp);
  if (loading && !retrying) {
    return (
      <span role="status" className="text-muted-foreground text-xs">
        {t("brief.loading")}
      </span>
    );
  }
  if (!model.data.availableActions.canEdit) {
    if (!brief?.revision) return null;
    return (
      <span
        title={brief.outcome ?? undefined}
        className="border-border bg-muted text-foreground inline-flex min-h-8 max-w-full items-center rounded-md border px-2.5 text-xs font-medium"
      >
        <span className="truncate">
          {brief.objective
            ? t("brief.compactSaved", {
                objective: t(`brief.objectives.${brief.objective}`),
              })
            : t("brief.title")}
        </span>
      </span>
    );
  }
  if (failed || retrying) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="min-h-10 text-xs md:min-h-8"
        loading={retrying}
        onClick={() => void model.brief?.reload()}
      >
        {t("brief.retry")}
      </Button>
    );
  }
  if (brief?.revision) {
    return (
      <Button
        type="button"
        size="sm"
        variant="secondary"
        title={brief.outcome ?? undefined}
        className="border-border min-h-10 max-w-full text-xs md:min-h-8"
        onClick={edit}
      >
        <span className="truncate">
          {brief.objective
            ? t("brief.compactSaved", {
                objective: t(`brief.objectives.${brief.objective}`),
              })
            : t("brief.edit")}
        </span>
      </Button>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="min-h-10 gap-1.5 text-xs md:min-h-8"
      onClick={edit}
    >
      <Plus className="size-3.5" />
      {t("brief.add")}
    </Button>
  );
}

function SeoBriefShareFieldset({
  model,
  brief,
  pageGoals,
  setupGoal,
  onShareChange,
  compact = false,
}: {
  model: SeoWorkspaceModel;
  brief: SeoAuditBrief;
  pageGoals: ReturnType<typeof useBriefState>["pageGoals"];
  setupGoal?: { pageId: string; revision: number } | null;
  onShareChange?: () => void;
  compact?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const helpId = useId();
  return (
    <fieldset
      key={`${brief.revision}:${model.setupScopeKey}:${model.setupGoalPageId ?? ""}`}
      className={cn(
        "space-y-2",
        compact ? "border-border rounded-lg border p-3.5" : "mt-3",
      )}
    >
      <legend
        className={cn("font-medium", compact ? "px-1 text-xs" : "text-sm")}
      >
        {t("brief.share")}
      </legend>
      <p
        id={helpId}
        className={cn("text-muted-foreground", compact ? "text-xs" : "text-sm")}
      >
        {t("brief.shareHelp")}
      </p>
      <input type="hidden" name="sharedBriefRevision" value={brief.revision} />
      {pageGoals.map(({ page, goal }) => (
        <div key={page.id} className="flex items-start gap-2">
          <Checkbox
            name="sharedGoalPage"
            value={page.id}
            id={`seo-goal-${page.id}`}
            defaultChecked={
              setupGoal?.pageId === page.id &&
              setupGoal.revision === brief.revision
            }
            onCheckedChange={onShareChange}
            aria-describedby={helpId}
          />
          <Label htmlFor={`seo-goal-${page.id}`} className="grid min-w-0 gap-1">
            <span className="break-all">{page.url}</span>
            <span
              className={cn(
                "text-muted-foreground font-normal",
                compact ? "text-xs" : "text-sm",
              )}
            >
              {[
                goal.role && t(`brief.roles.${goal.role}`),
                goal.action &&
                  t(`brief.actions.${goal.action.replaceAll(" ", "_")}`),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </Label>
        </div>
      ))}
    </fieldset>
  );
}

/** Page-goal sharing checkboxes and brief read error rendered below the compact controls strip when present. */
export function SeoBriefDetails({
  model,
  brief: briefProp,
  setupGoal,
  onShareChange,
}: {
  model: SeoWorkspaceModel;
  brief?: SeoAuditBrief;
  setupGoal?: { pageId: string; revision: number } | null;
  onShareChange?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const { brief, failed, pageGoals } = useBriefState(model, briefProp);
  if (!failed && !pageGoals.length) return null;
  return (
    <div className="space-y-2">
      {failed ? (
        <p role="alert" className="text-muted-foreground text-xs">
          {t("brief.readFailed")}
        </p>
      ) : null}
      {!!pageGoals.length && brief ? (
        <SeoBriefShareFieldset
          model={model}
          brief={brief}
          pageGoals={pageGoals}
          setupGoal={setupGoal}
          onShareChange={onShareChange}
          compact
        />
      ) : null}
    </div>
  );
}

export function SeoBriefSummary({
  model,
  brief: briefProp,
  edit,
  setupGoal,
  onShareChange,
}: {
  model: SeoWorkspaceModel;
  brief?: SeoAuditBrief;
  edit: () => void;
  setupGoal?: { pageId: string; revision: number } | null;
  onShareChange?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const { brief, loading, failed, retrying, pageGoals } = useBriefState(
    model,
    briefProp,
  );
  return (
    <section className="space-y-1 border-t pt-3" aria-label={t("brief.title")}>
      <h3 className="text-sm font-medium">{t("brief.title")}</h3>
      {brief?.revision ? (
        <>
          {brief.objective && (
            <p className="text-sm">
              {t("brief.objective")}: {t(`brief.objectives.${brief.objective}`)}
            </p>
          )}
          {brief.outcome && (
            <p className="text-sm break-words">{brief.outcome}</p>
          )}
        </>
      ) : !pageGoals.length ? (
        loading ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t("brief.loading")}
          </p>
        ) : failed ? (
          <p role="alert" className="text-muted-foreground text-sm">
            {t("brief.readFailed")}
          </p>
        ) : (
          <p className="text-muted-foreground text-sm">{t("brief.empty")}</p>
        )
      ) : null}
      {model.data.availableActions.canEdit && (!loading || retrying) ? (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="h-auto px-0"
          loading={retrying}
          onClick={failed ? () => void model.brief?.reload() : edit}
        >
          {brief?.revision
            ? t("brief.edit")
            : failed || retrying
              ? t("brief.retry")
              : t("brief.add")}
        </Button>
      ) : null}
      {!!pageGoals.length && brief && (
        <SeoBriefShareFieldset
          model={model}
          brief={brief}
          pageGoals={pageGoals}
          setupGoal={setupGoal}
          onShareChange={onShareChange}
        />
      )}
    </section>
  );
}

export function SeoBriefPagePriority({
  model,
  pageId,
}: {
  model: SeoWorkspaceModel;
  pageId?: string;
}) {
  const t = useSeoResultTranslations("App.Seo.brief");
  const brief = model.brief?.data;
  const priority = brief?.priorities?.find((item) =>
    pageId
      ? item.pageId === pageId
      : model.data.scope.pageIds.includes(item.pageId) &&
        (!model.filters?.pageId || model.filters.pageId === item.pageId),
  );
  const page = model.data.pages.find((item) => item.id === priority?.pageId);
  if (!priority || !page) return null;
  return (
    <section
      lang="en"
      aria-label={t("priority")}
      className={cn("space-y-2 text-sm", !pageId && HOLDER_CLASS)}
    >
      <h3 className={cn("font-semibold", !pageId && "px-2 pt-1")}>
        {t("priority")}
      </h3>
      <div className={cn("space-y-2", !pageId && [HOLDER_ITEM_CLASS, "p-3"])}>
        {!pageId && (
          <SeoPageLink
            url={page.url}
            label={page.label}
            site={seoSiteUrl(model.data)}
          />
        )}
        <div className="space-y-1">
          <h4 className="font-medium">{t("nextStep")}</h4>
          <p className="break-words">{priority.nextStep}</p>
        </div>
        {!!priority.why.length && (
          <div className="space-y-1">
            <h4 className="text-muted-foreground font-medium">{t("why")}</h4>
            <ul className="text-muted-foreground list-disc space-y-1 ps-5">
              {priority.why.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
        )}
        {pageId && brief && (brief.audience || brief.constraints) && (
          <dl className="space-y-2 border-t pt-2">
            {(["audience", "constraints"] as const).map((field) =>
              brief[field] ? (
                <div key={field}>
                  <dt className="text-muted-foreground font-medium">
                    {t(field)}
                  </dt>
                  <dd
                    dir="auto"
                    lang=""
                    className="whitespace-pre-wrap break-words"
                  >
                    {brief[field]}
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
        )}
      </div>
    </section>
  );
}

export function SeoBriefFollowUp({
  followUp,
  strategyCompletedAt,
}: {
  followUp: SeoAuditBrief["followUps"][number];
  strategyCompletedAt?: Date;
}) {
  const t = useSeoResultTranslations("App.Seo.brief");
  const timeZone = useTimeZone();
  return (
    <section lang="en" className="space-y-1.5 text-sm">
      <h3 className="font-semibold">{t("followUp")}</h3>
      <p>{t(`followUps.${followUp.status}`)}</p>
      {followUp.changedAt && (
        <p className="text-muted-foreground">
          {t("recordedChange", {
            date: seoResultFormat.dateTime(new Date(followUp.changedAt), {
              dateStyle: "medium",
              timeZone,
            }),
          })}
        </p>
      )}
      {followUp.lastCrawlAt && (
        <p className="text-muted-foreground">
          {t("lastCrawl", {
            date: seoResultFormat.dateTime(new Date(followUp.lastCrawlAt), {
              dateStyle: "medium",
              timeZone,
            }),
          })}
        </p>
      )}
      {followUp.indexReview && followUp.indexReview !== "unknown" && (
        <p>{t(`indexReview.${followUp.indexReview}`)}</p>
      )}
      {followUp.goalInvestigation && (
        <SeoGoalInvestigation control={followUp.goalInvestigation} />
      )}
      {strategyCompletedAt && (
        <SeoActionOutcome
          completedAt={strategyCompletedAt}
          followUp={followUp}
        />
      )}
      <SeoBriefOutcomes followUp={followUp} />
    </section>
  );
}
