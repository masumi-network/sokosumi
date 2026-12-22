"use client";

import type { ProjectSeoPage } from "@sokosumi/core-client";
import { ChevronDown, Play } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { SEO_BRIEF_ACTIONS, SEO_BRIEF_PAGE_LIMIT } from "./seo-brief-model";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { useSeoSetupGoal } from "./use-seo-setup-goal";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const AUTOMATIC = "automatic";
const ACTION_FIELD = "seo-setup-action";

export function SeoSetupGoal({
  model,
  page,
  full,
}: {
  model: SeoWorkspaceModel;
  page: ProjectSeoPage;
  full: boolean;
}) {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  const advanced = useRef<HTMLButtonElement>(null);
  const goal = useSeoSetupGoal(model, page.id, full);
  const label = (action: string) =>
    t(`brief.actions.${action.replaceAll(" ", "_")}`);
  const suggestion =
    model.setupGoalSuggestion?.pageId === page.id
      ? model.setupGoalSuggestion
      : null;
  const canRun = model.data.availableActions.canRequestAnalysis;
  const collapsedSummary = goal.action
    ? t(goal.share ? "setup.goal.selected" : "setup.goal.private", {
        goal: label(goal.action),
      })
    : full
      ? t("setup.goal.automatic")
      : null;
  return (
    <div className="grid min-w-0 max-w-sm grid-cols-1 gap-3">
      {model.inspectingPage ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t("analysis.mapSearching")}
        </p>
      ) : suggestion &&
        (suggestion.primaryLocale ||
          suggestion.sitemapUrl ||
          goal.suggested) ? (
        <div className="space-y-0.5 text-sm">
          <p className="font-medium">{t("setup.goal.detected")}</p>
          <p className="text-muted-foreground">
            {[
              suggestion.primaryLocale &&
                new Intl.DisplayNames([locale], { type: "language" }).of(
                  suggestion.primaryLocale,
                ),
              suggestion.sitemapUrl && t("analysis.mapDetected"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {suggestion.audience && !model.brief.data?.revision && (
            <p className="break-words">{suggestion.audience}</p>
          )}
        </div>
      ) : null}
      {suggestion &&
      model.brief.data &&
      (suggestion.audience || suggestion.role || suggestion.objective) ? (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="-ms-3 h-auto justify-self-start whitespace-normal text-start"
          onClick={() => model.setDialog("brief")}
        >
          {t("setup.goal.reviewBrief")}
        </Button>
      ) : null}
      {!model.setupGoalAdvanced && collapsedSummary ? (
        <p className="text-muted-foreground text-sm">{collapsedSummary}</p>
      ) : null}
      <Collapsible
        open={model.setupGoalAdvanced}
        onOpenChange={model.setSetupGoalAdvanced}
      >
        {/* The fold is a quiet disclosure, as "Change options" of the run dialog: the Run button under it leads. */}
        <CollapsibleTrigger ref={advanced} asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="group -ms-2 text-muted-foreground"
          >
            {t("setup.goal.advanced")}
            <ChevronDown
              aria-hidden
              className="size-3.5 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="grid min-w-0 gap-3 pt-2">
          {goal.canEdit ? (
            <>
              {model.data.scope.pageIds.length > 1 ? (
                <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
                  <bdi>{page.url}</bdi>
                </p>
              ) : null}
              <SeoField id={ACTION_FIELD} label={t("setup.goal.question")}>
                <SeoSelect
                  id={ACTION_FIELD}
                  value={goal.action ?? AUTOMATIC}
                  onValueChange={(value) =>
                    goal.choose(
                      SEO_BRIEF_ACTIONS.find((action) => action === value) ??
                        null,
                    )
                  }
                  options={[
                    {
                      value: AUTOMATIC,
                      label: t("setup.goal.autoOption"),
                    },
                    ...SEO_BRIEF_ACTIONS.map((value) => ({
                      value,
                      label: label(value),
                    })),
                  ]}
                />
              </SeoField>
              {canRun && full && goal.action ? (
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="seo-setup-share"
                    checked={goal.share}
                    aria-describedby="seo-setup-share-details"
                    onCheckedChange={(value) => goal.setShare(value === true)}
                  />
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor="seo-setup-share">
                      {t("setup.goal.include")}
                    </Label>
                    <p
                      className="text-muted-foreground text-sm [overflow-wrap:anywhere]"
                      id="seo-setup-share-details"
                    >
                      {t("setup.goal.shareDetails", {
                        url: page.url,
                        goal: [
                          goal.role && t(`brief.roles.${goal.role}`),
                          label(goal.action),
                        ]
                          .filter(Boolean)
                          .join(" · "),
                      })}
                    </p>
                  </div>
                </div>
              ) : null}
              {goal.changed ? (
                <p role="status" className="text-muted-foreground text-sm">
                  {t(
                    !canRun
                      ? "setup.goal.pausedDraft"
                      : full
                        ? "setup.goal.draft"
                        : "setup.goal.freeDraft",
                  )}
                </p>
              ) : null}
            </>
          ) : model.brief.error ? (
            <div role="alert" className="space-y-1 text-sm">
              <p>{t("brief.readFailed")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  // Retry disappears on success. Keep keyboard focus in the disclosure.
                  advanced.current?.focus();
                  void model.brief.reload();
                }}
              >
                {t("brief.retry")}
              </Button>
            </div>
          ) : goal.atPageLimit ? (
            <div className="space-y-1 text-sm">
              <p>{t("brief.pageLimit", { count: SEO_BRIEF_PAGE_LIMIT })}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => model.setDialog("brief")}
              >
                {t("brief.edit")}
              </Button>
            </div>
          ) : (
            <p role="status" className="text-muted-foreground text-sm">
              {t(
                model.brief.data
                  ? canRun
                    ? "setup.goal.unavailable"
                    : "setup.goal.pausedUnavailable"
                  : "loading",
              )}
            </p>
          )}
        </CollapsibleContent>
      </Collapsible>
      {canRun ? (
        <Button
          type="button"
          variant="primary"
          size="sm"
          className="h-auto min-h-8 max-w-full justify-self-start whitespace-normal"
          onClick={goal.review}
        >
          <Play />
          {t(full ? "runFullAudit" : "runPageCheck")}
        </Button>
      ) : null}
    </div>
  );
}
