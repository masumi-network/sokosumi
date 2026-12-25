"use client";

import type { ProjectSeoPage } from "@sokosumi/core-client";
import { ChevronDown, Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { SEO_BRIEF_ACTIONS, SEO_BRIEF_PAGE_LIMIT } from "./seo-brief-model";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoMarketPreview } from "./seo-market-preview";
import { SeoSecondaryGoal } from "./seo-secondary-goal";
import { SeoGoalHeadline, SeoSetupStatus } from "./seo-setup-review";
import type { useSeoSetupGoal } from "./use-seo-setup-goal";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const AUTOMATIC = "automatic";
const ACTION_FIELD = "seo-setup-action";

export function SeoSetupGoal({
  model,
  page,
  goal,
  full,
}: {
  model: SeoWorkspaceModel;
  page: ProjectSeoPage;
  goal: ReturnType<typeof useSeoSetupGoal>;
  full: boolean;
}) {
  const t = useTranslations("App.Seo");
  const advanced = useRef<HTMLButtonElement>(null);
  const label = (action: string) =>
    t(`brief.actions.${action.replaceAll(" ", "_")}`);
  const suggestion =
    model.setupGoalSuggestion?.pageId === page.id
      ? model.setupGoalSuggestion
      : null;
  const canRun = model.data.availableActions.canRequestAnalysis;
  const severalPages = model.data.scope.pageIds.length > 1;
  // The role is shared with the goal, so the line names both.
  const summary = goal.action
    ? t("setup.goal.selected", {
        goal: [goal.role && t(`brief.roles.${goal.role}`), label(goal.action)]
          .filter(Boolean)
          .join(" · "),
      })
    : full
      ? t("setup.goal.automatic")
      : null;
  return (
    <div className="@container grid min-w-0 max-w-md grid-cols-1 gap-3">
      {summary || severalPages ? (
        <div className="grid min-w-0 gap-2">
          {severalPages ? (
            <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
              <bdi>{page.url}</bdi>
            </p>
          ) : null}
          {summary &&
            (goal.action ? (
              <SeoGoalHeadline
                goal={model.setupGoalAdvanced ? undefined : goal}
              >
                {summary}
              </SeoGoalHeadline>
            ) : (
              <SeoSetupStatus found={false}>{summary}</SeoSetupStatus>
            ))}
        </div>
      ) : null}
      {model.inspectingPage ? (
        <SeoSetupStatus found={false}>
          {t("analysis.mapSearching")}
        </SeoSetupStatus>
      ) : (
        <SeoMarketPreview model={model} editable={full} />
      )}
      {suggestion?.audience && !model.brief.data?.revision ? (
        <p className="text-sm break-words">{suggestion.audience}</p>
      ) : null}
      {suggestion &&
      model.brief.data &&
      (suggestion.audience || suggestion.role || suggestion.objective) ? (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="h-auto justify-self-start px-0 whitespace-normal text-start"
          onClick={goal.editBrief}
        >
          {t("setup.goal.reviewBrief")}
        </Button>
      ) : null}
      <Collapsible
        className="flex flex-col gap-2 pt-1 @min-[20rem]:flex-row @min-[20rem]:flex-wrap"
        open={model.setupGoalAdvanced}
        onOpenChange={model.setSetupGoalAdvanced}
      >
        <CollapsibleTrigger ref={advanced} asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="group h-auto min-h-10 max-w-full py-1.5 whitespace-normal @min-[20rem]:min-h-8"
          >
            {t("setup.goal.advanced")}
            <ChevronDown
              aria-hidden
              className="size-3.5 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="grid min-w-0 basis-full gap-3 py-1">
          {goal.canEdit ? (
            <>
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
              {goal.chooseSecondary && (
                <SeoSecondaryGoal page={goal} onChange={goal.chooseSecondary} />
              )}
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
        {canRun ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            className="h-auto min-h-10 max-w-full py-1.5 whitespace-normal @min-[20rem]:min-h-8"
            onClick={goal.review}
          >
            <Play />
            {t(full ? "runFullAudit" : "runPageCheck")}
          </Button>
        ) : null}
      </Collapsible>
    </div>
  );
}
