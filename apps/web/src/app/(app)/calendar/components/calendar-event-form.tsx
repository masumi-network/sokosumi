"use client";

import type {
  CalendarConnection,
  CalendarTeamPerson,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import {
  defaultCalendar,
  hourOf,
  layerStyle,
  providerLabel,
} from "@/app/calendar/calendar-model";
import {
  eventMinutes,
  type FreeSlot,
  findFreeSlots,
  unseenPeople,
} from "@/app/calendar/find-a-time";
import {
  parseQuickAdd,
  type QuickAddInput,
  type QuickAddParse,
} from "@/app/calendar/quick-add-parser";
import { Button } from "@/components/ui/button";
import { ChipRemoveButton } from "@/components/ui/chip-remove-button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";

const WEEKDAY_NAMES = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

export interface EventFormValues {
  title: string;
  /** `yyyy-MM-dd`. */
  date: string;
  /** `HH:mm`. */
  start: string;
  end: string;
  connectionId: string | null;
  /** Sokosumi calendar only: what teammates see of the event. */
  visibility: CalendarConnection["calendarVisibility"];
  guests: string[];
  location: string;
  description: string;
}

export interface EventFormProps {
  /** Whether a title has been typed: a click elsewhere must not throw it away. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Where the event sits as the fields change, for the provisional block on the grid. */
  onDraftChange?: (
    draft: { date: string; start: string; end: string } | null,
  ) => void;
  /** The event being edited; null for a new one. */
  editingId: string | null;
  initial: EventFormValues;
  input: QuickAddInput;
  people: readonly CalendarTeamPerson[];
  /** What the page read, every person's, and the days it covers: free time is found in them. */
  entries: readonly WorkspaceCalendarEntry[];
  range?: { fromDay: string; toDay: string };
  timeZone: string;
  connections: readonly CalendarConnection[];
  /** Set after the calendar refused the write for want of scope. */
  scopeError: boolean;
  busy: boolean;
  onSubmit: (
    values: EventFormValues,
    parse: QuickAddParse | null,
  ) => Promise<void>;
  onClose: () => void;
  /** Opens the list panel with what is typed so far; a pasted list of several lines lands there too. */
  onList?: (text: string, values: EventFormValues) => void;
  className?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `HH:mm` plus an hour, capped at the day's end. */
function hourLater(time: string): string {
  const [h = 0, m = 0] = time.split(":").map(Number);
  return h >= 23 ? "23:59" : `${pad(h + 1)}:${pad(m)}`;
}

/**
 * The panel as a form. The title line takes a sentence: it fills the date,
 * the time and the guests, and may send the thing elsewhere (a schedule, a
 * post, a follow-up, days away); the line under the title says where.
 */
export function CalendarEventForm({
  editingId,
  initial,
  input,
  people,
  entries,
  range,
  timeZone,
  connections,
  scopeError,
  busy,
  onSubmit,
  onClose,
  onDraftChange,
  onDirtyChange,
  onList,
  className,
}: EventFormProps) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const [values, setValues] = useState(initial);
  const report = (next: EventFormValues) =>
    onDraftChange?.({ date: next.date, start: next.start, end: next.end });
  const [email, setEmail] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  // A typed End is the length meant; the form's own late default is capped at 23:59.
  const [endByHand, setEndByHand] = useState(false);
  // What the sentence filled last, so a changed sentence may fill again and
  // a hand-set field is kept.
  const [filled, setFilled] = useState<{
    date?: string;
    start?: string;
    guest?: string;
  }>({});
  const parse = editingId ? null : parseQuickAdd(values.title, input);
  const connection =
    connections.find((row) => row.id === values.connectionId) ??
    defaultCalendar(connections, null);
  const own = connection?.provider === "sokosumi";
  const providerName = connection ? providerLabel(connection.provider) : null;
  const kindKey = parse
    ? parse.kind === "tasks" && !parse.repeat
      ? "taskOnce"
      : parse.kind
    : null;
  const destination =
    kindKey === "meetings"
      ? providerName
        ? own
          ? t("form.destOwn")
          : t("form.destEvent", { provider: providerName })
        : t("quickAdd.dest.noCalendar")
      : kindKey
        ? t(`quickAdd.dest.${kindKey}`)
        : null;

  function set<K extends keyof EventFormValues>(
    key: K,
    value: EventFormValues[K],
  ) {
    const next = { ...values, [key]: value };
    setValues(next);
    report(next);
  }

  function onTitle(title: string) {
    onDirtyChange?.(title.trim().length > 0);
    const next = { ...values, title };
    const fill = { ...filled };
    const parsed = editingId ? null : parseQuickAdd(title, input);
    if (parsed && parsed.kind === "meetings") {
      if (parsed.dateGiven && parsed.date !== filled.date) {
        next.date = parsed.date;
        fill.date = parsed.date;
      }
      if (parsed.time) {
        const start = `${pad(parsed.time.hour)}:${pad(parsed.time.minute)}`;
        if (start !== filled.start) {
          next.start = start;
          next.end = hourLater(start);
          fill.start = start;
        }
      }
      const guest = parsed.personId
        ? people.find(
            (person) =>
              person.id === parsed.personId && person.id !== input.viewerId,
          )
        : null;
      if (guest?.email && guest.email !== filled.guest) {
        if (!next.guests.includes(guest.email))
          next.guests = [...next.guests, guest.email];
        fill.guest = guest.email;
      }
    }
    setFilled(fill);
    setValues(next);
    report(next);
  }

  function addEmail() {
    const address = email.trim();
    if (!address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return;
    if (!values.guests.includes(address))
      set("guests", [...values.guests, address]);
    setEmail("");
  }

  const members = people.filter(
    (person) => person.email && person.id !== input.viewerId,
  );
  const query = email.trim().toLowerCase();
  const suggestions = query
    ? members.filter(
        (person) =>
          !values.guests.includes(person.email!) &&
          `${person.name} ${person.email}`.toLowerCase().includes(query),
      )
    : [];
  function addGuest(address: string) {
    if (!values.guests.includes(address))
      set("guests", [...values.guests, address]);
    setEmail("");
  }
  const invited = new Set(values.guests);
  const guestMembers = members.filter((person) => invited.has(person.email!));
  const guestIds = guestMembers.map((person) => person.id);
  const findTime = Boolean(range && !editingId && guestIds.length > 0);
  const slots =
    range && findTime
      ? findFreeSlots({
          entries,
          personIds: input.viewerId ? [input.viewerId, ...guestIds] : guestIds,
          range,
          today: input.today,
          nowHour: hourOf(new Date(), timeZone),
          minutes: eventMinutes(values.start, values.end, endByHand),
          timeZone,
        })
      : [];
  // Whoever Sokosumi cannot check: no visible meeting, or not on the team.
  const unseenIds = new Set(
    unseenPeople(
      entries,
      input.viewerId ? [input.viewerId, ...guestIds] : guestIds,
    ),
  );
  const memberEmails = new Set(guestMembers.map((person) => person.email));
  const viewer = people.find((person) => person.id === input.viewerId);
  const checkedPeople = viewer ? [viewer, ...guestMembers] : guestMembers;
  const unchecked = [
    ...(input.viewerId && unseenIds.has(input.viewerId) ? [t("rail.you")] : []),
    ...guestMembers
      .filter((person) => unseenIds.has(person.id))
      .map((person) => person.name),
    ...values.guests.filter((guest) => !memberEmails.has(guest)),
  ];
  function handlePickSlot(slot: FreeSlot) {
    const next = { ...values, ...slot };
    setValues(next);
    report(next);
  }
  const landsElsewhere = Boolean(parse && parse.kind !== "meetings");
  const canSave =
    values.title.trim().length > 0 &&
    (landsElsewhere || (connection !== null && values.end > values.start));

  return (
    <aside
      aria-label={t(editingId ? "form.editEvent" : "form.newEvent")}
      className={cn("bg-background flex flex-col overflow-y-auto", className)}
      data-testid="calendar-event-form"
      style={layerStyle("meetings")}
    >
      <form
        className="grid gap-3 p-4 text-xs"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.requestSubmit();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave || busy) return;
          void onSubmit(
            { ...values, connectionId: connection?.id ?? null },
            parse,
          );
        }}
      >
        <div className="grid gap-1">
          <Input
            aria-label={t("form.title")}
            autoComplete="off"
            autoFocus
            className="h-10 border-0 bg-transparent px-0 text-base font-semibold shadow-none focus-visible:ring-0"
            data-testid="calendar-event-title"
            onChange={(event) => onTitle(event.target.value)}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData("text");
              if (
                onList &&
                !editingId &&
                pasted.split(/\r?\n/).filter((line) => line.trim()).length > 1
              ) {
                event.preventDefault();
                onList(pasted, values);
              }
            }}
            placeholder={t("form.titlePlaceholder")}
            value={values.title}
          />
          {destination ? (
            <p
              className="text-muted-foreground flex items-center gap-1.5 text-xs"
              data-testid="calendar-event-destination"
              style={layerStyle(parse?.kind ?? "meetings")}
            >
              <i
                aria-hidden
                className="calendar-swatch inline-block size-2 rounded-xs"
              />
              {destination}
              {parse?.repeat
                ? ` · ${
                    parse.repeat === "daily"
                      ? t("quickAdd.daily")
                      : t("quickAdd.repeats", {
                          day: t(
                            `weekday.${WEEKDAY_NAMES[parse.repeat.weekday]}`,
                          ),
                        })
                  }`
                : ""}
            </p>
          ) : null}
        </div>
        <label className="grid gap-1">
          <span className="text-muted-foreground">{t("form.date")}</span>
          <Input
            className="h-8"
            onChange={(event) => set("date", event.target.value)}
            required
            type="date"
            value={values.date}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1">
            <span className="text-muted-foreground">{t("form.start")}</span>
            <Input
              className="h-8"
              onChange={(event) => {
                const start = event.target.value;
                set("start", start);
                if (values.end <= start) set("end", hourLater(start));
              }}
              required
              step={900}
              type="time"
              value={values.start}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-muted-foreground">{t("form.end")}</span>
            <Input
              className="h-8"
              onChange={(event) => {
                setEndByHand(true);
                set("end", event.target.value);
              }}
              required
              step={900}
              type="time"
              value={values.end}
            />
          </label>
        </div>
        {!landsElsewhere ? (
          <>
            <div className="grid gap-1">
              <span className="text-muted-foreground">
                {t("form.calendar")}
              </span>
              {connections.length === 0 ? (
                <p className="text-muted-foreground leading-4">
                  {t("form.noCalendar")}{" "}
                  <Link
                    className="text-foreground underline"
                    href="/calendar/connections"
                  >
                    {t("rail.manageCalendars")}
                  </Link>
                </p>
              ) : (
                <Select
                  disabled={editingId !== null}
                  onValueChange={(value) => set("connectionId", value)}
                  value={connection?.id}
                >
                  <SelectTrigger
                    aria-label={t("form.calendar")}
                    className="h-8"
                    size="sm"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {connections.map((row) => (
                      <SelectItem key={row.id} value={row.id}>
                        {row.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            {own ? (
              <div className="grid gap-1">
                <span className="text-muted-foreground">
                  {t("visibility.title")}
                </span>
                <Select
                  onValueChange={(value) =>
                    set(
                      "visibility",
                      value as CalendarConnection["calendarVisibility"],
                    )
                  }
                  value={values.visibility}
                >
                  <SelectTrigger
                    aria-label={t("visibility.title")}
                    className="h-8"
                    size="sm"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["PRIVATE", "BUSY", "SHARED"] as const).map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`visibility.${value}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-muted-foreground leading-4">
                  {t(`visibility.${values.visibility}_hint`)}
                </span>
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <span className="text-muted-foreground">{t("form.guests")}</span>
              {values.guests.length > 0 ? (
                <div
                  className="flex flex-wrap gap-1"
                  data-testid="calendar-event-guests"
                >
                  {values.guests.map((guest) => {
                    const member = guestMembers.find(
                      (person) => person.email === guest,
                    );
                    return (
                      <span
                        className={cn(
                          "bg-muted inline-flex h-7 items-center gap-1 rounded-full pe-0 text-xs",
                          member ? "ps-1" : "ps-2.5",
                        )}
                        key={guest}
                      >
                        {member ? (
                          <span aria-hidden className="inline-flex">
                            <UserProfileAvatar
                              image={member.image}
                              name={member.name}
                            />
                          </span>
                        ) : null}
                        {member?.name ?? guest}
                        <ChipRemoveButton
                          aria-label={t("form.removeGuest", { guest })}
                          className="size-7"
                          onClick={() =>
                            set(
                              "guests",
                              values.guests.filter((other) => other !== guest),
                            )
                          }
                        />
                      </span>
                    );
                  })}
                </div>
              ) : null}
              <Input
                aria-label={t("form.addEmail")}
                autoComplete="off"
                className="h-8"
                onChange={(event) => setEmail(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (suggestions[0]) addGuest(suggestions[0].email!);
                    else addEmail();
                  }
                }}
                placeholder={t("form.guestSearch")}
                value={email}
              />
              {email.trim() && suggestions.length > 0 ? (
                <ul className="border-border flex flex-col rounded-lg border p-1">
                  {suggestions.slice(0, 4).map((person) => (
                    <li key={person.id}>
                      <button
                        className="hover:bg-quinary flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start"
                        onClick={() => addGuest(person.email!)}
                        type="button"
                      >
                        <span aria-hidden className="inline-flex shrink-0">
                          <UserProfileAvatar
                            image={person.image}
                            name={person.name}
                          />
                        </span>
                        <span className="truncate">{person.name}</span>
                        <span className="text-muted-foreground truncate text-xs">
                          {person.email}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="sr-only" role="status">
                {findTime
                  ? slots.length > 0
                    ? t("form.freeFound", { count: slots.length })
                    : t("form.freeNone")
                  : ""}
              </p>
              {findTime ? (
                <div
                  className="border-border grid gap-2 rounded-lg border p-2.5"
                  data-testid="calendar-find-a-time"
                >
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      aria-hidden
                      className="flex min-w-0 flex-wrap gap-0.5"
                      data-testid="calendar-find-a-time-faces"
                    >
                      {checkedPeople.map((person) => (
                        <UserProfileAvatar
                          image={person.image}
                          key={person.id}
                          name={person.name}
                        />
                      ))}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 basis-40",
                        slots.length > 0
                          ? "font-medium"
                          : "text-muted-foreground",
                      )}
                    >
                      {slots.length > 0
                        ? t("form.freeTitle")
                        : t("form.freeNone")}
                    </span>
                  </div>
                  {slots.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {slots.map((slot) => (
                        <button
                          aria-pressed={
                            slot.date === values.date &&
                            slot.start === values.start
                          }
                          className="group border-border hover:bg-quinary aria-pressed:border-foreground aria-pressed:bg-muted aria-pressed:font-medium h-7 rounded-full border px-2.5 text-xs tabular-nums"
                          key={`${slot.date}T${slot.start}`}
                          onClick={() => handlePickSlot(slot)}
                          type="button"
                        >
                          <span className="text-muted-foreground group-aria-pressed:text-foreground">
                            {`${format.dateTime(
                              new Date(`${slot.date}T12:00:00Z`),
                              {
                                weekday: "short",
                                day: "numeric",
                                month: "short",
                                timeZone: "UTC",
                              },
                            )},`}
                          </span>
                          {` ${format.dateTime(
                            new Date(`${slot.date}T${slot.start}:00Z`),
                            "time",
                            { timeZone: "UTC" },
                          )}`}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {unchecked.length > 0 ? (
                    <p className="text-muted-foreground leading-4">
                      {t("form.freeUnseen", {
                        names: format.list(unchecked, { type: "unit" }),
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
            <label className="grid gap-1">
              <span className="text-muted-foreground">{t("form.where")}</span>
              <Input
                className="h-8"
                onChange={(event) => set("location", event.target.value)}
                placeholder={
                  own
                    ? t("form.wherePlaceholderOwn")
                    : providerName === "Outlook"
                      ? t("form.wherePlaceholderOutlook")
                      : t("form.wherePlaceholderGoogle")
                }
                value={values.location}
              />
            </label>
            {notesOpen || values.description ? (
              <label className="grid gap-1">
                <span className="text-muted-foreground">{t("form.notes")}</span>
                <Textarea
                  autoFocus={notesOpen}
                  className="min-h-14"
                  onChange={(event) => set("description", event.target.value)}
                  value={values.description}
                />
              </label>
            ) : (
              <button
                className="text-muted-foreground hover:text-foreground w-fit text-start"
                onClick={() => setNotesOpen(true)}
                type="button"
              >
                {t("form.addNotes")}
              </button>
            )}
          </>
        ) : null}
        {scopeError && providerName && !own ? (
          <p
            className="bg-muted rounded-lg p-2.5 text-xs leading-4"
            data-testid="calendar-event-scope"
            role="alert"
          >
            {t("form.reconnect", { provider: providerName })}{" "}
            <Link className="underline" href="/calendar/connections">
              {t("rail.manageCalendars")}
            </Link>
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2 pt-1">
          {onList && !editingId ? (
            <button
              className="text-muted-foreground hover:text-foreground me-auto min-h-6 text-start"
              data-testid="calendar-event-list"
              onClick={() => onList("", values)}
              type="button"
            >
              {t("list.open")}
            </button>
          ) : null}
          <Button onClick={onClose} size="sm" type="button" variant="ghost">
            {t("form.cancel")}
          </Button>
          <Button
            disabled={!canSave}
            loading={busy}
            size="sm"
            type="submit"
            variant="default"
          >
            {t(editingId ? "form.save" : "form.create")}
          </Button>
        </div>
      </form>
    </aside>
  );
}
