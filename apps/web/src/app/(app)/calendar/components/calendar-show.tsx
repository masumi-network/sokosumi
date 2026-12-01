"use client";

import type { CalendarTeamPerson } from "@sokosumi/core-client";
import { SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import { layerStyle } from "@/app/calendar/calendar-model";
import {
  type CalendarType,
  FOLDABLE_TYPES,
  type FoldableType,
} from "@/app/calendar/calendar-types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export interface CalendarShowProps {
  availableTypes: readonly CalendarType[];
  shownTypes: readonly CalendarType[];
  onTypesChange: (types: CalendarType[]) => void;
  automation: boolean;
  onAutomation: (on: boolean) => void;
  folded: readonly FoldableType[];
  onFoldChange: (folded: FoldableType[]) => void;
  agenda: boolean;
  onAgenda: (on: boolean) => void;
  /** Owner or admin: read the Calendar as a member sees it. */
  viewAs?: {
    people: readonly CalendarTeamPerson[];
    value: string | null;
    onChange: (userId: string | null) => void;
    currentUserId: string | null;
  };
}

const toggle = <T,>(list: readonly T[], item: T) =>
  list.includes(item)
    ? list.filter((other) => other !== item)
    : [...list, item];

function Dot({ type }: { type: CalendarType }) {
  return (
    <span
      aria-hidden
      className="calendar-swatch size-2 shrink-0 rounded-full"
      style={layerStyle(type)}
    />
  );
}

/** The one popover that says what the calendar shows: layers, automation, the list view. */
export function CalendarShow({
  availableTypes,
  shownTypes,
  onTypesChange,
  automation,
  onAutomation,
  folded,
  onFoldChange,
  agenda,
  onAgenda,
  viewAs,
}: CalendarShowProps) {
  const t = useTranslations("App.Calendar");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button data-testid="calendar-show" size="sm" variant="ghost">
          <SlidersHorizontal aria-hidden className="size-4" />
          <span className="max-md:sr-only">{t("show.title")}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-2">
        {availableTypes.map((type) => (
          <label
            className="hover:bg-quinary flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm"
            key={type}
          >
            <Checkbox
              checked={shownTypes.includes(type)}
              onCheckedChange={() => onTypesChange(toggle(shownTypes, type))}
            />
            <Dot type={type} />
            <span className="min-w-0 flex-1 truncate">
              {t(`layer.${type}`)}
            </span>
          </label>
        ))}
        <div className="border-border mt-1 border-t pt-1">
          <label className="flex min-h-8 cursor-pointer items-center justify-between gap-2 px-2 text-sm">
            {t("show.automation")}
            <Switch checked={automation} onCheckedChange={onAutomation} />
          </label>
          {automation ? (
            <>
              <p className="text-muted-foreground px-2 pb-1 text-xs">
                {t("show.spreadHint")}
              </p>
              {FOLDABLE_TYPES.map((type) => (
                <label
                  className={cn(
                    "hover:bg-quinary flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm",
                  )}
                  key={type}
                >
                  <Checkbox
                    aria-label={t("show.spread", {
                      layer: t(`automation.${type}`),
                    })}
                    checked={!folded.includes(type)}
                    onCheckedChange={() => onFoldChange(toggle(folded, type))}
                  />
                  <Dot type={type} />
                  <span className="min-w-0 flex-1 truncate">
                    {t(`automation.${type}`)}
                  </span>
                </label>
              ))}
            </>
          ) : null}
        </div>
        <div className="border-border mt-1 border-t pt-1">
          <label className="flex min-h-8 cursor-pointer items-center justify-between gap-2 px-2 text-sm">
            {t("view.agenda")}
            <Switch checked={agenda} onCheckedChange={onAgenda} />
          </label>
          {viewAs ? (
            <div className="flex min-h-8 items-center justify-between gap-2 px-2 text-sm">
              <span>{t("rail.viewAs")}</span>
              <Select
                onValueChange={(value) =>
                  viewAs.onChange(value === viewAs.currentUserId ? null : value)
                }
                value={viewAs.value ?? viewAs.currentUserId ?? undefined}
              >
                <SelectTrigger className="h-7 w-36 text-xs" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {viewAs.people
                    .filter((person) => !person.id.startsWith("person:"))
                    .map((person) => (
                      <SelectItem key={person.id} value={person.id}>
                        {person.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
