"use client";

import {
  CalendarClock,
  ChevronDown,
  CircleAlert,
  Clock,
  Loader2,
  Play,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { seoRunAction } from "./seo-setup-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The secondary button, one surface up: in dark its own fill is the card's colour, in light only one step off, so
 * on the checks card it would read as bare text. The owner chose the secondary look over the brand fill (2026-11-13).
 */
const SECONDARY_ON_CARD_CLASS = "bg-quaternary hover:bg-tertiary";

/**
 * The main button opens the default run for the selection: the full audit where these pages allow one, else the Light
 * audit, else the free page check. The adjacent menu lists the other one-off checks, and under a divider the schedule
 * form. Each opens a form for review before submitting.
 */
export function SeoRunButton({
  model,
  run,
  ready,
  describedBy,
  unavailable,
}: {
  model: SeoWorkspaceModel;
  run: NonNullable<ReturnType<typeof seoRunAction>>;
  /** The pages loaded and the dates are right: a press opens the form. */
  ready: boolean;
  /** The notice that says why no check can start. */
  describedBy?: string;
  /** The pages load or the dates are wrong: no form opens, so no schedule may be asked for either. */
  unavailable: boolean;
}) {
  const t = useTranslations("App.Seo");
  const variant = ready ? "secondary" : "outline";
  const schedule = model.data.availableActions.canCreateMonitor === true;
  const kinds = run.kinds;
  const menu = kinds.length > 0 || schedule;
  // The schedule needs its own permission and the pages; a one-off check needs what the run needs.
  const scheduleDisabled =
    unavailable || model.pending || !model.data.scope.pageIds.length;
  return (
    <div className="flex">
      <Button
        size="sm"
        variant={variant}
        // Not the disabled attribute: that drops focus. The button's own text says a check runs.
        aria-disabled={!ready || undefined}
        aria-describedby={describedBy}
        className={cn(
          "aria-disabled:pointer-events-none aria-disabled:opacity-50",
          variant === "secondary" && SECONDARY_ON_CARD_CLASS,
          menu && "rounded-e-none",
        )}
        onClick={() => {
          if (ready) model.openAnalysis(run.kind);
        }}
      >
        {run.needsAttention ? (
          <CircleAlert className="size-4" />
        ) : run.queued ? (
          <Clock className="size-4" />
        ) : run.running ? (
          <Loader2 className="size-4 animate-spin motion-reduce:animate-pulse" />
        ) : (
          <Play className="size-4" />
        )}
        {t(run.label)}
      </Button>
      {menu ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant={variant}
              aria-label={t(
                !schedule
                  ? "runMenu.moreChecks"
                  : kinds.length
                    ? "runMenu.label"
                    : "monitor.create",
              )}
              disabled={unavailable || model.pending || (!ready && !schedule)}
              // The line between the halves: a cut in the card colour through the fill, or the border of the outline.
              className={cn(
                "rounded-s-none border-s px-2 max-md:min-w-10",
                variant === "secondary"
                  ? cn(SECONDARY_ON_CARD_CLASS, "border-s-card-background")
                  : "-ms-px",
              )}
            >
              <ChevronDown className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {kinds.length ? (
              <>
                <DropdownMenuLabel>{t("runMenu.runOnce")}</DropdownMenuLabel>
                {kinds.map((kind) => (
                  <DropdownMenuItem
                    key={kind}
                    // A one-off check needs what the run needs: its form opens only where the run's does.
                    disabled={!ready}
                    onSelect={() => model.openAnalysis(kind)}
                  >
                    <Play className="size-4" />
                    {/* What the check reads and what it costs, under its name: the reader chooses before any form opens. */}
                    <span className="flex flex-col">
                      <span>{t(`analysis.${kind}`)}</span>
                      <span className="text-muted-foreground text-xs">
                        {t(
                          kind === "audit_light"
                            ? "runMenu.lightAuditHint"
                            : "runMenu.customCheckHint",
                        )}
                      </span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </>
            ) : null}
            {schedule ? (
              <>
                {kinds.length ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  disabled={scheduleDisabled}
                  onSelect={model.openMonitor}
                >
                  <CalendarClock className="size-4" />
                  {t("monitor.create")}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
