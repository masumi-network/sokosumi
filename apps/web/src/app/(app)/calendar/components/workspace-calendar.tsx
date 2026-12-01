"use client";

import {
  type CalendarConnection,
  type CalendarPerson,
  type MeetingCalendarItem,
  patchWorkspacesCalendarConnectionsById,
  postWorkspacesCalendarConnectionsByIdHide,
  type SocialPostCalendarItem,
  type WorkspaceCalendarEntry,
  type WorkspaceCalendarSource,
} from "@sokosumi/core-client";
import { isValidTimezone } from "@sokosumi/utils";
import {
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  Plus,
  Search,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type DateTimeFormatOptions,
  useFormatter,
  useTranslations,
} from "next-intl";
import { useQueryStates } from "nuqs";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AGENDA_DAYS,
  addDays,
  dayKeys,
  entryDetail,
  entryTitle,
  firstName,
  monthGridDays,
  weekStartOf,
} from "@/app/calendar/calendar-model";
import {
  calendarParsers,
  SOCIAL_POST_STATUSES,
} from "@/app/calendar/calendar-parsers";
import {
  availableCalendarTypes,
  type CalendarType,
  type CalendarView,
  calendarTypeOf,
  selectedCalendarTypes,
} from "@/app/calendar/calendar-types";
import type { QuickAddParse } from "@/app/calendar/quick-add-parser";
import { repeatCron } from "@/app/calendar/quick-add-parser";
import { useCreateTaskModal } from "@/app/tasks/components/create-task-modal";
import { Button } from "@/components/ui/button";
import { ChipRemoveButton } from "@/components/ui/chip-remove-button";
import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useCalendarMobileAgendaDefault } from "@/hooks/effects/use-calendar-mobile-agenda-default";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useIsMobile } from "@/hooks/effects/use-mobile";
import { useUrlTimezone } from "@/hooks/effects/use-url-timezone";
import { CalendarRealtimeBridge } from "@/lib/ably/calendar-realtime-bridge";
import { createProjectSocialPost } from "@/lib/actions/project/action";
import { createTaskSchedule } from "@/lib/actions/task-schedule/action";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { getDefaultTimezone } from "@/lib/schedules/timezones";
import { zonedDateTimeLocalToUtc } from "@/lib/schedules/zoned-datetime";
import { companyService } from "@/lib/services/company.client";
import { contactsService } from "@/lib/services/contacts.client";
import { cn } from "@/lib/utils";
import { CalendarAgenda } from "./calendar-agenda";
import { CalendarDetail, type DetailActions } from "./calendar-detail";
import { CalendarKeysHelp } from "./calendar-keys-help";
import { CalendarMonth } from "./calendar-month";
import { CalendarQuickAdd } from "./calendar-quick-add";
import { CalendarRail } from "./calendar-rail";
import { CalendarTeam } from "./calendar-team";
import { CalendarWeek } from "./calendar-week";
import type { ChangeableBotRun } from "./changeable-bot-run";
import { type ChangeableRun } from "./run-change";
import { RunMoveDialog } from "./run-move-dialog";
import {
  rescheduleSocialPost,
  useReportSocialRescheduleFailure,
} from "./social-post-change";
import { SocialPostMoveDialog } from "./social-post-move-dialog";
import { SocialStatusSummary } from "./social-status-summary";
import { useBotRunChanges } from "./use-bot-run-changes";
import { useRunChanges } from "./use-run-changes";

export type CalendarPreset = "social" | "leave";

export interface WorkspaceCalendarProps {
  activeOrganizationId: string | null;
  currentUserId: string | null;
  workspaceId: string;
  /** `yyyy-MM-dd` the view is on. */
  initialDate: string;
  todayKey: string;
  /** The view the server read the range for. */
  loadedView: CalendarView | null;
  items: WorkspaceCalendarEntry[];
  latestDate: string;
  newsletterEnabled?: boolean;
  renderedTimezone: string;
  sources: WorkspaceCalendarSource[];
  people: CalendarPerson[];
  canViewAs: boolean;
  connections?: CalendarConnection[];
  lockedProjectId?: string;
  /** Social's tab and the Holidays embed: one layer, no rail. */
  preset?: CalendarPreset;
  /** The view a preset opens on. */
  defaultView?: CalendarView;
  calendarKey?: string;
}

