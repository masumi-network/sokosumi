"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { ArrowUpRight, ClipboardPlus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { seoOverviewModel } from "./seo-overview-model";
import {
  canDraftSeoAction,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** What the check found, where an issue is behind the action; else the effect of the fix. */
export function SeoActionFinding({
  action,
  model,
}: {
  action: ProjectSeoAction;
  model: SeoWorkspaceModel;
}) {
  return useSeoActionFinding(action, model);
}

export function useSeoActionFinding(
  action: ProjectSeoAction,
  model: SeoWorkspaceModel,
): string {
  const t = useSeoResultTranslations("App.Seo");
  const problem = seoOverviewModel(model.data).actionProblem(action);
  if (action.decision) return action.why;
  return problem
    ? t("actions.problem", {
        // Plain words in a running line: the tag is for the title of an issue row.
        check: problem.check,
        found: problem.found,
      })
    : action.expectedEffect;
}

/** The action's Task: a link once it exists, else the button that drafts it for an editor. */
export function SeoActionTaskButton({
  action,
  model,
  className,
}: {
  /** A page Action, or the site index Action of the private Search Console read. */
  action: Pick<ProjectSeoAction, "id" | "observationId" | "taskId" | "status">;
  model: SeoWorkspaceModel;
  className?: string;
}) {
  const t = useTranslations("App.Seo");
  const now = useSeasonalClock(action.id.startsWith("seasonal:"));
  const [creating, setCreating] = useState(false);
  return action.taskId ? (
    <Button asChild size="sm" variant="outline" className={className}>
      <Link href={`/tasks/${encodeURIComponent(action.taskId)}`}>
        <ArrowUpRight />
        {t("openTask")}
      </Link>
    </Button>
  ) : canDraftSeoAction(model.data, action, now) ? (
    <Button
      size="sm"
      // Outlined, not the brand fill or flat grey: a draft is a quiet step the owner reviews later (owner, 2026-11-13).
      variant="outline"
      className={className}
      loading={creating}
      disabled={model.pending && !creating}
      onClick={async () => {
        setCreating(true);
        try {
          await model.createActionTask(action);
        } finally {
          setCreating(false);
        }
      }}
    >
      <ClipboardPlus />
      {t("actions.createTask")}
    </Button>
  ) : null;
}
