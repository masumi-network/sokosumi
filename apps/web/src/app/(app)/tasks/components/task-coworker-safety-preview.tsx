"use client";

import { CoworkerSpendPolicy } from "@sokosumi/core-client";
import { Shield } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import type { CoworkerOption } from "@/lib/types/coworker";
import type { TaskBudgetState } from "./use-task-budget-state";

interface TaskCoworkerSafetyPreviewProps {
  option: CoworkerOption;
  budget: TaskBudgetState;
}

export function TaskCoworkerSafetyPreview({
  option,
  budget,
}: TaskCoworkerSafetyPreviewProps) {
  const t = useTranslations("App.Tasks.Composer.CoworkerSafety");
  const formatter = useFormatter();
  const capInputId = useId();
  const autoApproveId = useId();

  if (!budget.isThirdPartyCoworker) {
    return null;
  }

  const grant = option.workspaceGrant;
  const isPaused = Boolean(grant?.pausedAt);
  const policyLabel = isPaused
    ? t("policyPaused")
    : grant?.spendPolicy === CoworkerSpendPolicy.CAPPED
      ? t("policyCapped")
      : grant?.spendPolicy === CoworkerSpendPolicy.UNLIMITED
        ? t("policyUnlimited")
        : grant?.spendPolicy === CoworkerSpendPolicy.NONE
          ? t("policyNone")
          : t("policyApproveEach");

  const parsedCap = Number.parseFloat(budget.maxCreditsInput);
  const hasPositiveCap = Number.isFinite(parsedCap) && parsedCap > 0;
  const suggestedLabel =
    budget.suggestedCapCredits !== null
      ? formatter.number(budget.suggestedCapCredits, {
          maximumFractionDigits: 2,
        })
      : null;

  return (
    <section
      aria-label={t("regionLabel")}
      className="bg-muted border-border mt-2.5 rounded-lg border px-3.5 py-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Shield
            aria-hidden
            className="text-muted-foreground size-3.5 shrink-0"
          />
          <span className="text-foreground font-medium">
            {t("thirdPartyHeading", { vendorName: option.vendor.name })}
          </span>
        </div>
        <span className="bg-background text-muted-foreground border-border rounded-full border px-2 py-0.5 text-2xs font-medium">
          {policyLabel}
        </span>
      </div>

      <p className="text-muted-foreground mt-1.5 leading-relaxed">
        {t("canSummary")} · {t("cantSummary")}
      </p>

      <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-end sm:gap-3">
        <label htmlFor={capInputId} className="block space-y-1 sm:w-44">
          <span className="text-foreground block font-medium">
            {t("taskCapLabel")}
          </span>
          <Input
            id={capInputId}
            type="number"
            inputMode="decimal"
            min="0.01"
            step="any"
            value={budget.maxCreditsInput}
            onChange={(event) => budget.setMaxCreditsInput(event.target.value)}
            placeholder={suggestedLabel ?? "10"}
            className="bg-background h-8 text-xs tabular-nums"
          />
          {suggestedLabel ? (
            <span className="text-muted-foreground block text-2xs tabular-nums">
              {t("suggestedCapHint", { credits: suggestedLabel })}
            </span>
          ) : null}
        </label>

        <label
          htmlFor={autoApproveId}
          className="text-foreground flex cursor-pointer items-center gap-2 pb-1 text-xs select-none"
        >
          <input
            id={autoApproveId}
            type="checkbox"
            checked={hasPositiveCap && budget.autoApproveSpendWithinCap}
            disabled={!hasPositiveCap}
            onChange={(event) =>
              budget.setAutoApproveSpendWithinCap(event.target.checked)
            }
            className="size-3.5 rounded"
          />
          <span>{t("autoApproveWithinCap")}</span>
        </label>
      </div>
    </section>
  );
}