const PRESET_TYPES: Record<CalendarPreset, readonly CalendarType[]> = {
  social: ["social"],
  leave: ["leave"],
};
const PROVIDER_NAME = {
  googlecalendar: "Google Calendar",
  outlook: "Outlook",
} as const;

export function WorkspaceCalendar({
  calendarKey,
  ...props
}: WorkspaceCalendarProps) {
  return <WorkspaceCalendarView key={calendarKey} {...props} />;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.matches("input, textarea, select, [contenteditable=true]") ||
      target.closest("[role=dialog]") !== null)
  );
}

function WorkspaceCalendarView({
  activeOrganizationId: _activeOrganizationId,
  currentUserId,
  workspaceId,
  initialDate,
  todayKey,
  loadedView: _loadedView,
  items,
  latestDate,
  newsletterEnabled = false,
  renderedTimezone,
  sources: _sources,
  people,
  canViewAs,
  connections = [],
  lockedProjectId,
  preset,
  defaultView,
}: WorkspaceCalendarProps) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const router = useRouter();
  const isMobile = useIsMobile();
  const [state, setState] = useQueryStates(calendarParsers);
  const timeZone = isValidTimezone(state.timezone)
    ? state.timezone
    : getDefaultTimezone();
  useUrlTimezone(state.timezone, timeZone, renderedTimezone, setState);
  useCalendarMobileAgendaDefault(isMobile, preset !== undefined);
  const { handleOpenWithDefaults } = useCreateTaskModal();
  const reportSocialRescheduleFailure = useReportSocialRescheduleFailure();

  const view: CalendarView =
    state.view ?? defaultView ?? (isMobile ? "agenda" : "week");
  const cursor = state.date ?? initialDate;
  const availableTypes = availableCalendarTypes(newsletterEnabled, {
    projectId: lockedProjectId ?? state.projectId,
  });
  const shownTypes: readonly CalendarType[] = preset
    ? PRESET_TYPES[preset]
    : selectedCalendarTypes(state.types, availableTypes);
  const shownPeople = state.people;
  const [query, setQuery] = useState("");
  const [railOpen, setRailOpen] = useState(true);
  const [helpOpen, setHelpOpen] = useState(false);
  const [quickAdd, setQuickAdd] = useState<{ open: boolean; prefill: string }>({
    open: false,
    prefill: "",
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [movingRun, setMovingRun] = useState<ChangeableRun | null>(null);
  const [movingBotRun, setMovingBotRun] = useState<ChangeableBotRun | null>(
    null,
  );
  const [movingPost, setMovingPost] = useState<SocialPostCalendarItem | null>(
    null,
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const [shownItems, changeShownRun] = useRunChanges(items);
  const { moveBotRun, restoreBotRun, skipBotRun } = useBotRunChanges();

  const needle = query.trim().toLowerCase();
  const visible = shownItems.filter((entry) => {
    if (!shownTypes.includes(calendarTypeOf(entry))) return false;
    if (shownPeople && entry.person && !shownPeople.includes(entry.person.id))
      return false;
    if (entry.kind === "socialPost") {
      // A canceled post is history; it shows only when asked for by status.
      if (
        state.postStatus
          ? entry.status !== state.postStatus
          : entry.status === "CANCELED"
      )
        return false;
    }
    if (
      needle &&
      !`${entryTitle(entry)} ${entryDetail(entry) ?? ""} ${entry.person?.name ?? ""}`
        .toLowerCase()
        .includes(needle)
    )
      return false;
    return true;
  });
  const selected = visible.find((entry) => entry.id === selectedId) ?? null;

  const weekStart = weekStartOf(cursor);
  const days =
    view === "month"
      ? monthGridDays(cursor)
      : view === "team"
        ? dayKeys(weekStart, AGENDA_DAYS)
        : isMobile
          ? dayKeys(cursor, 3)
          : dayKeys(weekStart, 7);
  const day = (key: string, options: DateTimeFormatOptions) =>
    format.dateTime(new Date(`${key}T12:00:00Z`), {
      ...options,
      timeZone: "UTC",
    });
  const title =
    view === "month"
      ? day(cursor, { month: "long", year: "numeric" })
      : view === "agenda"
        ? t("toolbar.nextTwoWeeks")
        : `${day(days[0]!, { month: "short", day: "numeric" })} – ${day(days[days.length - 1]!, { month: "short", day: "numeric", year: "numeric" })}`;

  function go(next: Partial<typeof state>) {
    void setState(next, { shallow: false });
  }
  function step(direction: -1 | 1) {
    if (view === "agenda") return;
    let next: string;
    if (view === "month") {
      const date = new Date(`${cursor.slice(0, 7)}-01T12:00:00Z`);
      date.setUTCMonth(date.getUTCMonth() + direction);
      next = date.toISOString().slice(0, 10);
    } else {
      const span = view === "team" ? AGENDA_DAYS : isMobile ? 3 : 7;
      next = addDays(cursor, direction * span);
    }
    if (direction === 1 && next > latestDate) return;
    go({ date: next });
  }
  const canForward =
    view !== "agenda" &&
    (view === "month"
      ? `${cursor.slice(0, 7)}-01` < `${latestDate.slice(0, 7)}-01`
      : addDays(cursor, view === "team" ? AGENDA_DAYS : isMobile ? 3 : 7) <=
        latestDate);
  function setView(next: CalendarView) {
    if (next !== view) go({ view: next });
  }

  function openQuickAdd(prefill = "") {
    setQuickAdd({ open: true, prefill });
  }

  useEventListener("document", "keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTypingTarget(event.target)) {
      if (event.key === "Escape" && event.target instanceof HTMLElement)
        event.target.blur();
      return;
    }
    switch (event.key) {
      case "?":
        setHelpOpen((open) => !open);
        return;
      case "Escape":
        setHelpOpen(false);
        setSelectedId(null);
        return;
      case "c":
      case "C":
        event.preventDefault();
        openQuickAdd();
        return;
      case "/":
        event.preventDefault();
        searchRef.current?.focus();
        return;
      case "[":
        setRailOpen((open) => !open);
        return;
      case ".":
        go({ date: todayKey });
        return;
      case "j":
      case "J":
        step(-1);
        return;
      case "k":
      case "K":
        step(1);
        return;
    }
    const next = { w: "week", m: "month", t: "team", a: "agenda" }[
      event.key.toLowerCase()
    ] as CalendarView | undefined;
    if (next) setView(next);
  });

  async function setConnectionVisibility(
    connectionId: string,
    visibility: CalendarConnection["calendarVisibility"],
  ) {
    try {
      await patchWorkspacesCalendarConnectionsById({
        client: getBrowserCoreClient(),
        throwOnError: true,
        path: { id: connectionId },
        body: { calendarVisibility: visibility },
      });
      toast.success(
        t("visibility.saved", { visibility: t(`visibility.${visibility}`) }),
      );
      // No Server Action ran, and the rail and the panel read the new setting from the page.
      router.refresh();
    } catch {
      toast.error(t("visibility.failed"));
    }
  }
  async function hideMeeting(item: MeetingCalendarItem) {
    try {
      await postWorkspacesCalendarConnectionsByIdHide({
        client: getBrowserCoreClient(),
        throwOnError: true,
        path: { id: item.connectionId },
        body: { eventId: item.eventId },
      });
      toast.success(t("detail.hidden"));
      router.refresh();
    } catch {
      toast.error(t("visibility.failed"));
    }
  }

  const detailActions: DetailActions = {
    onMoveRun: setMovingRun,
    onSkipRun: (item) => {
      changeShownRun(item, { action: "skip" });
      setSelectedId(null);
    },
    onRestoreRun: (item) => changeShownRun(item, { action: "restore" }),
    onMoveBotRun: setMovingBotRun,
    onSkipBotRun: (item) => {
      void skipBotRun(item);
      setSelectedId(null);
    },
    onRestoreBotRun: restoreBotRun,
    onReschedulePost: setMovingPost,
    onConnectionVisibility: (id, visibility) =>
      void setConnectionVisibility(id, visibility),
    onHideMeeting: (item) => void hideMeeting(item),
  };

  const ownCalendar = connections[0] ?? null;
  const projectId = lockedProjectId ?? state.projectId ?? null;

  /** Writes a parsed sentence through the API that owns it; true when something was made or opened. */
  async function commitQuickAdd(parse: QuickAddParse): Promise<boolean> {
    const startLocal = `${parse.date}T${String(parse.time?.hour ?? 9).padStart(2, "0")}:${String(parse.time?.minute ?? 0).padStart(2, "0")}`;
    const start = zonedDateTimeLocalToUtc(startLocal, timeZone);
    try {
      switch (parse.kind) {
        case "tasks": {
          if (!parse.repeat) {
            handleOpenWithDefaults({
              projectId: projectId ?? undefined,
              runAt: { localIso: startLocal, timezone: timeZone },
            });
            return true;
          }
          const result = await createTaskSchedule({
            name: parse.title,
            description: null,
            projectId,
            assigneeId: null,
            assigneeSokoBotId: null,
            assigneeUserId: null,
            visibility: "PUBLIC",
            rule: {
              expr: repeatCron(parse.repeat, parse.time),
              timezone: timeZone,
              endsMode: "NEVER",
            },
          });
          if (!result.ok) throw new Error(result.error.kind);
          toast.success(
            t("quickAdd.added", { destination: t("quickAdd.dest.tasks") }),
          );
          return true;
        }
        case "social": {
          if (!projectId) {
            toast.error(t("quickAdd.noProject"));
            return false;
          }
          const result = await createProjectSocialPost({
            projectId,
            text: parse.title,
            scheduledAt: start?.toISOString(),
            timezone: timeZone,
          });
          if (!result.ok) throw new Error(result.error.message ?? undefined);
          toast.success(
            t("quickAdd.added", { destination: t("quickAdd.dest.social") }),
          );
          router.refresh();
          return true;
        }
        case "contacts": {
          const name =
            parse.title
              .replace(/^follow[- ]?up( with)?\s*/i, "")
              .split(/\s+at\s+/i)[0] ?? "";
          const { contacts } = await contactsService.list({
            search: name,
            limit: 1,
          });
          const contact = contacts[0];
          if (!contact) {
            toast.error(t("quickAdd.noContact", { name }));
            return false;
          }
          await contactsService.update(contact.id, {
            nextStep: parse.title,
            followUpAt: parse.date,
            version: contact.version,
          });
          toast.success(
            t("quickAdd.added", { destination: t("quickAdd.dest.contacts") }),
          );
          router.refresh();
          return true;
        }
        case "leave": {
          const personId = parse.personId ?? currentUserId;
          if (!personId) return false;
          await companyService.addLeave({
            ...(personId.startsWith("person:")
              ? { personId: personId.slice("person:".length) }
              : { userId: personId }),
            from: parse.date,
            to: parse.to ?? parse.date,
            kind: /\bsick\b/i.test(parse.title) ? "SICK" : "HOLIDAY",
          });
          toast.success(
            t("quickAdd.added", { destination: t("quickAdd.dest.leave") }),
          );
          router.refresh();
          return true;
        }
        case "meetings": {
          if (!start) return false;
          const end = new Date(start.getTime() + 60 * 60 * 1000);
          const stamp = (date: Date) =>
            date.toISOString().replace(/[-:]|\.\d{3}/g, "");
          const url =
            ownCalendar?.provider === "outlook"
              ? `https://outlook.office.com/calendar/0/deeplink/compose?subject=${encodeURIComponent(parse.title)}&startdt=${start.toISOString()}&enddt=${end.toISOString()}`
              : `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(parse.title)}&dates=${stamp(start)}/${stamp(end)}`;
          window.open(url, "_blank", "noopener");
          return true;
        }
      }
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("quickAdd.failed"),
      );
      return false;
    }
  }

  // The chips under the toolbar: what is hidden, who is chosen.
  const hiddenTypes = preset
    ? []
    : availableTypes.filter((type) => !shownTypes.includes(type));
  // A chip whenever the URL names people, even ids the team no longer has.
  const chosenPeople =
    shownPeople && shownPeople.length < people.length
      ? people.filter((person) => shownPeople.includes(person.id))
      : null;
  const viewingAs = state.viewAs
    ? people.find((person) => person.id === state.viewAs)
    : null;
  const chips: { key: string; label: string; clear: () => void }[] = [
    ...(hiddenTypes.length
      ? [
          {
            key: "types",
            label: t("chips.hidden", {
              layers: hiddenTypes.map((type) => t(`layer.${type}`)).join(", "),
            }),
            clear: () => void setState({ types: null }),
          },
        ]
      : []),
    ...(chosenPeople
      ? [
          {
            key: "people",
            label: t("chips.people", {
              names: chosenPeople
                .map((person) => firstName(person.name))
                .join(", "),
            }),
            clear: () => void setState({ people: null }),
          },
        ]
      : []),
    ...(needle
      ? [{ key: "q", label: `“${query.trim()}”`, clear: () => setQuery("") }]
      : []),
    ...(viewingAs
      ? [
          {
            key: "viewAs",
            label: t("chips.viewingAs", { name: viewingAs.name }),
            clear: () => go({ viewAs: null }),
          },
        ]
      : []),
  ];

  const emptyState: ReactNode =
    preset === "leave"
      ? t("empty.noLeave")
      : preset === "social"
        ? t("empty.socialOnly")
        : chips.length > 0
          ? t("empty.filtered")
          : t("empty.nothingComing");

  const socialCounts = new Map<(typeof SOCIAL_POST_STATUSES)[number], number>();
  if (preset === "social") {
    for (const entry of shownItems) {
      if (entry.kind === "socialPost" && entry.status !== "DRAFT")
        socialCounts.set(
          entry.status,
          (socialCounts.get(entry.status) ?? 0) + 1,
        );
    }
  }

  function onCreateAt(dayKey: string, hour: number | null) {
    if (preset === "social") return;
    const when = `${day(dayKey, { weekday: "short", month: "short", day: "numeric" })}${hour === null ? "" : ` ${String(hour).padStart(2, "0")}:00`}`;
    openQuickAdd(`… ${when}`);
  }

  const viewNode =
    view === "week" ? (
      <CalendarWeek
        days={days}
        entries={visible}
        onCreateAt={onCreateAt}
        onSelect={(entry) => setSelectedId(entry.id)}
        selectedId={selectedId}
        timeZone={timeZone}
        todayKey={todayKey}
      />
    ) : view === "month" ? (
      <CalendarMonth
        compact={isMobile}
        days={days}
        entries={visible}
        month={cursor.slice(0, 7)}
        onCreateAt={onCreateAt}
        onMore={(dayKey) => go({ view: "week", date: dayKey })}
        onSelect={(entry) => setSelectedId(entry.id)}
        selectedId={selectedId}
        timeZone={timeZone}
        todayKey={todayKey}
      />
    ) : view === "team" ? (
      <CalendarTeam
        compact={isMobile}
        currentUserId={currentUserId}
        days={days}
        entries={visible}
        onCreateAt={onCreateAt}
        onSelect={(entry) => setSelectedId(entry.id)}
        onSelectLeave={(entry) => setSelectedId(entry.id)}
        people={
          shownPeople
            ? people.filter((person) => shownPeople.includes(person.id))
            : people
        }
        selectedId={selectedId}
        timeZone={timeZone}
        todayKey={todayKey}
      />
    ) : (
      <CalendarAgenda
        empty={emptyState}
        entries={visible}
        onSelect={(entry) => setSelectedId(entry.id)}
        selectedId={selectedId}
        timeZone={timeZone}
        todayKey={todayKey}
      />
    );

  const gridEmpty = view !== "agenda" && visible.length === 0;

  return (
    <div
      className={cn(
        "bg-background border-border relative flex min-h-[560px] w-full overflow-hidden rounded-xl border",
        preset ? "h-[70dvh]" : "h-[calc(100dvh-7.5rem)]",
      )}
      data-testid="workspace-calendar"
      data-view={view}
    >
      {currentUserId ? (
        <CalendarRealtimeBridge
          currentUserId={currentUserId}
          onAccessRevoked={() => router.refresh()}
          onInvalidated={() => undefined}
          onResync={() => router.refresh()}
          workspaceId={workspaceId}
        />
      ) : null}
      {!preset && railOpen && !isMobile ? (
        <CalendarRail
          availableTypes={availableTypes}
          canViewAs={canViewAs}
          connections={connections}
          currentUserId={currentUserId}
          cursorDay={cursor}
          entries={shownItems}
          miniMonth={cursor.slice(0, 7)}
          onConnectionVisibility={(connection, visibility) =>
            void setConnectionVisibility(connection.id, visibility)
          }
          onMiniMonth={(month) => go({ date: `${month}-01` })}
          onPeopleChange={(ids) => void setState({ people: ids })}
          onPickDay={(dayKey) =>
            go({ date: dayKey, view: view === "agenda" ? "week" : view })
          }
          onTypesChange={(types) =>
            void setState({
              types: types.length === availableTypes.length ? null : types,
            })
          }
          onViewAs={(userId) => go({ viewAs: userId })}
          people={people}
          shownPeople={shownPeople}
          shownTypes={shownTypes}
          timeZone={timeZone}
          todayKey={todayKey}
          viewAs={state.viewAs}
        />
      ) : null}

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2.5 md:px-4">
          {!preset ? (
            <Button
              aria-label={t("rail.toggle")}
              aria-pressed={railOpen}
              className="max-md:hidden"
              onClick={() => setRailOpen((open) => !open)}
              size="icon"
              variant="ghost"
            >
              <PanelLeft aria-hidden className="size-4" />
            </Button>
          ) : null}
          <Button
            aria-label={t("previous")}
            disabled={view === "agenda"}
            onClick={() => step(-1)}
            size="icon"
            variant="ghost"
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Button>
          <Button
            aria-label={t("next")}
            disabled={!canForward}
            onClick={() => step(1)}
            size="icon"
            variant="ghost"
          >
            <ChevronRight aria-hidden className="size-4" />
          </Button>
          <Button
            disabled={view === "agenda" || cursor === todayKey}
            onClick={() => go({ date: todayKey })}
            size="sm"
            variant="default"
          >
            {t("today")}
          </Button>
          <h1 className="ms-1.5 me-auto min-w-0 truncate text-base font-semibold tracking-tight md:text-lg">
            {title}
          </h1>
          <label className="bg-muted text-muted-foreground flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2.5 max-md:hidden">
            <Search aria-hidden className="size-3.5 shrink-0" />
            <input
              aria-label={t("toolbar.search")}
              className="text-foreground w-32 min-w-0 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`${t("toolbar.search")}  /`}
              ref={searchRef}
              value={query}
            />
          </label>
          <ToggleGroup
            aria-label={t("view.label")}
            className="max-md:order-last max-md:w-full"
            data-testid="calendar-views"
            onValueChange={(value) => {
              const next = (["week", "month", "team", "agenda"] as const).find(
                (candidate) => candidate === value,
              );
              if (next) setView(next);
            }}
            type="single"
            value={view}
          >
            {(["week", "month", "team", "agenda"] as const)
              .filter(
                (candidate) => preset !== "social" || candidate !== "team",
              )
              .map((candidate) => (
                <ToggleGroupItem key={candidate} value={candidate}>
                  {t(`view.${candidate}`)}
                </ToggleGroupItem>
              ))}
          </ToggleGroup>
          {preset !== "social" ? (
            <Button
              onClick={() => openQuickAdd()}
              size="sm"
              variant="secondary"
            >
              <Plus aria-hidden className="size-4" />
              {t("toolbar.new")}
              <Kbd className="text-background opacity-70 max-md:hidden">C</Kbd>
            </Button>
          ) : null}
        </div>
        {chips.length > 0 ? (
          <div
            className="flex flex-wrap items-center gap-1.5 px-3 pb-2 text-xs md:px-4"
            data-testid="calendar-chips"
          >
            {chips.map((chip) => (
              <span
                className="bg-muted text-foreground inline-flex h-7 items-center gap-1 overflow-visible rounded-full ps-2.5 pe-0 text-2xs"
                key={chip.key}
              >
                {chip.label}
                <ChipRemoveButton
                  aria-label={t("chips.clear")}
                  className="size-7"
                  onClick={chip.clear}
                />
              </span>
            ))}
          </div>
        ) : null}
        {preset === "social" ? (
          <div className="px-3 pb-2 md:px-4">
            <SocialStatusSummary
              counts={socialCounts}
              onPostStatusChange={(postStatus) => void setState({ postStatus })}
              postCount={visible.length}
              postStatus={state.postStatus}
              statuses={SOCIAL_POST_STATUSES}
            />
          </div>
        ) : null}
        <div className="border-border relative flex min-h-0 flex-1 flex-col border-t">
          {gridEmpty ? (
            <p
              className="text-muted-foreground pointer-events-none absolute inset-x-0 top-24 z-[5] text-center text-sm"
              role="status"
            >
              {emptyState}
            </p>
          ) : null}
          {viewNode}
          {helpOpen ? <CalendarKeysHelp /> : null}
        </div>
      </section>

      {selected && !isMobile ? (
        <CalendarDetail
          actions={detailActions}
          className="border-border w-80 shrink-0 border-s"
          entry={selected}
          onClose={() => setSelectedId(null)}
          timeZone={timeZone}
        />
      ) : null}
      {isMobile ? (
        <Sheet
          onOpenChange={(open) => (open ? undefined : setSelectedId(null))}
          open={selected !== null}
        >
          <SheetContent
            className="max-h-[70dvh] overflow-y-auto rounded-t-xl p-0"
            side="bottom"
          >
            <SheetTitle className="sr-only">{t("detail.label")}</SheetTitle>
            {selected ? (
              <CalendarDetail
                actions={detailActions}
                entry={selected}
                onClose={() => setSelectedId(null)}
                timeZone={timeZone}
              />
            ) : null}
          </SheetContent>
        </Sheet>
      ) : null}

      {quickAdd.open ? (
        <CalendarQuickAdd
          calendarName={
            ownCalendar ? PROVIDER_NAME[ownCalendar.provider] : null
          }
          input={{ today: todayKey, people, viewerId: currentUserId }}
          key={quickAdd.prefill}
          onClose={() => setQuickAdd({ open: false, prefill: "" })}
          onCommit={commitQuickAdd}
          open
          people={people}
          prefill={quickAdd.prefill}
        />
      ) : null}
      {movingRun ? (
        <RunMoveDialog
          key={movingRun.id}
          name={movingRun.taskName}
          onClose={() => setMovingRun(null)}
          onMove={(scheduledAt) =>
            changeShownRun(movingRun, { action: "move", scheduledAt })
          }
          scheduledAt={movingRun.scheduledAt}
          timeZone={timeZone}
        />
      ) : null}
      {movingBotRun ? (
        <RunMoveDialog
          key={movingBotRun.id}
          name={movingBotRun.name}
          onClose={() => setMovingBotRun(null)}
          onMove={(scheduledAt) => moveBotRun(movingBotRun, scheduledAt)}
          scheduledAt={movingBotRun.scheduledAt}
          timeZone={timeZone}
        />
      ) : null}
      {movingPost ? (
        <SocialPostMoveDialog
          item={movingPost}
          key={movingPost.id}
          onClose={() => setMovingPost(null)}
          onMove={(scheduledAt) =>
            void rescheduleSocialPost(movingPost, scheduledAt).then(
              (result) => {
                if (!result.ok) reportSocialRescheduleFailure(result.error);
              },
            )
          }
          timeZone={timeZone}
        />
      ) : null}
    </div>
  );
}
