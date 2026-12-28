"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import {
  CALENDAR_VIEWS,
  type CalendarView,
} from "@/app/calendar/calendar-types";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

/** The period on screen. The page's own title is above it. */
export function CalendarHeading({
  title,
  year,
  spansYears,
  viewingAs,
  className,
}: {
  title: string;
  year: string | null;
  spansYears: boolean;
  viewingAs: ReactNode;
  className?: string;
}) {
  return (
    <h2
      className={cn(
        "min-w-0 truncate font-semibold outline-none",
        // Two years do not fit a phone's row: wrap instead of cutting one off.
        spansYears && "max-md:whitespace-normal",
        className,
      )}
      data-calendar-heading
      tabIndex={-1}
    >
      {title}
      {year ? (
        <span className="text-muted-foreground font-normal max-md:hidden">
          {" "}
          {year}
        </span>
      ) : null}
      {viewingAs ? (
        <span className="text-muted-foreground ms-2 text-sm font-normal">
          {viewingAs}
        </span>
      ) : null}
    </h2>
  );
}

export function CalendarDateNav({
  onPrevious,
  onToday,
  onNext,
  canForward,
  className,
}: {
  onPrevious: () => void;
  onToday: () => void;
  onNext: () => void;
  canForward: boolean;
  className?: string;
}) {
  const t = useTranslations("App.Calendar");
  return (
    <div
      className={cn("bg-muted flex items-center rounded-lg p-0.5", className)}
    >
      <Button
        aria-label={t("previous")}
        onClick={onPrevious}
        size="icon"
        variant="ghost"
      >
        <ChevronLeft aria-hidden className="size-4" />
      </Button>
      <Button
        className="h-7 px-2 text-sm max-md:h-10"
        onClick={onToday}
        size="sm"
        variant="ghost"
      >
        {t("today")}
      </Button>
      <Button
        aria-label={t("next")}
        disabled={!canForward}
        onClick={onNext}
        size="icon"
        variant="ghost"
      >
        <ChevronRight aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

export function CalendarViewTabs({
  view,
  views = CALENDAR_VIEWS,
  onViewChange,
  className,
  itemClassName,
  "data-testid": testId,
}: {
  view: CalendarView;
  views?: readonly CalendarView[];
  onViewChange: (view: CalendarView) => void;
  className?: string;
  itemClassName?: string;
  "data-testid"?: string;
}) {
  const t = useTranslations("App.Calendar");
  return (
    <ToggleGroup
      aria-label={t("view.label")}
      className={className}
      data-testid={testId}
      onValueChange={(value) => {
        const next = CALENDAR_VIEWS.find((candidate) => candidate === value);
        if (next) onViewChange(next);
      }}
      type="single"
      value={view}
    >
      {views.map((candidate) => (
        <ToggleGroupItem
          className={itemClassName}
          key={candidate}
          value={candidate}
        >
          {t(`view.${candidate}`)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
