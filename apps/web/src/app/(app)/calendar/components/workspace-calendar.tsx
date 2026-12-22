"use client";

import {
  type CalendarConnection,
  type CalendarTeamPerson,
  type ConnectedCalendarRef,
  deleteWorkspacesCalendarEventsById,
  type MeetingCalendarItem,
  patchWorkspacesCalendarConnectionsById,
  patchWorkspacesCalendarEventsById,
  postWorkspacesCalendarConnectionsByIdHide,
  postWorkspacesCalendarEvents,
  type SocialPostCalendarItem,
  type WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Plus,
  Search,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type DateTimeFormatOptions,
  useFormatter,
  useTranslations,
} from "next-intl";
import { useQueryStates } from "nuqs";
import {
  type ReactNode,
  useDeferredValue,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import {
  AGENDA_DAYS,
  addDays,
  dayKeyOf,
  dayKeys,
  defaultCalendar,
  entryDetail,
  entryEnd,
  entryTitle,
  HOUR_PX,
  hourOf,
  isMarker,
  loopIds,
  majorityMonth,
  monthGridDays,
  providerLabel,
  SOKOSUMI_CALENDAR,
  weekStartOf,
} from "@/app/calendar/calendar-model";
import {
  calendarParsers,
  SOCIAL_POST_STATUSES,
} from "@/app/calendar/calendar-parsers";
import {
  type CalendarPrefs,
  isBaseType,
  layersShown,
  NO_PREFS,
  saveCalendarPrefs,
} from "@/app/calendar/calendar-prefs";
import {
  availableCalendarTypes,
  CALENDAR_VIEWS,
  type CalendarType,
  type CalendarView,
  calendarTypeOf,
  DEFAULT_FOLD,
  type FoldableType,
} from "@/app/calendar/calendar-types";
import { useOpenCalendarDay } from "@/app/calendar/components/calendar-url-adapter";
import { followUpTask } from "@/app/calendar/follow-up-task";
import type { QuickAddParse } from "@/app/calendar/quick-add-parser";
import { repeatCron } from "@/app/calendar/quick-add-parser";
import { ConfirmRemove } from "@/app/company/components/confirm-remove";
import { useCalendarSidebarSlot } from "@/app/components/sidebar/components/calendar-sidebar-slot";
import { useCreateTaskModal } from "@/app/tasks/components/create-task-modal";
import { usePendingPathname } from "@/components/navigation-progress.client";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useCalendarMobileAgendaDefault } from "@/hooks/effects/use-calendar-mobile-agenda-default";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { activeSearchField } from "@/hooks/effects/use-page-search-shortcut";
import { useUrlTimezone } from "@/hooks/effects/use-url-timezone";
import { useIsMobile } from "@/hooks/use-mobile";
import { CalendarRealtimeBridge } from "@/lib/ably/calendar-realtime-bridge";
import { createProjectSocialPost } from "@/lib/actions/project/action";
import { createTaskSchedule } from "@/lib/actions/task-schedule/action";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import {
  utcToDateTimeLocalInTimezone,
  zonedDateTimeLocalToUtc,
} from "@/lib/schedules/zoned-datetime";
import { companyService } from "@/lib/services/company.client";
import { contactsService } from "@/lib/services/contacts.client";
import { cn } from "@/lib/utils";
import { OPEN_SURFACE_SELECTOR } from "@/lib/utils/is-editable-keyboard-target";
import { CalendarAgenda } from "./calendar-agenda";
import { CalendarCopyFreeTimes } from "./calendar-copy-free-times";
import { CalendarDetail, type DetailActions } from "./calendar-detail";
import { CalendarEventForm, type EventFormValues } from "./calendar-event-form";
import { CalendarFoldPanel } from "./calendar-fold-panel";
import { CalendarKeysHelp } from "./calendar-keys-help";
import { CalendarMonth } from "./calendar-month";
import { CalendarRail } from "./calendar-rail";
import { CalendarShow } from "./calendar-show";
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

export type CalendarEmbed = "social" | "leave";

export interface WorkspaceCalendarProps {
  currentUserId: string | null;
  workspaceId: string;
  /** `yyyy-MM-dd` the view is on. */
  initialDate: string;
  todayKey: string;
  /** The days Find a time may suggest in; absent or null turns it off. */
  freeTimeRange?: { fromDay: string; toDay: string } | null;
  items: WorkspaceCalendarEntry[];
  latestDate: string;
  newsletterEnabled?: boolean;
  renderedTimezone: string;
  people: CalendarTeamPerson[];
  canViewAs: boolean;
  connections?: CalendarConnection[];
  /** Connected calendars whose meetings the read is missing. */
  missingCalendars?: {
    loading: ConnectedCalendarRef[];
    unreadable: ConnectedCalendarRef[];
  };
  lockedProjectId?: string;
  /** Social's tab and the Holidays embed: one layer, no rail. */
  preset?: CalendarEmbed;
  /** What the person chose to see, from their cookie. */
  prefs?: CalendarPrefs;
  /** The view an embed opens on. */
  defaultView?: CalendarView;
  calendarKey?: string;
}

/** The views the toolbar switches between; Agenda is a switch in Show. */
const DESKTOP_VIEWS = ["day", "week", "month", "team"] as const;

const EMBED_TYPES: Record<CalendarEmbed, readonly CalendarType[]> = {
  social: ["social"],
  leave: ["leave"],
};

/** What the panel beside the grid shows. */
type Panel =
  | { type: "entry"; id: string }
  | { type: "fold"; day: string; layer: FoldableType }
  | {
      type: "form";
      editing: MeetingCalendarItem | null;
      initial: EventFormValues;
    };

/** The address in "Name <a@b.c>" or a bare address: Core takes only addresses. */
const addressOf = (guest: string) => guest.match(/<([^>]+)>/)?.[1] ?? guest;

/** Whether the browser says it is online; the server and the first paint assume so. */
function useOnline() {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener("online", listener);
      window.addEventListener("offline", listener);
      return () => {
        window.removeEventListener("online", listener);
        window.removeEventListener("offline", listener);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (hour: number) =>
  `${pad(Math.min(23, Math.floor(hour)))}:${pad(Math.round((hour % 1) * 60) % 60)}`;

export function WorkspaceCalendar({
  calendarKey,
  ...props
}: WorkspaceCalendarProps) {
  return <WorkspaceCalendarView key={calendarKey} {...props} />;
}

/** Whether two days fall in the range the server reads for `view` (see `calendarRangeDays`). */
function sameLoadedRange(view: CalendarView, a: string, b: string): boolean {
  if (view === "day") return a === b;
  if (view === "month") return a.slice(0, 7) === b.slice(0, 7);
  return weekStartOf(a) === weekStartOf(b);
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.matches("input, textarea, select, [contenteditable=true]") ||
      target.closest("[role=dialog]") !== null)
  );
}

