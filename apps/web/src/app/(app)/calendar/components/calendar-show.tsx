"use client";

import type { CalendarTeamPerson } from "@sokosumi/core-client";
import { ListFilter, X } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type CalendarType,
  SOKOSUMI_TYPES,
} from "@/app/calendar/calendar-types";
import { Button } from "@/components/ui/button";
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
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";

export interface CalendarShowProps {
  availableTypes: readonly CalendarType[];
  /** The Sokosumi layers switched on. */
  layers: readonly CalendarType[];
  onLayersChange: (layers: CalendarType[]) => void;
  people: readonly CalendarTeamPerson[];
  /** Teammates added next to the viewer. */
  added: readonly string[];
  currentUserId: string | null;
  onPeopleChange: (ids: string[]) => void;
  agenda: boolean;
  onAgenda: (on: boolean) => void;
  /** Owner or admin: read the Calendar as a member sees it. */
  viewAs?: {
    value: string | null;
    onChange: (userId: string | null) => void;
  };
}

/** What the calendar shows beyond Me: people, then Sokosumi's own layers, all opt-in. */
export function CalendarShow({
  availableTypes,
  layers,
  onLayersChange,
  people,
  added,
  currentUserId,
  onPeopleChange,
  agenda,
  onAgenda,
  viewAs,
}: CalendarShowProps) {
  const t = useTranslations("App.Calendar");
  const addable = people.filter(
    (person) => person.id !== currentUserId && !added.includes(person.id),
  );
  const addedPeople = people.filter((person) => added.includes(person.id));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label={t("show.title")}
          className="max-md:size-11"
          data-testid="calendar-show"
          size="icon"
          variant="ghost"
        >
          <ListFilter aria-hidden className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="calendar-popover w-80 p-4">
        <h3 className="text-muted-foreground pb-2 text-xs font-medium">
          {t("show.people")}
        </h3>
        <div className="flex flex-col gap-1 pb-3">
          {addedPeople.map((person) => (
            <div
              className="flex min-h-8 items-center gap-2 text-sm"
              key={person.id}
            >
              <UserProfileAvatar
                image={person.image ?? undefined}
                name={person.name}
              />
              <span className="min-w-0 flex-1 truncate">{person.name}</span>
              <button
                aria-label={t("show.removePerson", { name: person.name })}
                className="text-muted-foreground hover:text-foreground rounded-full p-1"
                onClick={() =>
                  onPeopleChange(added.filter((id) => id !== person.id))
                }
                type="button"
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </div>
          ))}
          {addable.length > 0 ? (
            <Select
              onValueChange={(id) => onPeopleChange([...added, id])}
              value=""
            >
              <SelectTrigger className="h-8 w-full text-sm" size="sm">
                <SelectValue placeholder={t("show.addPerson")} />
              </SelectTrigger>
              <SelectContent>
                {addable.map((person) => (
                  <SelectItem key={person.id} value={person.id}>
                    {person.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
        <h3 className="text-muted-foreground pb-2 text-xs font-medium">
          {t("show.sokosumi")}
        </h3>
        <div className="flex flex-col">
          {SOKOSUMI_TYPES.filter((type) => availableTypes.includes(type)).map(
            (type) => (
              <label
                className="flex cursor-pointer items-center gap-3 py-1.5"
                key={type}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm">{t(`layer.${type}`)}</span>
                  <span className="text-muted-foreground block text-xs">
                    {t(`layerHint.${type}`)}
                  </span>
                </span>
                <Switch
                  checked={layers.includes(type)}
                  onCheckedChange={(on) =>
                    onLayersChange(
                      on
                        ? [...layers, type]
                        : layers.filter((other) => other !== type),
                    )
                  }
                />
              </label>
            ),
          )}
        </div>
        <div className="border-border mt-2 flex flex-col border-t pt-2">
          <label className="flex min-h-8 cursor-pointer items-center justify-between gap-2 text-sm">
            {t("view.agenda")}
            <Switch checked={agenda} onCheckedChange={onAgenda} />
          </label>
          {viewAs ? (
            <div className="flex min-h-8 items-center justify-between gap-2 text-sm">
              <span>{t("rail.viewAs")}</span>
              <Select
                onValueChange={(value) =>
                  viewAs.onChange(value === currentUserId ? null : value)
                }
                value={viewAs.value ?? currentUserId ?? undefined}
              >
                <SelectTrigger className="h-7 w-36 text-xs" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {people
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
