"use client";

import {
  CalendarClock,
  ChevronDown,
  Play,
  SlidersHorizontal,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
 * audit, else the free page check. The adjacent menu links to Advanced for other one-off checks, and under a divider the schedule
 * form. Each opens a form for review before submitting.
 */
export function SeoRunButton({
  model,
  onAdvanced,
  run,
  ready,
  describedBy,
  unavailable,
}: {
  model: SeoWorkspaceModel;
  onAdvanced: () => void;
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
    <div className="flex min-w-0 max-w-full">
      <Button
        size="sm"
        variant={variant}
        // Not the disabled attribute: that drops focus.
        aria-disabled={!ready || undefined}
        aria-describedby={describedBy}
        className={cn(
          "h-auto min-h-8 min-w-0 shrink py-1.5 whitespace-normal wrap-anywhere aria-disabled:pointer-events-none aria-disabled:opacity-50",
          variant === "secondary" && SECONDARY_ON_CARD_CLASS,
          menu && "rounded-e-none",
        )}
        onClick={() => {
          if (ready) model.openAnalysis(run.kind);
        }}
      >
        {/* It names the check a press starts, also while another runs: the runs line beside it shows that one. */}
        <Play className="size-4" />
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
                "h-auto shrink-0 rounded-s-none border-s px-2 max-md:min-w-10",
                variant === "secondary"
                  ? cn(SECONDARY_ON_CARD_CLASS, "border-s-card-background")
                  : "-ms-px",
              )}
            >
              <ChevronDown className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="max-w-[calc(100vw-2rem)] wrap-anywhere"
          >
            {kinds.length ? (
              <DropdownMenuItem disabled={!ready} onSelect={onAdvanced}>
                <SlidersHorizontal className="size-4" />
                {t("runMenu.advanced")}
              </DropdownMenuItem>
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
