"use client";

import { Bot } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * Opens an unsent chat draft about the plan of one report. A report for a task audience gets the generic draft,
 * so a shared history never holds the private title of a step.
 */
export function SeoPlanDiscussButton({
  model,
  report,
  firstStep,
}: {
  model: SeoWorkspaceModel;
  report: {
    id: string;
    auditPlanAudience?: "public" | "task";
    auditPlanChatAvailable?: boolean;
  };
  firstStep: string;
}) {
  const ui = useTranslations("App.Seo");
  if (report.auditPlanChatAvailable === false) return null;
  return (
    <Button
      size="sm"
      variant="secondary"
      onClick={() =>
        model.openChat(
          report.auditPlanAudience === "task"
            ? ui("planMessage.discuss")
            : ui("planMessage.discussDraft", { step: firstStep }),
          {
            observationId: report.id,
            audience: report.auditPlanAudience ?? "public",
          },
        )
      }
    >
      <Bot aria-hidden />
      {ui("planMessage.discuss")}
    </Button>
  );
}