function errorKind(error: unknown): string | null {
  return error && typeof error === "object" && "kind" in error
    ? (String((error as { kind?: unknown }).kind) ?? null)
    : null;
}
function errorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message || null;
  return error && typeof error === "object" && "message" in error
    ? String((error as { message?: unknown }).message)
    : null;
}

function WorkspaceCalendarView({
  currentUserId,
  workspaceId,
  initialDate,
  todayKey,
  freeTimeRange,
  items,
  latestDate,
  newsletterEnabled = false,
  renderedTimezone,
  people,
  canViewAs,
  connections = [],
  missingCalendars,
  lockedProjectId,
  preset: embed,
  prefs = NO_PREFS,
  defaultView,
}: WorkspaceCalendarProps) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const router = useRouter();
  const pendingPathname = useLatestRef(usePendingPathname());
  const isMobile = useIsMobile();
  const [state, setState] = useQueryStates(calendarParsers);
  // True while the server loads the range a click moved to; the grid shows it.
  const [loadingRange, startRangeTransition] = useTransition();
  const timeZone = useUrlTimezone(renderedTimezone);
  useCalendarMobileAgendaDefault(isMobile, embed !== undefined);
  const { handleOpenWithDefaults } = useCreateTaskModal();
  const reportSocialRescheduleFailure = useReportSocialRescheduleFailure();

  const view: CalendarView =
    state.view ?? defaultView ?? (isMobile ? "agenda" : "week");
  const cursor = state.date ?? initialDate;
  const openDay = useOpenCalendarDay();
  const availableTypes = availableCalendarTypes(newsletterEnabled, {
    projectId: lockedProjectId ?? state.projectId,
  });
  // Me: the viewer's connected calendars and days away. Everything of
  // Sokosumi's own, and every teammate, is switched on one by one.
  const [layers, setLayers] = useState<CalendarType[]>(
    () => state.types?.filter((type) => !isBaseType(type)) ?? prefs.layers,
  );
  const [added, setAdded] = useState<string[]>(prefs.people);
  const [hideMe, setHideMe] = useState(prefs.hideMe);
  const chosenLayers = layers;
  const shownTypes: readonly CalendarType[] = embed
    ? EMBED_TYPES[embed]
    : layersShown(chosenLayers).filter((type) => availableTypes.includes(type));
  const everyone = people.map((person) => person.id);
  const addedPeople = state.people ?? added;
  const shownPeople: readonly string[] = embed
    ? everyone
    : [
        ...(currentUserId && !hideMe ? [currentUserId] : []),
        ...addedPeople.filter(
          (id) => id !== currentUserId && everyone.includes(id),
        ),
      ];
  const folded: readonly FoldableType[] =
    state.fold ?? (embed ? [] : DEFAULT_FOLD);
  const [hiddenLocal, setHiddenLocal] = useState<string[]>(prefs.hidden);
  const hiddenCalendars = state.hideCal ?? hiddenLocal;
  // What the person picked lasts: a cookie the server reads on the next visit.
  const persist = (next: Partial<CalendarPrefs>) =>
    saveCalendarPrefs({
      layers,
      people: added,
      hidden: hiddenLocal,
      hideMe,
      ...next,
    });
  function chooseLayers(next: CalendarType[]) {
    setLayers(next);
    persist({ layers: next });
  }
  /** `next` is everyone ticked in the sidebar, the viewer included. */
  function choosePeople(next: string[]) {
    const others = next.filter((id) => id !== currentUserId);
    const off = currentUserId ? !next.includes(currentUserId) : false;
    setAdded(others);
    setHideMe(off);
    persist({ people: others, hideMe: off });
    // A link's own list gives way once the person edits theirs.
    if (state.people) void setState({ people: null });
  }
  const slot = useCalendarSidebarSlot();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [chosenPanel, setChosenPanel] = useState<Panel | null>(null);
  // A link from Search names an entry: its details show, also when the
  // Calendar is already open, until the person picks or closes a panel.
  const linked: Panel | null = state.entry
    ? { type: "entry", id: state.entry }
    : null;
  const panel = linked ?? chosenPanel;
  /** Any panel the person picks or closes ends the link's entry. */
  function setPanel(next: Panel | null) {
    setChosenPanel(next);
    if (!state.entry) return;
    // Closing a link's details sends focus back to its block, as a pick does.
    if (next === null) lastEntryId.current = state.entry;
    void setState({ entry: null });
  }
  const [formBusy, setFormBusy] = useState(false);
  const [draft, setDraft] = useState<{
    date: string;
    start: string;
    end: string;
  } | null>(null);
  const [scopeError, setScopeError] = useState(false);
  const [deleting, setDeleting] = useState<MeetingCalendarItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [movingRun, setMovingRun] = useState<ChangeableRun | null>(null);
  const [movingBotRun, setMovingBotRun] = useState<ChangeableBotRun | null>(
    null,
  );
  const [movingPost, setMovingPost] = useState<SocialPostCalendarItem | null>(
    null,
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const lastMove = useRef<{
    item: MeetingCalendarItem;
    day: string;
    start: number;
    end: number;
  } | null>(null);
  /** This Calendar's root: focus never goes back to another one's block. */
  const root = useRef<HTMLDivElement>(null);
  /** The entry the popover last described: where focus goes when it closes. */
  const lastEntryId = useRef<string | null>(null);
  /** A typed title survives a click on the grid; Esc or Cancel ends it. */
  const formDirty = useRef(false);
  // What the popover hangs from: a block, a slot, a button; the middle of the screen without one.
  const anchor = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null);
  const anchorTo = (source: Element | DOMRect | null | undefined) => {
    anchor.current = source
      ? {
          getBoundingClientRect: () =>
            source instanceof Element ? source.getBoundingClientRect() : source,
        }
      : {
          getBoundingClientRect: () =>
            new DOMRect(
              window.innerWidth / 2 - 1,
              window.innerHeight / 3,
              2,
              2,
            ),
        };
  };
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const wheelX = useRef(0);
  const wheelLock = useRef(false);
  const online = useOnline();
  const unreadableOwners = [
    ...new Set(
      missingCalendars?.unreadable.map((calendar) => calendar.person.name),
    ),
  ];
  const missingMeetingsLine = !shownTypes.includes("meetings")
    ? null
    : unreadableOwners.length > 0
      ? t("meetingsUnreadable", {
          names: format.list(unreadableOwners, { type: "conjunction" }),
        })
      : missingCalendars?.loading.length
        ? t("meetingsLoading")
        : null;
  const [shownItems, changeShownRun] = useRunChanges(items);
  // A moved meeting shows at its new time at once; the refresh confirms it.
  // Deleted meetings leave the grid at once; Core's cache catches up.
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);
  const [createdMeetings, setCreatedMeetings] = useState<MeetingCalendarItem[]>(
    [],
  );
  const [movedMeetings, setMovedMeetings] = useState<
    Record<string, { startsAt: Date; endsAt: Date }>
  >({});
  // What each teammate lets the viewer see, from the meetings they share.
  const hints: Record<string, string> = {};
  for (const person of people) {
    const theirs = shownItems.filter(
      (entry) => entry.kind === "meeting" && entry.person?.id === person.id,
    );
    hints[person.id] =
      theirs.length === 0
        ? t("rail.hint.none")
        : theirs.some((entry) => entry.kind === "meeting" && entry.busy)
          ? t("rail.hint.BUSY")
          : t("rail.hint.SHARED");
  }
  const { moveBotRun, restoreBotRun, skipBotRun } = useBotRunChanges();

  // Typing stays instant; the filter catches up, and the field shows it is still working.
  const deferredQuery = useDeferredValue(query);
  const searching = query !== deferredQuery;
  const needle = deferredQuery.trim().toLowerCase();
  const entries = [
    ...shownItems,
    ...createdMeetings.filter(
      (created) => !items.some((item) => item.id === created.id),
    ),
  ].map((entry) => {
    const to = entry.kind === "meeting" ? movedMeetings[entry.id] : undefined;
    return to
      ? { ...entry, scheduledAt: to.startsAt, endsAt: to.endsAt }
      : entry;
  });
  const visible = entries.filter((entry) => {
    if (deletedIds.includes(entry.id)) return false;
    if (!shownTypes.includes(calendarTypeOf(entry))) return false;
    if (entry.person && !shownPeople.includes(entry.person.id)) return false;
    if (
      entry.kind === "meeting" &&
      hiddenCalendars.includes(entry.connectionId)
    )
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
  const loops = loopIds(visible);
  const selectedId = panel?.type === "entry" ? panel.id : null;
  // A linked entry opens even when a layer, person or calendar is switched off.
  const selected =
    selectedId && !deletedIds.includes(selectedId)
      ? ((linked ? entries : visible).find(
          (entry) => entry.id === selectedId,
        ) ?? null)
      : null;

  const weekStart = weekStartOf(cursor);
  const days =
    view === "day"
      ? [cursor]
      : view === "month"
        ? monthGridDays(cursor)
        : view === "team"
          ? dayKeys(weekStart, AGENDA_DAYS)
          : isMobile
            ? dayKeys(cursor, 3)
            : dayKeys(weekStart, 7);
  const noon = (key: string) => new Date(`${key}T12:00:00Z`);
  const day = (key: string, options: DateTimeFormatOptions) =>
    format.dateTime(noon(key), { ...options, timeZone: "UTC" });
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const isRange = view === "week" || view === "team";
  // A range across New Year names both years itself, on phones too.
  const spansYears = isRange && first.slice(0, 4) !== last.slice(0, 4);
  // Otherwise the year sits beside the title in muted text, like Apple's.
  const titleYear =
    view === "agenda" || spansYears
      ? null
      : (view === "month" ? (days[10] ?? cursor) : last).slice(0, 4);
  const title =
    view === "month"
      ? day(cursor, { month: "long" })
      : view === "agenda"
        ? t("toolbar.nextTwoWeeks")
        : view === "day"
          ? day(cursor, {
              weekday: isMobile ? "short" : "long",
              month: "short",
              day: "numeric",
            })
          : // Node's ICU puts thin spaces around the dash and browsers may
            // not, so the server text would not hydrate.
            format
              .dateTimeRange(noon(first), noon(last), {
                month: "short",
                day: "numeric",
                ...(spansYears ? { year: "numeric" } : {}),
                timeZone: "UTC",
              })
              .replace(/\p{Zs}/gu, " ");

  function openSearch() {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchRef.current?.focus();
      searchRef.current?.select();
    });
  }

  /** Whether the day is inside the range already loaded. */
  function isLoaded(day: string) {
    // A phone's 3-day week starts at the picked day and can run past the loaded week.
    return isMobile && view === "week"
      ? day === cursor
      : sameLoadedRange(view, cursor, day);
  }
  function go(next: Partial<typeof state>) {
    // A day inside the range already loaded needs no server round trip: only
    // the picked day (and the URL) changes, so the grid neither dims nor reloads.
    const sameRange =
      (next.date === undefined ||
        (next.date !== null && isLoaded(next.date))) &&
      (next.view === undefined || next.view === view) &&
      Object.keys(next).every((key) => key === "date" || key === "view");
    void setState(
      next,
      sameRange
        ? { shallow: true }
        : { shallow: false, startTransition: startRangeTransition },
    );
  }
  const span =
    view === "day" ? 1 : view === "team" ? AGENDA_DAYS : isMobile ? 3 : 7;
  /** The date a step lands on, or null past the horizon. */
  function stepTarget(direction: -1 | 1): string | null {
    if (view === "agenda") return null;
    let next: string;
    if (view === "month") {
      const date = new Date(`${cursor.slice(0, 7)}-01T12:00:00Z`);
      date.setUTCMonth(date.getUTCMonth() + direction);
      next = date.toISOString().slice(0, 10);
    } else {
      next = addDays(cursor, direction * span);
    }
    return direction === 1 && next > latestDate ? null : next;
  }
  function step(direction: -1 | 1) {
    const next = stepTarget(direction);
    if (next) go({ date: next });
  }
  const canForward =
    view !== "agenda" &&
    (view === "month"
      ? `${cursor.slice(0, 7)}-01` < `${latestDate.slice(0, 7)}-01`
      : addDays(cursor, span) <= latestDate);
  function setView(next: CalendarView) {
    if (next !== view) go({ view: next });
  }
  /** The last calendar an event went to, else a connected one, else Sokosumi's own. */
  const ownCalendar = () => {
    let last: string | null = null;
    try {
      last = localStorage.getItem("sokosumi.calendar.last");
    } catch {}
    return defaultCalendar(connections, last);
  };
  const projectId = lockedProjectId ?? state.projectId ?? null;

  /** The form for a new event at a time, or for an existing one. */
  function openForm(
    at: {
      day: string;
      start: number;
      end: number;
      rect?: DOMRect;
    } | null = null,
    editing: MeetingCalendarItem | null = null,
    copy = false,
    from: Element | null = null,
  ) {
    if (embed === "social") return;
    // A typed title is not thrown away by a click on another slot.
    if (!editing && formDirty.current && panel?.type === "form") return;
    // An existing event keeps the popover where it is; a new one opens at the slot or the button.
    if (!editing) {
      anchorTo(at?.rect ?? from);
      lastEntryId.current = null;
    }
    formDirty.current = false;
    setScopeError(false);
    setDraft(null);
    if (editing) {
      const start = utcToDateTimeLocalInTimezone(editing.scheduledAt, timeZone);
      const end = editing.endsAt
        ? utcToDateTimeLocalInTimezone(editing.endsAt, timeZone)
        : null;
      setPanel({
        type: "form",
        editing: copy ? null : editing,
        initial: {
          title: editing.title ?? "",
          date: start.slice(0, 10),
          start: start.slice(11, 16),
          end: end ? end.slice(11, 16) : clock(Number(start.slice(11, 13)) + 1),
          connectionId: editing.connectionId,
          visibility: editing.visibility ?? "BUSY",
          guests: editing.guests.map(addressOf),
          location: editing.location ?? "",
          description: editing.description ?? "",
        },
      });
      return;
    }
    const now = new Date();
    const nowDay = dayKeyOf(now, timeZone);
    const nextHour = Math.min(
      23,
      Number(utcToDateTimeLocalInTimezone(now, timeZone).slice(11, 13)) + 1,
    );
    const start = at?.start ?? nextHour;
    setPanel({
      type: "form",
      editing: null,
      initial: {
        title: "",
        date: at?.day ?? (view === "agenda" ? nowDay : cursor),
        start: clock(start),
        // The day ends at 23:59, so a late slot never ends before it starts.
        end: clock(Math.min(23.99, at?.end ?? start + 1)),
        connectionId: ownCalendar()?.id ?? null,
        visibility: "BUSY",
        guests: [],
        location: "",
        description: "",
      },
    });
  }

  useEventListener("document", "keydown", (event) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z" &&
      !isTypingTarget(event.target) &&
      lastMove.current
    ) {
      event.preventDefault();
      undoMove();
      return;
    }
    // Cmd+F on a Mac, Ctrl+F elsewhere, opens the search. A page search field outside the
    // calendar keeps the key, and so does the browser on a phone, where the search is hidden.
    if (
      event.key.toLowerCase() === "f" &&
      event.metaKey !== event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      !event.repeat &&
      !event.isComposing &&
      !event.defaultPrevented &&
      !isMobile &&
      (!isTypingTarget(event.target) || event.target === searchRef.current) &&
      !document.activeElement?.closest(OPEN_SURFACE_SELECTOR) &&
      !activeSearchField()
    ) {
      event.preventDefault();
      openSearch();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTypingTarget(event.target)) {
      if (event.key === "Escape" && event.target instanceof HTMLElement)
        event.target.blur();
      return;
    }
    // With a popover open, the arrows walk the entries and it follows.
    if (panel?.type === "entry" && event.key.startsWith("Arrow")) {
      const step =
        event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      const ordered = visible
        .filter((entry) => !isMarker(entry) && entry.kind !== "companyLeave")
        .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
      const next = ordered[ordered.findIndex((e) => e.id === panel.id) + step];
      if (next) {
        event.preventDefault();
        select(
          next,
          document.querySelector(`[data-entry-id="${CSS.escape(next.id)}"]`),
        );
      }
      return;
    }
    switch (event.key) {
      case "?":
        setHelpOpen((open) => !open);
        return;
      case "Escape":
        setHelpOpen(false);
        setPanel(null);
        return;
      case "c":
      case "C":
        event.preventDefault();
        openForm();
        return;
      case "/":
        event.preventDefault();
        openSearch();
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
    const next = { d: "day", w: "week", m: "month", t: "team", a: "agenda" }[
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
  /** A meeting dropped after a drag: written to the person's own calendar. */
  async function moveMeeting(
    item: MeetingCalendarItem,
    dayKey: string,
    startHour: number,
    endHour: number,
    duplicate = false,
    undoing = false,
  ) {
    const startsAt = zonedDateTimeLocalToUtc(
      `${dayKey}T${clock(startHour)}`,
      timeZone,
    );
    const endsAt = zonedDateTimeLocalToUtc(
      `${dayKey}T${clock(Math.min(endHour, 23.99))}`,
      timeZone,
    );
    if (!startsAt || !endsAt) return;
    const provider = providerLabel(item.provider);
    if (duplicate) {
      // ⌥-drag: a copy at the drop, the original stays.
      try {
        const copy = await postWorkspacesCalendarEvents({
          client: getBrowserCoreClient(),
          throwOnError: true,
          body: {
            connectionId: item.connectionId,
            title: item.title ?? "",
            startsAt,
            endsAt,
            timeZone,
            guests: item.guests.map(addressOf),
            location: item.location,
            description: item.description,
            conference: false,
          },
        });
        const eventId = copy.data?.data?.eventId;
        if (eventId)
          setCreatedMeetings((current) => [
            ...current,
            {
              ...item,
              id: `meeting:${item.connectionId}:${eventId}`,
              eventId,
              scheduledAt: startsAt,
              endsAt,
            },
          ]);
        toast.success(t("form.created", { provider }));
        router.refresh();
      } catch (error) {
        toast.error(errorMessage(error) ?? t("quickAdd.failed"));
      }
      return;
    }
    // What ⌘Z and the toast's Undo put back.
    const before = {
      day: dayKeyOf(item.scheduledAt, timeZone),
      start: hourOf(item.scheduledAt, timeZone),
      end: hourOf(entryEnd(item), timeZone) || 24,
    };
    if (!undoing) lastMove.current = { item, ...before };
    setMovedMeetings((current) => ({
      ...current,
      [item.id]: { startsAt, endsAt },
    }));
    try {
      await patchWorkspacesCalendarEventsById({
        client: getBrowserCoreClient(),
        throwOnError: true,
        path: { id: item.eventId },
        body: {
          connectionId: item.connectionId,
          title: item.title ?? "",
          startsAt,
          endsAt,
          timeZone,
          guests: item.guests.map(addressOf),
          location: item.location,
          description: item.description,
        },
      });
      toast.success(t("form.saved", { provider }), {
        action: undoing
          ? undefined
          : { label: t("form.undo"), onClick: undoMove },
      });
      router.refresh();
    } catch (error) {
      setMovedMeetings((current) => {
        const { [item.id]: _undone, ...rest } = current;
        return rest;
      });
      toast.error(
        errorKind(error) === "calendar_write_scope"
          ? t("form.reconnect", {
              provider: providerLabel(item.provider),
            })
          : (errorMessage(error) ?? t("quickAdd.failed")),
      );
    }
  }

  /** Puts the last moved meeting back where it was. */
  function undoMove() {
    const last = lastMove.current;
    if (!last) return;
    lastMove.current = null;
    void moveMeeting(
      { ...last.item, ...(movedNow(last.item) ?? {}) },
      last.day,
      last.start,
      last.end,
      false,
      true,
    );
  }
  const movedNow = (item: MeetingCalendarItem) => {
    const to = movedMeetings[item.id];
    return to ? { scheduledAt: to.startsAt, endsAt: to.endsAt } : null;
  };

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
  async function deleteMeeting(item: MeetingCalendarItem) {
    setDeleteBusy(true);
    try {
      await deleteWorkspacesCalendarEventsById({
        client: getBrowserCoreClient(),
        throwOnError: true,
        path: { id: item.eventId },
        query: { connectionId: item.connectionId },
      });
      setCreatedMeetings((current) =>
        current.filter((created) => created.id !== item.id),
      );
      setDeletedIds((current) => [...current, item.id]);
      toast.success(
        item.provider === SOKOSUMI_CALENDAR
          ? t("form.deletedOwn")
          : t("form.deleted", { provider: providerLabel(item.provider) }),
      );
      setDeleting(null);
      setPanel(null);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error) ?? t("quickAdd.failed"));
    } finally {
      setDeleteBusy(false);
    }
  }

  const detailActions: DetailActions = {
    onMoveRun: setMovingRun,
    onSkipRun: (item) => {
      changeShownRun(item, { action: "skip" });
      setPanel(null);
    },
    onRestoreRun: (item) => changeShownRun(item, { action: "restore" }),
    onMoveBotRun: setMovingBotRun,
    onSkipBotRun: (item) => {
      void skipBotRun(item);
      setPanel(null);
    },
    onRestoreBotRun: restoreBotRun,
    onReschedulePost: setMovingPost,
    onConnectionVisibility: (id, visibility) =>
      void setConnectionVisibility(id, visibility),
    onHideMeeting: (item) => void hideMeeting(item),
    onEditMeeting: (item) => openForm(null, item),
    onDuplicateMeeting: (item) => openForm(null, item, true),
    // A follow-up belongs to no Calendar slot: the Calendar's project, else the Workspace.
    onFollowUpMeeting: (item, when) => {
      // The detail may close under the modal; then focus returns to the entry.
      const opener =
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
          ? document.activeElement
          : null;
      handleOpenWithDefaults({
        projectId,
        followUp: followUpTask(item, when, {
          untitled: t("followUp.untitled"),
          name: (title) => t("followUp.name", { title }),
          from: (title, at) => t("followUp.from", { title, when: at }),
          guests: t("detail.guests"),
          notes: t("detail.notes"),
          event: t("followUp.event"),
        }),
        returnFocus: () =>
          opener?.isConnected
            ? opener
            : document.querySelector<HTMLElement>(
                `[data-entry-id="${CSS.escape(item.id)}"]`,
              ),
      });
    },
    onDeleteMeeting: setDeleting,
  };

  /** Writes a parsed sentence through the API that owns it; true when something was made or opened. */
  async function commitElsewhere(parse: QuickAddParse): Promise<boolean> {
    const startLocal = `${parse.date}T${pad(parse.time?.hour ?? 9)}:${pad(parse.time?.minute ?? 0)}`;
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
        case "meetings":
          return false;
      }
    } catch (error) {
      toast.error(errorMessage(error) ?? t("quickAdd.failed"));
      return false;
    }
  }

  /** Saves the form: an event through the person's own calendar, or a sentence where it belongs. */
  async function submitForm(
    values: EventFormValues,
    parse: QuickAddParse | null,
  ) {
    if (panel?.type !== "form") return;
    const { href } = window.location;
    setFormBusy(true);
    try {
      if (parse && parse.kind !== "meetings" && !panel.editing) {
        if (await commitElsewhere(parse)) setPanel(null);
        return;
      }
      const startsAt = zonedDateTimeLocalToUtc(
        `${values.date}T${values.start}`,
        timeZone,
      );
      const endsAt = zonedDateTimeLocalToUtc(
        `${values.date}T${values.end}`,
        timeZone,
      );
      const connection =
        connections.find((row) => row.id === values.connectionId) ??
        ownCalendar();
      if (!startsAt || !endsAt || !connection) return;
      const providerName = providerLabel(connection.provider);
      const isOwn = connection.provider === SOKOSUMI_CALENDAR;
      const title = parse?.title ?? values.title.trim();
      const body = {
        connectionId: connection.id,
        ...(isOwn ? { visibility: values.visibility } : {}),
        title,
        startsAt,
        endsAt,
        timeZone,
        guests: values.guests,
        location: values.location.trim() || null,
        description: values.description.trim() || null,
      };
      try {
        if (panel.editing) {
          await patchWorkspacesCalendarEventsById({
            client: getBrowserCoreClient(),
            throwOnError: true,
            path: { id: panel.editing.eventId },
            body,
          });
          // The copy shown since it was created would stay on the old day.
          const { id } = panel.editing;
          setCreatedMeetings((current) =>
            current.map((created) =>
              created.id === id
                ? {
                    ...created,
                    title,
                    scheduledAt: startsAt,
                    endsAt,
                    location: body.location,
                    guests: body.guests,
                    description: body.description,
                  }
                : created,
            ),
          );
          toast.success(t("form.saved", { provider: providerName }));
        } else {
          const created = await postWorkspacesCalendarEvents({
            client: getBrowserCoreClient(),
            throwOnError: true,
            body: { ...body, conference: true },
          });
          try {
            localStorage.setItem("sokosumi.calendar.last", connection.id);
          } catch {}
          // Core's cache can lag a few seconds; show the event now.
          const eventId = created.data?.data?.eventId;
          if (eventId) {
            setCreatedMeetings((current) => [
              ...current,
              {
                id: `meeting:${connection.id}:${eventId}`,
                kind: "meeting",
                scheduledAt: startsAt,
                endsAt,
                allDay: false,
                connectionId: connection.id,
                provider: connection.provider,
                eventId,
                busy: false,
                eventType: "meeting",
                workingLocation: null,
                title,
                own: true,
                visibility: isOwn
                  ? values.visibility
                  : connection.calendarVisibility,
                location: body.location,
                guests: body.guests,
                description: body.description,
                link: created.data?.data?.link ?? null,
                joinUrl: null,
                person:
                  people.find((person) => person.id === currentUserId) ?? null,
                sourceId: `workspace:${workspaceId}`,
                sourceWorkspaceId: workspaceId,
                sourceType: "WORKSPACE",
                sourceProjectId: null,
              } as MeetingCalendarItem,
            ]);
          }
          toast.success(
            t(
              values.guests.length > 0 && !isOwn
                ? "form.createdInvited"
                : "form.created",
              {
                provider: providerName,
              },
            ),
          );
        }
      } catch (error) {
        if (errorKind(error) === "calendar_write_scope") {
          setScopeError(true);
          return;
        }
        toast.error(errorMessage(error) ?? t("quickAdd.failed"));
        return;
      }
      setPanel(null);
      // A reader who went to another page or day meanwhile stays there. The
      // address tells, because Back to another week unmounts this calendar.
      const stayed =
        pendingPathname.current === null && window.location.href === href;
      try {
        if (stayed && values.date !== cursor) {
          if (isLoaded(values.date)) openDay(values.date);
          // The grid dims while another range loads.
          else startRangeTransition(() => openDay(values.date));
        }
      } finally {
        // Back and Forward show the router's copies however old they are, and
        // only a refresh drops them. The router runs it after the navigation
        // above, so it asks for the saved day.
        router.refresh();
      }
    } finally {
      setFormBusy(false);
    }
  }

  const viewingAs = state.viewAs
    ? people.find((person) => person.id === state.viewAs)
    : null;
  // Layers only add to the defaults, so a switched-off one is not a filter.
  const filtered = needle !== "" || state.people !== null;

  const emptyState: ReactNode =
    embed === "leave"
      ? t("empty.noLeave")
      : embed === "social"
        ? t("empty.socialOnly")
        : filtered
          ? t("empty.filtered")
          : t("empty.nothingComing");

  const socialCounts = new Map<(typeof SOCIAL_POST_STATUSES)[number], number>();
  if (embed === "social") {
    for (const entry of shownItems) {
      if (entry.kind === "socialPost" && entry.status !== "DRAFT")
        socialCounts.set(
          entry.status,
          (socialCounts.get(entry.status) ?? 0) + 1,
        );
    }
  }

  const draftRange =
    panel?.type === "form" && !panel.editing
      ? (() => {
          const at = draft ?? {
            date: panel.initial.date,
            start: panel.initial.start,
            end: panel.initial.end,
          };
          const hours = (clockText: string) =>
            Number(clockText.slice(0, 2)) + Number(clockText.slice(3)) / 60;
          return { day: at.date, start: hours(at.start), end: hours(at.end) };
        })()
      : null;

  const select = (entry: WorkspaceCalendarEntry, from?: Element | null) => {
    anchorTo(from);
    lastEntryId.current = entry.id;
    setPanel({ type: "entry", id: entry.id });
  };
  const gridProps = {
    entries: visible,
    days,
    todayKey,
    selectedDay: cursor,
    timeZone,
    viewerId: currentUserId,
    selectedId,
    onSelect: select,
    loops,
    folded,
    onOpenFold: (
      foldDay: string,
      layer: FoldableType,
      from?: Element | null,
    ) => {
      anchorTo(from);
      setPanel({ type: "fold", day: foldDay, layer });
    },
  };
  const viewNode =
    view === "week" || view === "day" ? (
      <CalendarWeek
        {...gridProps}
        draft={draftRange}
        onCreateRange={(createDay, start, end, rect) =>
          openForm({ day: createDay, start, end, rect })
        }
        onMoveMeeting={(item, dayKey, start, end, duplicate) =>
          void moveMeeting(item, dayKey, start, end, duplicate)
        }
        onOpenDay={(dayKey) => go({ view: "day", date: dayKey })}
      />
    ) : view === "month" ? (
      <CalendarMonth
        {...gridProps}
        compact={isMobile}
        month={cursor.slice(0, 7)}
        onOpenDay={(dayKey) => go({ view: "day", date: dayKey })}
      />
    ) : view === "team" ? (
      <CalendarTeam
        compact={isMobile}
        currentUserId={currentUserId}
        days={days}
        entries={visible}
        onOpenDay={(dayKey, personId) =>
          go({ view: "day", date: dayKey, people: [personId] })
        }
        onSelect={select}
        people={people.filter((person) => shownPeople.includes(person.id))}
        timeZone={timeZone}
        todayKey={todayKey}
      />
    ) : (
      <CalendarAgenda
        empty={emptyState}
        entries={visible}
        loops={loops}
        onSelect={select}
        selectedId={selectedId}
        timeZone={timeZone}
        todayKey={todayKey}
        viewerId={currentUserId}
      />
    );

  const gridEmpty =
    !loadingRange &&
    view !== "agenda" &&
    visible.filter((entry) => !isMarker(entry)).length === 0;

  const panelNode =
    panel?.type === "form" ? (
      <CalendarEventForm
        busy={formBusy}
        className="bg-transparent"
        connections={connections}
        editingId={panel.editing?.eventId ?? null}
        initial={panel.initial}
        input={{ today: todayKey, people, viewerId: currentUserId }}
        key={`${panel.editing?.eventId ?? "new"}:${panel.initial.date}:${panel.initial.start}`}
        onClose={() => setPanel(null)}
        onDirtyChange={(dirty) => {
          formDirty.current = dirty;
        }}
        onDraftChange={setDraft}
        entries={items}
        onSubmit={submitForm}
        people={people}
        range={freeTimeRange ?? undefined}
        scopeError={scopeError}
        timeZone={timeZone}
      />
    ) : panel?.type === "fold" ? (
      <CalendarFoldPanel
        className="bg-transparent"
        day={panel.day}
        entries={visible.filter(
          (entry) =>
            loops.has(entry.id) &&
            calendarTypeOf(entry) === panel.layer &&
            dayKeyOf(entry.scheduledAt, timeZone) === panel.day,
        )}
        onClose={() => setPanel(null)}
        onSelect={select}
        onSpread={() => {
          void setState({
            fold: folded.filter((type) => type !== panel.layer),
          });
          setPanel(null);
        }}
        timeZone={timeZone}
        type={panel.layer}
      />
    ) : selected ? (
      <CalendarDetail
        actions={detailActions}
        className="bg-transparent"
        entry={selected}
        timeZone={timeZone}
      />
    ) : null;

  // Each opening mounts a new sheet. Reused while still closing, it dismisses
  // itself on the tap that reopened it, or lands under its own new overlay.
  const sheetOpen = panelNode !== null;
  const [sheet, setSheet] = useState({ open: sheetOpen, openings: 0 });
  if (sheet.open !== sheetOpen) {
    setSheet({
      open: sheetOpen,
      openings: sheet.openings + (sheetOpen ? 1 : 0),
    });
  }

  return (
    <div
      ref={root}
      className={cn(
        "bg-background relative flex min-h-[560px] overflow-hidden",
        // An embed is a card on its page; the tab fills the content area edge
        // to edge, out of the app's single gutter, under the header.
        embed
          ? "border-border h-[70dvh] w-full rounded-xl border"
          : "-mx-4 -mb-4 h-[calc(100dvh-10rem-var(--app-strip-height,0px)-env(safe-area-inset-bottom))] md:-mt-4 md:h-[calc(100dvh-4rem-var(--app-strip-height,0px))]",
      )}
      data-testid="workspace-calendar"
      data-view={view}
    >
      {currentUserId ? (
        <CalendarRealtimeBridge
          currentUserId={currentUserId}
          onInvalidated={() => undefined}
          workspaceId={workspaceId}
        />
      ) : null}
      {!embed && !isMobile && slot
        ? createPortal(
            <CalendarRail
              connections={connections}
              currentUserId={currentUserId}
              cursorDay={cursor}
              hiddenCalendars={hiddenCalendars}
              miniMonth={
                view === "week" || view === "team"
                  ? majorityMonth(days)
                  : cursor.slice(0, 7)
              }
              onConnectionVisibility={(connection, visibility) =>
                void setConnectionVisibility(connection.id, visibility)
              }
              onHiddenCalendarsChange={(ids) => {
                setHiddenLocal(ids);
                persist({ hidden: ids });
                if (state.hideCal) void setState({ hideCal: null });
              }}
              onMiniMonth={(month) => go({ date: `${month}-01` })}
              onPeopleChange={choosePeople}
              onPickDay={(dayKey) =>
                go({ date: dayKey, view: view === "agenda" ? "day" : view })
              }
              hints={hints}
              people={people}
              shownPeople={shownPeople}
              timeZone={timeZone}
              todayKey={todayKey}
            />,
            slot,
          )
        : null}

      <section className="flex min-w-0 flex-1 flex-col">
        {/* Narrower than the full row (tablet, or desktop beside the sidebar):
            the title takes its own line instead of being cut by the controls. */}
        <div className="@container/calendar-toolbar flex min-h-13 shrink-0 items-center gap-2 px-3 py-1 md:flex-wrap md:px-4">
          <h1
            className={cn(
              "min-w-0 truncate text-lg font-semibold outline-none md:@max-3xl/calendar-toolbar:basis-full",
              // Two years do not fit a phone's row: wrap instead of cutting one off.
              spansYears && "max-md:text-base max-md:whitespace-normal",
            )}
            data-calendar-heading
            tabIndex={-1}
          >
            {title}
            {titleYear ? (
              <span className="text-muted-foreground font-normal max-md:hidden">
                {" "}
                {titleYear}
              </span>
            ) : null}
            {viewingAs ? (
              <span className="text-muted-foreground ms-2 text-sm font-normal">
                {t("chips.viewingAs", { name: viewingAs.name })}
              </span>
            ) : null}
          </h1>
          <div aria-hidden className="min-w-2 flex-1" />
          {view !== "agenda" ? (
            <div className="bg-muted flex items-center rounded-lg p-0.5">
              <Button
                aria-label={t("previous")}
                onClick={() => step(-1)}
                size="icon"
                variant="ghost"
              >
                <ChevronLeft aria-hidden className="size-4" />
              </Button>
              <Button
                className="h-7 px-2 text-sm max-md:h-10"
                onClick={() => {
                  // Already on today's week: glide to now instead of reloading it.
                  const grid = document.querySelector<HTMLElement>(
                    "[data-testid=calendar-week]",
                  );
                  if (
                    (view === "week" || view === "day") &&
                    grid &&
                    days.includes(todayKey)
                  ) {
                    const now = hourOf(new Date(), timeZone);
                    grid.scrollTo({
                      top: Math.max(
                        0,
                        now * HOUR_PX + 72 - grid.clientHeight / 3,
                      ),
                      behavior: "smooth",
                    });
                    return;
                  }
                  go({ date: todayKey });
                }}
                size="sm"
                variant="ghost"
              >
                {t("today")}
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
            </div>
          ) : null}
          <ToggleGroup
            aria-label={t("view.label")}
            className="max-md:hidden"
            data-testid="calendar-views"
            onValueChange={(value) => {
              const next = CALENDAR_VIEWS.find(
                (candidate) => candidate === value,
              );
              if (next) setView(next);
            }}
            type="single"
            value={view}
          >
            {(embed ? CALENDAR_VIEWS : DESKTOP_VIEWS)
              .filter((candidate) => embed !== "social" || candidate !== "team")
              .map((candidate) => (
                <ToggleGroupItem key={candidate} value={candidate}>
                  {t(`view.${candidate}`)}
                </ToggleGroupItem>
              ))}
          </ToggleGroup>
          {searchOpen ? (
            <label className="bg-muted text-muted-foreground focus-within:ring-ring flex h-8 shrink-0 items-center gap-1.5 rounded-lg ps-2.5 pe-1 focus-within:ring-2 max-md:hidden">
              {searching ? (
                <Loader2
                  aria-hidden
                  className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                  data-testid="calendar-search-loading"
                />
              ) : (
                <Search aria-hidden className="size-4 shrink-0" />
              )}
              <input
                aria-busy={searching}
                aria-label={t("toolbar.search")}
                className="text-foreground w-36 min-w-0 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground"
                onBlur={() => {
                  if (!query) setSearchOpen(false);
                }}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setQuery("");
                    setSearchOpen(false);
                  }
                }}
                placeholder={t("toolbar.search")}
                ref={searchRef}
                value={query}
              />
              {query ? (
                <button
                  aria-label={t("toolbar.clearSearch")}
                  className="hit-area hover:text-foreground rounded-sm p-1"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                  type="button"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              ) : null}
            </label>
          ) : (
            <Button
              aria-label={t("toolbar.search")}
              className="max-md:hidden"
              onClick={openSearch}
              size="icon"
              variant="ghost"
            >
              <Search aria-hidden className="size-4" />
            </Button>
          )}
          {!embed && !state.viewAs && currentUserId ? (
            <CalendarCopyFreeTimes
              // A phone's date navigation leaves no room; Agenda has none.
              className={view === "agenda" ? undefined : "max-md:hidden"}
              timeZone={timeZone}
              viewerId={currentUserId}
            />
          ) : null}
          {!embed ? (
            <CalendarShow
              agenda={view === "agenda"}
              availableTypes={availableTypes}
              layers={layers}
              onAgenda={(on) => setView(on ? "agenda" : "week")}
              onLayersChange={chooseLayers}
              viewAs={
                canViewAs && people.length > 1
                  ? {
                      people,
                      currentUserId,
                      value: state.viewAs,
                      onChange: (userId) => go({ viewAs: userId }),
                    }
                  : undefined
              }
            />
          ) : null}
          {embed !== "social" ? (
            <Button
              aria-label={t("toolbar.newEvent")}
              className="rounded-full max-md:hidden"
              data-testid="calendar-new-event"
              onClick={(event) =>
                openForm(null, null, false, event.currentTarget)
              }
              size="icon"
              variant="default"
            >
              <Plus aria-hidden className="size-4" />
            </Button>
          ) : null}
        </div>
        {embed !== "social" && !panelNode ? (
          <Button
            aria-label={t("toolbar.newEvent")}
            className="fixed end-4 bottom-24 z-30 size-14 rounded-full shadow-lg md:hidden"
            data-testid="calendar-new-event-fab"
            onClick={() => openForm()}
            size="icon"
            variant="default"
          >
            <Plus aria-hidden className="size-6" />
          </Button>
        ) : null}
        <div className="px-2 pb-2 md:hidden">
          <ToggleGroup
            aria-label={t("view.label")}
            className="w-full"
            onValueChange={(value) => {
              const next = CALENDAR_VIEWS.find(
                (candidate) => candidate === value,
              );
              if (next) setView(next);
            }}
            type="single"
            value={view}
          >
            {CALENDAR_VIEWS.filter(
              (candidate) => embed !== "social" || candidate !== "team",
            ).map((candidate) => (
              <ToggleGroupItem
                className="flex-1"
                key={candidate}
                value={candidate}
              >
                {t(`view.${candidate}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        {embed === "social" ? (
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
          {!online ? (
            <p
              className="bg-muted text-muted-foreground px-4 py-1.5 text-center text-xs"
              role="status"
            >
              {t("offline")}
            </p>
          ) : null}
          {missingMeetingsLine ? (
            <p
              className="bg-muted text-muted-foreground px-4 py-1.5 text-center text-xs"
              data-testid="calendar-missing-meetings"
              role="status"
            >
              {missingMeetingsLine}
            </p>
          ) : null}
          {gridEmpty ? (
            <div
              className="text-muted-foreground pointer-events-none absolute inset-x-0 top-24 z-[5] flex flex-col items-center gap-3 text-center text-sm"
              role="status"
            >
              {emptyState}
            </div>
          ) : null}
          <div
            className={cn(
              "calendar-in relative flex min-h-0 flex-1 flex-col",
              searchResultsClass(searching || loadingRange),
            )}
            aria-busy={searching || loadingRange}
            key={view}
            onWheel={(event) => {
              // A sideways two-finger swipe turns the page; vertical scroll is left alone.
              if (view === "agenda") return;
              if (Math.abs(event.deltaX) < Math.abs(event.deltaY) * 2) return;
              wheelX.current += event.deltaX;
              if (Math.abs(wheelX.current) > 160 && !wheelLock.current) {
                wheelLock.current = true;
                step(wheelX.current > 0 ? 1 : -1);
                wheelX.current = 0;
                setTimeout(() => {
                  wheelLock.current = false;
                }, 700);
              }
            }}
            onTouchEnd={(event) => {
              const start = swipe.current;
              swipe.current = null;
              const touch = event.changedTouches[0];
              if (!start || !touch || view === "agenda") return;
              const dx = touch.clientX - start.x;
              if (Math.abs(dx) > 60 && Math.abs(touch.clientY - start.y) < 40)
                step(dx < 0 ? 1 : -1);
            }}
            onTouchStart={(event) => {
              const touch = event.touches[0];
              swipe.current = touch
                ? { x: touch.clientX, y: touch.clientY }
                : null;
            }}
          >
            <SearchResultsLoadingBar loading={searching || loadingRange} />
            {viewNode}
          </div>
          {helpOpen ? <CalendarKeysHelp /> : null}
        </div>
      </section>

      {panelNode && !isMobile ? (
        <Popover
          onOpenChange={(open) => {
            if (!open) setPanel(null);
          }}
          open
        >
          <PopoverAnchor
            virtualRef={
              linked?.type === "entry"
                ? { current: linkedEntryAnchor(linked.id) }
                : (anchor as React.RefObject<{
                    getBoundingClientRect(): DOMRect;
                  }>)
            }
          />
          <PopoverContent
            align="start"
            avoidCollisions
            className="calendar-popover max-h-[min(640px,calc(100dvh-32px))] w-80 overflow-y-auto p-0"
            collisionPadding={16}
            onCloseAutoFocus={(event) => {
              // Back to the block it described, not the top of the page; to
              // the Calendar's heading when that block is not shown.
              event.preventDefault();
              const id = lastEntryId.current;
              const block = id
                ? root.current?.querySelector<HTMLElement>(
                    `[data-entry-id="${CSS.escape(id)}"]`,
                  )
                : null;
              (
                block ??
                root.current?.querySelector<HTMLElement>(
                  "[data-calendar-heading]",
                )
              )?.focus();
            }}
            onInteractOutside={(event) => {
              if (panel?.type === "form" && formDirty.current)
                event.preventDefault();
            }}
            onOpenAutoFocus={(event) => {
              // A title field takes focus itself; a details card does not need a
              // ring, unless a link opened it and focus has nowhere else to be.
              if (panel?.type !== "form" && !linked) event.preventDefault();
            }}
            side="right"
            sideOffset={10}
          >
            {panelNode}
          </PopoverContent>
        </Popover>
      ) : null}
      {isMobile ? (
        <Sheet
          key={sheet.openings}
          onOpenChange={(open) => (open ? undefined : setPanel(null))}
          open={sheetOpen}
        >
          <SheetContent
            className="max-h-[72dvh] overflow-y-auto rounded-t-xl p-0"
            side="bottom"
          >
            <span
              aria-hidden
              className="bg-muted-foreground mx-auto opacity-30 mt-2 block h-1 w-9 rounded-full"
            />
            <SheetTitle className="sr-only">{t("detail.label")}</SheetTitle>
            {panelNode}
          </SheetContent>
        </Sheet>
      ) : null}

      <ConfirmRemove
        body={
          deleting?.provider === SOKOSUMI_CALENDAR
            ? t("form.deleteBodyOwn")
            : t("form.deleteBody", {
                provider: providerLabel(deleting?.provider ?? "googlecalendar"),
              })
        }
        busy={deleteBusy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void deleteMeeting(deleting);
        }}
        open={deleting !== null}
        title={t("form.deleteTitle", { title: deleting?.title ?? "" })}
      />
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

/** The block a linked entry shows as, once drawn; the middle of the screen until then. */
function linkedEntryAnchor(id: string) {
  return {
    getBoundingClientRect: () =>
      document
        .querySelector(`[data-entry-id="${CSS.escape(id)}"]`)
        ?.getBoundingClientRect() ??
      new DOMRect(window.innerWidth / 2 - 1, window.innerHeight / 3, 2, 2),
  };
}
