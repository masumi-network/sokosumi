"use client";

import FullCalendar, { type EventDropInfo } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import classicTheme from "@fullcalendar/react/themes/classic";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/classic/theme.css";
import "@fullcalendar/react/themes/classic/palette.css";
import {
  type SocialPostCalendarItem,
  type SocialPostStatus as SocialPostStatusValue,
  type TaskStatus as TaskStatusValue,
  type WorkspaceCalendarEntry,
  type WorkspaceCalendarItem,
  type WorkspaceCalendarSource,
} from "@sokosumi/core-client";
import { isValidTimezone } from "@sokosumi/utils";
import {
  addDays,
  addMonths,
  endOfMonth,
  endOfWeek,
  format,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import {
  Bot,
  Building2,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  Clock3,
  Ellipsis,
  Plus,
  Repeat,
  User,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type DateTimeFormatOptions,
  useFormatter,
  useLocale,
  useTranslations,
} from "next-intl";
import { useQueryStates } from "nuqs";
import {
  type PointerEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Temporal } from "temporal-polyfill";
import {
  CALENDAR_STATUSES,
  CALENDAR_VIEWS,
  type CalendarView,
  calendarParsers,
  SOCIAL_CALENDAR_VIEWS,
  SOCIAL_POST_STATUSES,
} from "@/app/calendar/calendar-parsers";
import {
  availableCalendarTypes,
  type CalendarType,
  calendarTypesQuery,
  isSocialOnly,
  selectedCalendarTypes,
} from "@/app/calendar/calendar-types";
import { ListMobileCreateFab } from "@/app/components/list-mobile-create-fab";
import { useReportMovedSocialPostQuotes } from "@/app/projects/components/social-posts/social-post-quote";
import { AssigneeAvatar } from "@/app/tasks/components/assignee-avatar";
import { useCreateTaskModal } from "@/app/tasks/components/create-task-modal";
import { storeTasksReturnPath } from "@/app/tasks/components/task-navigation";
import { TaskStatusBadge } from "@/app/tasks/components/task-status-badge";
import type { TaskAssigneeView } from "@/app/tasks/types/task-board";
import {
  TASK_SCHEDULES_PATH,
  taskSchedulePath,
} from "@/app/tasks/utils/task-schedule-view";
import { type FilterDropdownMenuSection } from "@/components/common/filter-dropdown-menu";
import { socialPlatformFilterSection } from "@/components/social-platform-filter";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { useCalendarMobileAgendaDefault } from "@/hooks/effects/use-calendar-mobile-agenda-default";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useLoadWhenVisible } from "@/hooks/effects/use-load-when-visible";
import { useIsMobile } from "@/hooks/effects/use-mobile";
import { useResizeObserver } from "@/hooks/effects/use-resize-observer";
import { useUrlTimezone } from "@/hooks/effects/use-url-timezone";
import { useWorkspaceCalendarGridPageDrain } from "@/hooks/effects/use-workspace-calendar-grid-page-drain";
import { useWorkspaceCalendarRenderEpoch } from "@/hooks/effects/use-workspace-calendar-render-epoch";
import { CalendarRealtimeBridge } from "@/lib/ably/calendar-realtime-bridge";
import { coreClient } from "@/lib/clients/core.browser.client";
import {
  calendarZoneInstant,
  formatTimezoneLabel,
  getDefaultTimezone,
  getTimezoneOptions,
} from "@/lib/schedules/timezones";
import { utcToDateTimeLocalInTimezone } from "@/lib/schedules/zoned-datetime";
import { cn } from "@/lib/utils";
import { schedulableRunAtLocalIso } from "@/lib/utils/task-schedule";
import {
  type CalendarFilterSurface,
  CalendarFilters,
} from "./calendar-filters";
import {
  type BotRunHandlers,
  type ChangeableBotRun,
  calendarCardClassName,
  FeatureCalendarEvent,
  featureEntryPlacement,
} from "./feature-calendar-event";
import {
  type ChangeableRun,
  changeRun,
  isChangeableRun,
  isMovedRun,
  isTaskEntry,
  useReportRunChangeFailure,
} from "./run-change";
import { RunMoveDialog } from "./run-move-dialog";
import {
  SocialDayAddSlot,
  SocialMobileCalendar,
  SocialWeekNumberSlot,
} from "./social-calendar-day";
import { SocialPostCalendarEvent } from "./social-post-calendar-event";
import {
  isChangeableSocialPost,
  rescheduleSocialPost,
  useReportSocialRescheduleFailure,
} from "./social-post-change";
import { SocialPostMoveDialog } from "./social-post-move-dialog";
import { SocialStatusSummary } from "./social-status-summary";
import { SourceMarker } from "./source-marker";
import { useBotRunChanges } from "./use-bot-run-changes";
import { useRunChanges } from "./use-run-changes";

function isCalendarStatus(value: string | null): value is TaskStatusValue {
  return value !== null && CALENDAR_STATUSES.some((status) => status === value);
}

function isSocialPostStatus(
  value: string | null,
): value is Exclude<SocialPostStatusValue, "DRAFT"> {
  return (
    value !== null && SOCIAL_POST_STATUSES.some((status) => status === value)
  );
}

export interface CalendarCoworker {
  id: string;
  image?: string;
  name: string;
  slug?: string;
  kind?: "coworker" | "user" | "sokoBot";
  avatarSeed?: string | null;
}

interface CalendarPeople {
  assignee: TaskAssigneeView | null;
  owner: CalendarCoworker | null;
}

/** Joins an item's assignee and owner ids against the workspace roster. */
function findCalendarPeople(
  item: WorkspaceCalendarItem,
  coworkers: CalendarCoworker[],
): CalendarPeople {
  const assigneeCoworker = item.taskAssigneeUserId
    ? coworkers.find(
        ({ id, kind }) => kind === "user" && id === item.taskAssigneeUserId,
      )
    : item.taskAssigneeId
      ? coworkers.find(
          ({ id, kind }) => kind !== "user" && id === item.taskAssigneeId,
        )
      : undefined;
  return {
    assignee: assigneeCoworker
      ? { ...assigneeCoworker, kind: assigneeCoworker.kind ?? "coworker" }
      : null,
    owner:
      coworkers.find(
        ({ id, kind }) => kind === "user" && id === item.taskOwnerId,
      ) ?? null,
  };
}

interface WorkspaceCalendarProps {
  searchField?: ReactNode;
  /**
   * A fixed set of features, as when another page embeds the Calendar: the
   * Show filter is left out rather than offered and then ignored.
   */
  types?: readonly CalendarType[];
  /** Newsletter is offered in the Show filter only where the workspace has it. */
  newsletterEnabled?: boolean;
  activeOrganizationId?: string | null;
  currentUserId?: string | null;
  initialDate: string;
  items: WorkspaceCalendarEntry[];
  latestDate?: string;
  sources?: WorkspaceCalendarSource[];
  pagination?: {
    limit: number;
    nextCursor: string | null;
  } | null;
  range?: {
    from: Date;
    to: Date;
  };
  renderedTimezone?: string;
  coworkers?: CalendarCoworker[];
  lockedProjectId?: string;
  workspaceId?: string | null;
}

function parseCalendarDate(value: string, fallback: string): Date {
  try {
    return new Date(`${Temporal.PlainDate.from(value).toString()}T12:00:00`);
  } catch {
    return new Date(`${Temporal.PlainDate.from(fallback).toString()}T12:00:00`);
  }
}

function getCalendarDayKey(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

function getProjectIdFromSource(
  source: WorkspaceCalendarSource,
): string | null {
  if (source.sourceType !== "PROJECT") {
    return null;
  }

  const projectId = source.sourceId.replace(/^project:/, "");
  return projectId ? projectId : null;
}

export function getCalendarItemDateKey(date: Date, timeZone = "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = part.value;
    }
  }

  return `${values.year}-${values.month}-${values.day}`;
}

function getRangeLabel(
  formatDate: ReturnType<typeof useFormatter>["dateTime"],
  date: Date,
  view: CalendarView,
) {
  // The range is a run of local calendar days, but the formatter renders in the
  // request's zone, which differs from the runtime's local zone during SSR and
  // before the time zone cookie exists. Show each day as itself, read as UTC.
  const formatDay = (day: Date, options: DateTimeFormatOptions) =>
    formatDate(new Date(`${getCalendarDayKey(day)}T12:00:00Z`), {
      ...options,
      timeZone: "UTC",
    });

  if (view === "week") {
    return `${formatDay(startOfWeek(date), { month: "short", day: "numeric" })} - ${formatDay(endOfWeek(date), { month: "short", day: "numeric", year: "numeric" })}`;
  }

  return formatDay(date, { month: "long", year: "numeric" });
}

function calendarTodayKey(timeZone: string): string {
  return Temporal.Now.plainDateISO(timeZone).toString();
}

/** The first and last `yyyy-MM-dd` day of the week or month the header names. */
function periodDayKeys(
  date: Date,
  view: CalendarView,
): { firstDayKey: string; lastDayKey: string } {
  return view === "week"
    ? {
        firstDayKey: format(startOfWeek(date), "yyyy-MM-dd"),
        lastDayKey: format(endOfWeek(date), "yyyy-MM-dd"),
      }
    : {
        firstDayKey: format(startOfMonth(date), "yyyy-MM-dd"),
        lastDayKey: format(endOfMonth(date), "yyyy-MM-dd"),
      };
}

/** Whether a `yyyy-MM-dd` day is in the week or month the header names. */
function isInPeriod(dayKey: string, date: Date, view: CalendarView): boolean {
  const { firstDayKey, lastDayKey } = periodDayKeys(date, view);
  return dayKey >= firstDayKey && dayKey <= lastDayKey;
}

function isShowingToday(
  date: Date,
  view: CalendarView,
  timeZone: string,
): boolean {
  return isInPeriod(calendarTodayKey(timeZone), date, view);
}

function isDraggableCalendarEntry(item: WorkspaceCalendarEntry) {
  return isChangeableRun(item) || isChangeableSocialPost(item);
}

interface RunHandlers extends BotRunHandlers {
  onMoveRun: (item: ChangeableRun) => void;
  onRestoreRun: (item: ChangeableRun) => void;
  onSkipRun: (item: ChangeableRun) => void;
  onOpen: (path: string) => void;
}

function CalendarEvent({
  item,
  people,
  onMoveRun,
  onRestoreRun,
  onSkipRun,
  onOpen,
  source,
  timeText,
}: RunHandlers & {
  item: WorkspaceCalendarItem;
  people: CalendarPeople;
  source: WorkspaceCalendarSource | undefined;
  timeText: string | undefined;
}) {
  const t = useTranslations("App.Calendar");
  const peopleId = useId();
  const { scheduleId } = item;
  const [menuOpen, setMenuOpen] = useState(false);
  // Where a mouse drag began on a card FullCalendar will not move.
  const dragAttemptOrigin = useRef<{ x: number; y: number } | null>(null);
  // That drag's pointerup still clicks. Do not treat it as a tap.
  const suppressClick = useRef(false);
  const sourceName = source?.displayName ?? t(`source.${item.sourceType}`);
  const sourceMarker = (
    <SourceMarker decorative source={source} sourceName={sourceName} />
  );
  const peopleNames = [people.assignee?.name, people.owner?.name]
    .filter((name): name is string => Boolean(name?.trim()))
    .join(", ");
  const peopleStack = peopleNames ? (
    <>
      <span
        aria-hidden
        className="flex shrink-0 items-center -space-x-1"
        data-testid="calendar-event-people"
        title={peopleNames}
      >
        {people.assignee ? <AssigneeAvatar assignee={people.assignee} /> : null}
        {people.owner ? (
          <UserProfileAvatar
            className="z-10"
            image={people.owner.image}
            name={people.owner.name}
          />
        ) : null}
      </span>
      <span className="sr-only" id={peopleId}>
        {peopleNames}
      </span>
    </>
  ) : null;

  const menuButton = (
    <DropdownMenuTrigger asChild>
      <button
        aria-describedby={peopleNames ? peopleId : undefined}
        aria-label={t("event.accessibleName", {
          source: sourceName,
          task: item.taskName,
        })}
        className="text-muted-foreground press hover:bg-muted hover:text-foreground focus-visible:ring-ring focus-visible:inset-ring-1 focus-visible:inset-ring-ring ml-auto flex size-5 shrink-0 cursor-pointer items-center justify-center rounded outline-none focus-visible:ring-2"
        // Radix already toggled on pointerdown; the click must not reach the
        // card's own open handler.
        onClick={(event) => event.stopPropagation()}
        type="button"
      >
        <Ellipsis aria-hidden className="size-4" />
      </button>
    </DropdownMenuTrigger>
  );

  const cardClassName = calendarCardClassName(true);
  // FullCalendar silently ignores a drag on a Run the caller cannot move;
  // say which ones move once the mouse has clearly started.
  const dragAttemptHandlers = {
    onPointerDown: (event: PointerEvent) => {
      suppressClick.current = false;
      dragAttemptOrigin.current =
        event.pointerType !== "touch" && !isChangeableRun(item)
          ? { x: event.clientX, y: event.clientY }
          : null;
    },
    onPointerLeave: () => {
      dragAttemptOrigin.current = null;
    },
    onPointerMove: (event: PointerEvent) => {
      const origin = dragAttemptOrigin.current;
      if (
        !origin ||
        Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 8
      ) {
        return;
      }
      dragAttemptOrigin.current = null;
      suppressClick.current = true;
      toast.info(t("event.moveNotAllowed"));
    },
    onPointerUp: () => {
      dragAttemptOrigin.current = null;
    },
  };
  function onTap(open: () => void) {
    return () => {
      if (suppressClick.current) {
        suppressClick.current = false;
        return;
      }
      open();
    };
  }
  const cardContent = (trailing: ReactNode) => (
    <>
      <span className="flex w-full min-w-0 items-center gap-1">
        {sourceMarker}
        {timeText ? (
          <span className="text-muted-foreground shrink-0 tabular-nums">
            {timeText}
          </span>
        ) : null}
        <span className="text-muted-foreground min-w-0 flex-1 truncate">
          {sourceName}
        </span>
        {item.taskStatus ? (
          <TaskStatusBadge
            status={item.taskStatus}
            label={t(`status.${item.taskStatus}`)}
            showLabel={false}
            className="size-5 justify-center p-0"
          />
        ) : null}
      </span>
      <span className="line-clamp-2 w-full min-w-0">{item.taskName}</span>
      <span className="flex w-full min-w-0 items-center gap-1">
        {peopleStack}
        {trailing}
      </span>
    </>
  );

  // A card with a Task (a released Run or a Run at) opens that Task. Only
  // Runs still to come, which have no Task yet, carry a menu.
  const { taskId } = item;
  if (taskId) {
    return (
      <button
        aria-describedby={peopleNames ? peopleId : undefined}
        aria-label={t("event.accessibleName", {
          source: sourceName,
          task: item.taskName,
        })}
        className={cardClassName}
        data-testid="calendar-event"
        onClick={onTap(() => onOpen(`/tasks/${taskId}`))}
        type="button"
        {...dragAttemptHandlers}
      >
        {cardContent(null)}
      </button>
    );
  }

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      {/*
        The card is deliberately not the menu trigger: Radix opens on
        pointerdown and cancels the mousedown FullCalendar needs to start a
        drag. A click after a drop never lands here (the mouseup hits the
        drag mirror), so a click on the card is always a plain tap.
      */}
      <div
        className={cardClassName}
        data-testid="calendar-event"
        onClick={onTap(() => setMenuOpen(true))}
        {...dragAttemptHandlers}
      >
        {cardContent(menuButton)}
      </div>
      <DropdownMenuContent align="end">
        {isChangeableRun(item) ? (
          <>
            <DropdownMenuItem onSelect={() => onMoveRun(item)}>
              {t("event.moveRun")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onSkipRun(item)}>
              {t("event.skipRun")}
            </DropdownMenuItem>
            {isMovedRun(item) ? (
              <DropdownMenuItem onSelect={() => onRestoreRun(item)}>
                {t("event.restoreRun")}
              </DropdownMenuItem>
            ) : null}
          </>
        ) : null}
        {scheduleId ? (
          <DropdownMenuItem
            onSelect={() => onOpen(taskSchedulePath(scheduleId))}
          >
            {t("event.openSchedule")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CalendarView({
  canCreate,
  coworkers,
  date,
  emptyState,
  items,
  onDateClick,
  runHandlers,
  showProject,
  socialOnly,
  socialPostVariant,
  sources,
  timeZone,
  view,
}: {
  canCreate: boolean;
  coworkers: CalendarCoworker[];
  date: Date;
  /** What an empty period says: nothing yet, or nothing matching. */
  emptyState: ReactNode;
  items: WorkspaceCalendarEntry[];
  onDateClick: (date: Date) => void;
  runHandlers: RunHandlers;
  /** Off on one project's calendar, where every chip would repeat its name. */
  showProject: boolean;
  socialOnly: boolean;
  /** Social's own calendar draws its chips; the workspace Calendar lists posts. */
  socialPostVariant: "compact" | "month" | "week";
  sources: WorkspaceCalendarSource[];
  timeZone: string;
  view: CalendarView;
}) {
  const isMobile = useIsMobile();
  const [calendarElement, setCalendarElement] = useState<HTMLDivElement | null>(
    null,
  );
  const [fillHeight, setFillHeight] = useState<number | null>(null);
  const socialChips = socialPostVariant !== "compact";
  // Social's week is one row of days; let it reach the bottom of the screen
  // rather than stop under the last chip.
  const fillSpace = socialChips && view === "week" && !isMobile;
  const measureFillHeight = () => {
    if (!calendarElement) return;
    setFillHeight(
      Math.max(
        320,
        window.innerHeight - calendarElement.getBoundingClientRect().top - 24,
      ),
    );
  };
  useResizeObserver(
    fillSpace && calendarElement
      ? (calendarElement.parentElement ?? calendarElement)
      : null,
    measureFillHeight,
    { immediate: true },
  );
  useEventListener(
    fillSpace && calendarElement ? "window" : null,
    "resize",
    measureFillHeight,
  );
  const formatDate = useFormatter().dateTime;
  const t = useTranslations("App.Calendar");
  const reportRunChangeFailure = useReportRunChangeFailure();
  const reportSocialRescheduleFailure = useReportSocialRescheduleFailure();
  const reportMovedQuotes = useReportMovedSocialPostQuotes();
  // Optimistic overlay for an in-flight drop: the event renders at the time it
  // was dropped at until Core confirms it or the rollback removes it.
  const [pendingMoves, setPendingMoves] = useState<
    Record<string, { item: WorkspaceCalendarEntry; scheduledAt: Date }>
  >({});
  // The post whose Reschedule dialog is open: the drop without a pointer.
  const [movingPost, setMovingPost] = useState<SocialPostCalendarItem | null>(
    null,
  );
  // Unchanged server snapshots retain the move until its time or revision changes.
  const retainedMoves = Object.entries(pendingMoves).filter(([, move]) => {
    const current = items.find((item) => item.id === move.item.id);
    if (
      !current ||
      current.scheduledAt.getTime() !== move.item.scheduledAt.getTime()
    ) {
      return false;
    }
    return current.kind === "socialPost"
      ? move.item.kind === "socialPost" &&
          current.revision === move.item.revision
      : isTaskEntry(current) &&
          isTaskEntry(move.item) &&
          current.scheduleRevision === move.item.scheduleRevision;
  });
  if (retainedMoves.length !== Object.keys(pendingMoves).length) {
    setPendingMoves(Object.fromEntries(retainedMoves));
  }
  const pluginView = {
    month: "dayGridMonth",
    week: "dayGridWeek",
  }[view === "agenda" ? "week" : view];

  function clearPendingMove(runId: string) {
    setPendingMoves((moves) => {
      const { [runId]: _dropped, ...rest } = moves;
      return rest;
    });
  }

  async function handleEventDrop(info: EventDropInfo) {
    const item = items.find(({ id }) => id === info.event.id);
    const scheduledAt = info.event.start;
    if (!item || !scheduledAt) {
      info.revert();
      return;
    }

    if (isChangeableRun(item)) {
      setPendingMoves((moves) => ({
        ...moves,
        [item.id]: { item, scheduledAt },
      }));
      try {
        const result = await changeRun(item, { action: "move", scheduledAt });
        if (!result.ok) {
          clearPendingMove(item.id);
          info.revert();
          reportRunChangeFailure(result.error.kind);
          return;
        }
        // No router.refresh() after a write here: each action revalidates,
        // so its response already carries this page. A refresh on top holds
        // that render back until a second full page render ends.
      } catch {
        clearPendingMove(item.id);
        info.revert();
        reportRunChangeFailure("failed");
      }
      return;
    }

    if (isChangeableSocialPost(item)) {
      await moveSocialPost(item, scheduledAt, info.revert);
      return;
    }

    info.revert();
  }

  /**
   * A post to a new time, by drop or by the Reschedule dialog: it shows there
   * at once and goes back, with a toast, if Core refuses.
   */
  async function moveSocialPost(
    item: SocialPostCalendarItem,
    scheduledAt: Date,
    revert?: () => void,
  ) {
    setPendingMoves((moves) => ({
      ...moves,
      [item.id]: { item, scheduledAt },
    }));
    try {
      const result = await rescheduleSocialPost(item, scheduledAt);
      if (!result.ok) {
        clearPendingMove(item.id);
        revert?.();
        reportSocialRescheduleFailure(result.error);
        return;
      }
      reportMovedQuotes(result.value);
    } catch {
      clearPendingMove(item.id);
      revert?.();
      reportSocialRescheduleFailure();
    }
  }

  const moveDialog = movingPost ? (
    <SocialPostMoveDialog
      item={movingPost}
      key={movingPost.id}
      onClose={() => setMovingPost(null)}
      onMove={(scheduledAt) => void moveSocialPost(movingPost, scheduledAt)}
      timeZone={timeZone}
    />
  ) : null;

  const dateKey = getCalendarDayKey(date);
  const todayKey = calendarTodayKey(timeZone);

  if (socialChips && isMobile && view !== "agenda") {
    return (
      <>
        <SocialMobileCalendar
          date={date}
          dayKeyOf={(item) =>
            getCalendarItemDateKey(item.scheduledAt, timeZone)
          }
          items={items
            .filter((item) => item.kind === "socialPost")
            .map((item) => {
              const pendingStart = pendingMoves[item.id]?.scheduledAt;
              return pendingStart
                ? { ...item, scheduledAt: pendingStart }
                : item;
            })}
          key={dateKey}
          onReschedule={setMovingPost}
          showProject={showProject}
          timeZone={timeZone}
          todayKey={todayKey}
          view={view}
        />
        {moveDialog}
      </>
    );
  }

  if (view === "agenda") {
    const days = Map.groupBy(items, (item) =>
      getCalendarItemDateKey(item.scheduledAt, timeZone),
    );
    return (
      <div
        className="bg-card-background flex flex-col gap-4 rounded-xl p-3"
        data-testid="calendar-agenda"
      >
        {/* Panel section label, inset to match Files' day labels (24px from the panel edge). */}
        <h2 className="text-muted-foreground px-3 text-xs font-medium">
          {t("agenda.upcoming")}
        </h2>
        {items.length === 0 && emptyState ? (
          <div className="bg-background text-muted-foreground rounded-lg border border-border p-8 text-center text-sm">
            {emptyState}
          </div>
        ) : null}
        {Array.from(days, ([day, dayItems]) => (
          <section
            className="bg-background overflow-hidden rounded-lg border border-border"
            key={day}
          >
            <h3 className="bg-muted flex items-center justify-between gap-2 border-b px-3 py-2 text-sm font-semibold">
              <span>
                {formatDate(dayItems[0].scheduledAt, {
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                  timeZone,
                })}
              </span>
              <span>
                {formatDate(dayItems[0].scheduledAt, {
                  weekday: "long",
                  timeZone,
                })}
              </span>
            </h3>
            <ul className="flex flex-col gap-2 p-3">
              {dayItems.map((item) => (
                <li key={item.id}>
                  {item.kind === "socialPost" ? (
                    <SocialPostCalendarEvent
                      item={item}
                      timeZone={timeZone}
                      variant={socialPostVariant}
                    />
                  ) : isTaskEntry(item) ? (
                    <CalendarEvent
                      item={item}
                      people={findCalendarPeople(item, coworkers)}
                      {...runHandlers}
                      source={sources.find(
                        ({ sourceId }) => sourceId === item.sourceId,
                      )}
                      timeText={formatDate(item.scheduledAt, "time", {
                        timeZone,
                      })}
                    />
                  ) : (
                    <FeatureCalendarEvent
                      item={item}
                      {...runHandlers}
                      source={sources.find(
                        ({ sourceId }) => sourceId === item.sourceId,
                      )}
                      timeText={formatDate(item.scheduledAt, "time", {
                        timeZone,
                      })}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    );
  }

  return (
    <>
      <div
        className="app-scrollbar workspace-calendar-theme overflow-x-auto rounded-xl bg-card-background"
        ref={setCalendarElement}
        data-can-create={canCreate ? "true" : undefined}
        data-view={view}
        data-testid={`calendar-${view}`}
      >
        <FullCalendar
          borderless
          dayCellClass={
            canCreate
              ? "hover:bg-muted motion-safe:transition-colors motion-safe:duration-150 motion-safe:ease-out"
              : socialChips
                ? "group/day relative"
                : undefined
          }
          key={`${dateKey}-${timeZone}-${view}`}
          plugins={[classicTheme, dayGridPlugin, interactionPlugin]}
          initialDate={dateKey}
          initialView={pluginView}
          events={items.map((item) => ({
            id: item.id,
            ...(item.kind === "socialPost" || isTaskEntry(item)
              ? {
                  title: item.kind === "socialPost" ? item.text : item.taskName,
                  allDay: false,
                  start: (
                    pendingMoves[item.id]?.scheduledAt ?? item.scheduledAt
                  ).toISOString(),
                }
              : featureEntryPlacement(item)),
            // Per-event: a released or unowned Run is visible but not draggable.
            startEditable: isDraggableCalendarEntry(item),
            durationEditable: false,
          }))}
          timeZone={timeZone}
          // Every entry is an instant. FullCalendar's default hour ran a run
          // after 11 PM into the next day's cell.
          defaultTimedEventDuration={0}
          headerToolbar={false}
          height={fillSpace && fillHeight ? fillHeight : "auto"}
          // Timed events default to "list-item" (dot + time + title); the card
          // already carries the time, so the dot was the only leftover. Block
          // mode paints the theme's event blue behind the card; the card is
          // the only fill wanted.
          eventDisplay="block"
          eventColor="transparent"
          {...(socialChips
            ? {
                // Rows start low and grow with their posts: FullCalendar's
                // default ratio leaves a mostly empty month.
                aspectRatio: 2.4,
                // A day shows its first few posts; the rest are one tap away
                // in FullCalendar's day popover, drawn with the same chips.
                dayMaxEvents: view === "month" ? 3 : false,
                moreLinkContent: ({ num }: { num: number }) =>
                  t("socialPost.more", { count: num }),
                moreLinkHint: (num: number) =>
                  t("socialPost.moreHint", { count: num }),
                // The month leaves a narrow gutter on the left for each row's
                // ISO week number, outside the grid's border so the boxes
                // stay whole.
                viewClass: view === "month" ? "!ms-8" : undefined,
                dayCellTopContent: (cell: {
                  dayNumberText: string;
                  inPopover: boolean;
                }) => (
                  <>
                    {cell.dayNumberText}
                    {cell.inPopover ? null : (
                      <>
                        <SocialWeekNumberSlot />
                        <SocialDayAddSlot
                          className="absolute top-1 start-1 z-10 opacity-0 group-hover/day:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                          timeZone={timeZone}
                          todayKey={todayKey}
                        />
                      </>
                    )}
                  </>
                ),
                dayHeaderClass: "relative",
                dayHeaderContent: (header: { text: string }) => (
                  <>
                    {header.text}
                    {view === "week" ? (
                      <SocialDayAddSlot
                        className="absolute end-1 top-1/2 z-10 -translate-y-1/2"
                        timeZone={timeZone}
                        todayKey={todayKey}
                      />
                    ) : null}
                  </>
                ),
              }
            : {})}
          editable={false}
          eventDurationEditable={false}
          eventAllow={(_span, movingEvent) => {
            const item = movingEvent
              ? items.find(({ id }) => id === movingEvent.id)
              : undefined;
            return Boolean(item && isDraggableCalendarEntry(item));
          }}
          eventDrop={(info) => void handleEventDrop(info)}
          eventContent={(eventInfo) => {
            const item = items.find(({ id }) => id === eventInfo.event.id);
            if (!item) {
              return eventInfo.event.title;
            }
            const start = eventInfo.event.start;
            if (item.kind === "socialPost") {
              const pendingStart = pendingMoves[item.id]?.scheduledAt;
              return (
                <div className="w-full max-w-full min-w-0 overflow-hidden">
                  <SocialPostCalendarEvent
                    item={
                      pendingStart
                        ? { ...item, scheduledAt: pendingStart }
                        : item
                    }
                    onReschedule={setMovingPost}
                    showProject={showProject}
                    timeZone={timeZone}
                    variant={socialPostVariant}
                  />
                </div>
              );
            }
            if (!isTaskEntry(item)) {
              return (
                <FeatureCalendarEvent
                  item={item}
                  {...runHandlers}
                  source={sources.find(
                    ({ sourceId }) => sourceId === item.sourceId,
                  )}
                  timeText={
                    start ? formatDate(start, "time", { timeZone }) : undefined
                  }
                />
              );
            }
            return (
              <CalendarEvent
                item={item}
                people={findCalendarPeople(item, coworkers)}
                {...runHandlers}
                source={sources.find(
                  ({ sourceId }) => sourceId === item.sourceId,
                )}
                // FullCalendar's own timeText is en-US shorthand ("8a") in every
                // locale; format the instant in the calendar zone ourselves.
                timeText={
                  start ? formatDate(start, "time", { timeZone }) : undefined
                }
              />
            );
          }}
          dateClick={(dateInfo) => onDateClick(dateInfo.date)}
        />
      </div>
      {moveDialog}
    </>
  );
}

export function WorkspaceCalendar({
  calendarKey,
  ...props
}: WorkspaceCalendarProps & { calendarKey?: string }) {
  // Choosing features reloads the data scope. Keep its open controls across that remount.
  const [surface, setSurface] = useState<CalendarFilterSurface>(null);
  return (
    <WorkspaceCalendarView
      key={calendarKey}
      {...props}
      surface={surface}
      setSurface={setSurface}
    />
  );
}

function WorkspaceCalendarView({
  surface,
  setSurface,
  searchField,
  activeOrganizationId = null,
  currentUserId = null,
  initialDate,
  items,
  latestDate,
  sources = [],
  pagination = null,
  range,
  renderedTimezone,
  coworkers = [],
  lockedProjectId,
  workspaceId = null,
  types,
  newsletterEnabled = false,
}: WorkspaceCalendarProps & {
  surface: CalendarFilterSurface;
  setSurface: (next: CalendarFilterSurface) => void;
}) {
  const t = useTranslations("App.Calendar");
  const locale = useLocale();
  const tFilters = useTranslations("App.Tasks.Filters");
  const tPostStatus = useTranslations("App.Projects.SocialPosts.status");
  const formatDate = useFormatter().dateTime;
  const router = useRouter();
  const { handleOpenWithDefaults } = useCreateTaskModal();
  const [queryState, setState] = useQueryStates(calendarParsers);
  // Social's own page locks `types` to Social posts. Task filters in the URL
  // would empty that grid and leak into later calendar pages, so hide them.
  const state =
    types != null && isSocialOnly(types)
      ? {
          ...queryState,
          assigneeId: null,
          assigneeUserId: null,
          status: null,
        }
      : queryState;
  const [loadedItems, setLoadedItems] = useState(items);
  const [shownItems, changeShownRun] = useRunChanges(loadedItems);
  const [nextCursor, setNextCursor] = useState(pagination?.nextCursor ?? null);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [isLoadingRuns, setIsLoadingRuns] = useState(false);
  const agendaBoundaryRef = useRef<HTMLDivElement>(null);
  // The page already requested, keyed on the server items too so a refreshed
  // server page that reuses a cursor string drains again.
  const requestedPageRef = useRef<{
    cursor: string;
    items: WorkspaceCalendarEntry[];
  } | null>(null);
  const [movingRun, setMovingRun] = useState<ChangeableRun | null>(null);
  const [movingBotRun, setMovingBotRun] = useState<ChangeableBotRun | null>(
    null,
  );
  const { moveBotRun, restoreBotRun, skipBotRun } = useBotRunChanges();
  const calendarAccessGeneration = useRef(0);
  const hasActivatedRef = useRef(false);

  // Reset on a new server page during render, not in an effect, so a stale
  // (possibly cleared/rescheduled) item never commits for a frame before
  // correcting (react.dev: adjust state during render on prop change).
  const [prevItems, setPrevItems] = useState(items);
  const [prevServerNextCursor, setPrevServerNextCursor] = useState(
    pagination?.nextCursor ?? null,
  );
  if (
    items !== prevItems ||
    (pagination?.nextCursor ?? null) !== prevServerNextCursor
  ) {
    // A request from the previous snapshot must not append stale Runs.
    calendarAccessGeneration.current += 1;
    setPrevItems(items);
    setPrevServerNextCursor(pagination?.nextCursor ?? null);
    setIsLoadingRuns(false);
    setLoadedItems(items);
    setNextCursor(pagination?.nextCursor ?? null);
    setLoadMoreError(false);
  }

  const calendarRenderEpoch = useWorkspaceCalendarRenderEpoch(hasActivatedRef);

  const requestedDate = parseCalendarDate(
    state.date ?? initialDate,
    initialDate,
  );
  const latestCalendarDate = latestDate
    ? parseCalendarDate(latestDate, initialDate)
    : null;
  const date =
    latestCalendarDate &&
    startOfMonth(requestedDate) > startOfMonth(latestCalendarDate)
      ? latestCalendarDate
      : requestedDate;
  const timeZone = isValidTimezone(state.timezone)
    ? state.timezone
    : getDefaultTimezone();
  const isMobile = useIsMobile();
  // Match Core: no Follow-ups under a Project, no Marketing under owned.
  const availableTypes = availableCalendarTypes(newsletterEnabled, {
    projectId: lockedProjectId ?? state.projectId,
    scope: state.scope === "owned" ? "owned" : "workspace",
  });
  // Absent from the URL, or nothing the workspace offers: every feature. The
  // page asked Core for just these, so they are what `items` holds.
  const shownTypes: readonly CalendarType[] =
    types ?? selectedCalendarTypes(state.types, availableTypes);
  // Social posts and nothing else: Social plans a feed a month at a time, so
  // this opens on the month, on a phone too, where the month is a grid of days
  // over the chosen day's posts. Anywhere else the week's runs are planned.
  const socialOnly = isSocialOnly(shownTypes);
  // Phones open on the agenda list; a seven-column grid is a desktop default.
  const views: readonly CalendarView[] = socialOnly
    ? SOCIAL_CALENDAR_VIEWS
    : CALENDAR_VIEWS;
  const view =
    state.view && views.includes(state.view)
      ? state.view
      : socialOnly
        ? "month"
        : isMobile
          ? "agenda"
          : "week";
  // The zone's name (summer or standard time) as of the shown period.
  const zoneInstant = calendarZoneInstant({
    ...periodDayKeys(date, view),
    timeZone,
  });
  const selectedProjectId = lockedProjectId ? null : state.projectId;
  const selectedSourceId = selectedProjectId
    ? `project:${selectedProjectId}`
    : null;
  const selectedSchedulableSource = sources.find(
    (source) => source.sourceId === selectedSourceId && source.isSchedulable,
  );
  // `undefined` when no Project is filtered and the user must choose.
  const selectedCreateProjectId =
    lockedProjectId ??
    (selectedSchedulableSource
      ? (getProjectIdFromSource(selectedSchedulableSource) ?? undefined)
      : undefined);
  const canCreate =
    !socialOnly &&
    sources.some(
      (source) =>
        source.isSchedulable &&
        (source.sourceType === "WORKSPACE" ||
          getProjectIdFromSource(source) !== null) &&
        (!lockedProjectId || source.sourceId === `project:${lockedProjectId}`),
    );

  const filtersActive =
    state.scope === "owned" ||
    (!socialOnly &&
      (state.assigneeId !== null ||
        state.assigneeUserId !== null ||
        state.status !== null)) ||
    (socialOnly && (state.postStatus !== null || state.provider !== null));
  useUrlTimezone(state.timezone, timeZone, renderedTimezone, setState);
  useCalendarMobileAgendaDefault(isMobile, socialOnly);

  function isVisible(item: WorkspaceCalendarEntry, anyPostStatus = false) {
    // Only Social posts survive a Social-only Show / embed lock. Grid views
    // drain every page in range before they paint, so filtering here matches
    // what a Social-only Core request would have returned.
    if (socialOnly && item.kind !== "socialPost") return false;
    if (item.kind === "socialPost")
      return (
        (state.showCanceled || item.status !== "CANCELED") &&
        (view !== "agenda" ||
          (["SCHEDULED", "PUBLISHING"].includes(item.status) &&
            getCalendarItemDateKey(item.scheduledAt, timeZone) >=
              Temporal.Now.plainDateISO(timeZone).toString())) &&
        state.assigneeId === null &&
        state.assigneeUserId === null &&
        state.status === null &&
        (anyPostStatus ||
          state.postStatus === null ||
          item.status === state.postStatus) &&
        (state.provider === null || item.provider === state.provider) &&
        (selectedSourceId === null || item.sourceId === selectedSourceId)
      );
    const fromToday =
      getCalendarItemDateKey(item.scheduledAt, timeZone) >=
      Temporal.Now.plainDateISO(timeZone).toString();
    // Task filters name what only a Task has, as they do in Core.
    if (!isTaskEntry(item))
      return (
        (view !== "agenda" || fromToday) &&
        state.assigneeId === null &&
        state.assigneeUserId === null &&
        state.status === null &&
        (selectedSourceId === null || item.sourceId === selectedSourceId)
      );
    return (
      (view !== "agenda" || (item.state === "PLANNED" && fromToday)) &&
      (state.assigneeId === null || item.taskAssigneeId === state.assigneeId) &&
      (state.assigneeUserId === null ||
        item.taskAssigneeUserId === state.assigneeUserId) &&
      (state.status === null || item.taskStatus === state.status) &&
      (selectedSourceId === null || item.sourceId === selectedSourceId)
    );
  }

  const visibleItems = shownItems
    .filter((item) => isVisible(item))
    .sort(
      (left, right) => left.scheduledAt.getTime() - right.scheduledAt.getTime(),
    );

  // The status pills count the period the header names, under every filter
  // but status itself, so pressing one does not hide the others.
  const inShownPeriod = (item: WorkspaceCalendarEntry) =>
    isInPeriod(getCalendarItemDateKey(item.scheduledAt, timeZone), date, view);
  // Later pages may still hold this period, so never call it empty then.
  // Grids drain them on their own; the agenda loads one when asked.
  const morePages = nextCursor !== null && !loadMoreError;
  const periodEmpty =
    view === "agenda"
      ? visibleItems.length === 0
      : !visibleItems.some(inShownPeriod);
  const loadingPeriod =
    periodEmpty && morePages && (view !== "agenda" || isLoadingRuns);
  const statusCounts = new Map<
    Exclude<SocialPostStatusValue, "DRAFT">,
    number
  >();
  if (socialOnly) {
    for (const item of shownItems) {
      if (
        item.kind === "socialPost" &&
        isSocialPostStatus(item.status) &&
        inShownPeriod(item) &&
        isVisible(item, true)
      ) {
        statusCounts.set(item.status, (statusCounts.get(item.status) ?? 0) + 1);
      }
    }
  }

  function getNavigatedDate(direction: -1 | 1): Date {
    return view === "week"
      ? addDays(date, direction * 7)
      : addMonths(date, direction);
  }

  const canNavigateForward =
    latestCalendarDate === null ||
    startOfMonth(getNavigatedDate(1)).getTime() <=
      startOfMonth(latestCalendarDate).getTime();

  function handleNavigate(direction: -1 | 1) {
    if (direction === 1 && !canNavigateForward) {
      return;
    }

    const nextDate = getNavigatedDate(direction);
    void setState({ date: format(nextDate, "yyyy-MM-dd") }, { shallow: false });
  }

  function handleToday() {
    void setState({ date: calendarTodayKey(timeZone) }, { shallow: false });
  }

  function handleViewChange(view: CalendarView) {
    void setState({ view }, { shallow: false });
  }

  function handleTypesChange(next: CalendarType[]) {
    const nextSocialOnly = isSocialOnly(next);
    void setState(
      {
        types: next.length === availableTypes.length ? null : next,
        // A Social post has no assignee or Task status, and Social has no
        // agenda list; leave neither behind to empty the calendar. The post
        // filters mean nothing once Tasks and the rest are back.
        ...(nextSocialOnly
          ? {
              assigneeId: null,
              assigneeUserId: null,
              status: null,
              view: state.view === "agenda" ? null : state.view,
            }
          : socialOnly
            ? { postStatus: null, provider: null }
            : {}),
      },
      { shallow: false },
    );
  }

  function openCreateDialog(localIso: string) {
    handleOpenWithDefaults({
      projectId: selectedCreateProjectId,
      runAt: {
        localIso: schedulableRunAtLocalIso(localIso, timeZone),
        timezone: timeZone,
      },
    });
  }

  function handleDateClick(clickedAt: Date) {
    if (!canCreate) {
      return;
    }
    openCreateDialog(utcToDateTimeLocalInTimezone(clickedAt, timeZone));
  }

  function handleAgendaCreate() {
    openCreateDialog(`${getCalendarDayKey(date)}T12:00`);
  }

  const runHandlers: RunHandlers = {
    onMoveRun: setMovingRun,
    onRestoreRun: (item) => changeShownRun(item, { action: "restore" }),
    onSkipRun: (item) => changeShownRun(item, { action: "skip" }),
    onMoveBotRun: setMovingBotRun,
    onSkipBotRun: (item) => void skipBotRun(item),
    onRestoreBotRun: restoreBotRun,
    onOpen: (path) => {
      // A task opened here offers Back to this view, period and filters.
      if (path.startsWith("/tasks/")) {
        storeTasksReturnPath(path);
      }
      router.push(path);
    },
  };

  async function loadNextPage() {
    if (!nextCursor || !range || isLoadingRuns) {
      return;
    }

    const accessGeneration = calendarAccessGeneration.current;
    setIsLoadingRuns(true);
    setLoadMoreError(false);
    try {
      const query = {
        from: range.from,
        to: range.to,
        types: calendarTypesQuery(shownTypes),
        timeZone,
        agendaOnly: view === "agenda" ? ("true" as const) : undefined,
        cursor: nextCursor,
        limit: view === "agenda" ? 10 : (pagination?.limit ?? 100),
        scope: state.scope,
        assigneeId: state.assigneeId ?? undefined,
        assigneeUserId: state.assigneeUserId ?? undefined,
        status: state.status ?? undefined,
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
      };
      const result = lockedProjectId
        ? await coreClient.getProjectsByIdCalendar(lockedProjectId, query)
        : await coreClient.getWorkspaceCalendar(query);
      if (accessGeneration !== calendarAccessGeneration.current) {
        return;
      }
      setLoadedItems((currentItems) => [
        ...currentItems,
        ...result.data.filter(
          (item) => !currentItems.some(({ id }) => id === item.id),
        ),
      ]);
      setNextCursor(result.meta?.pagination?.nextCursor ?? null);
    } catch {
      if (accessGeneration === calendarAccessGeneration.current) {
        setLoadMoreError(true);
      }
    } finally {
      if (accessGeneration === calendarAccessGeneration.current) {
        setIsLoadingRuns(false);
      }
    }
  }

  function handleCalendarAccessRevoked() {
    calendarAccessGeneration.current += 1;
    setLoadedItems([]);
    setNextCursor(null);
    setLoadMoreError(false);
    setMovingRun(null);
    setMovingBotRun(null);
  }

  function handleCalendarInvalidated() {
    calendarAccessGeneration.current += 1;
  }

  function handleCalendarResync() {
    handleCalendarInvalidated();
    setLoadMoreError(false);
    setMovingRun(null);
    setMovingBotRun(null);
  }

  useWorkspaceCalendarGridPageDrain({
    view,
    items,
    nextCursor,
    loadMoreError,
    loadNextPage,
    requestedPageRef,
  });

  useLoadWhenVisible(agendaBoundaryRef, {
    armed:
      view === "agenda" &&
      nextCursor !== null &&
      !isLoadingRuns &&
      !loadMoreError,
    boundaryKey: `${nextCursor}-${visibleItems.length}`,
    onVisible: () => void loadNextPage(),
  });

  function runFilterSections(): FilterDropdownMenuSection[] {
    return [
      {
        id: "coworker",
        label: tFilters("coworkerLabel"),
        icon: Bot,
        value: state.assigneeId,
        allLabel: tFilters("all"),
        options: coworkers
          .filter((coworker) => coworker.kind !== "user")
          .map((coworker) => ({
            value: coworker.id,
            label: coworker.name,
            avatarLabel: coworker.name,
            image: coworker.image,
          })),
        onChange: (assigneeId: string | null) =>
          void setState(
            { assigneeId, assigneeUserId: null },
            { shallow: false },
          ),
      },
      {
        id: "human",
        label: tFilters("humanLabel"),
        icon: User,
        value: state.assigneeUserId,
        allLabel: tFilters("all"),
        options: coworkers
          .filter((coworker) => coworker.kind === "user")
          .map((coworker) => ({
            value: coworker.id,
            label: coworker.name,
            avatarLabel: coworker.name,
            image: coworker.image,
          })),
        onChange: (assigneeUserId: string | null) =>
          void setState(
            { assigneeUserId, assigneeId: null },
            { shallow: false },
          ),
      },
      {
        id: "status",
        label: tFilters("statusLabel"),
        icon: CircleDashed,
        value: state.status,
        allLabel: tFilters("all"),
        options: CALENDAR_STATUSES.map((status) => ({
          value: status,
          label: tFilters(`statusOptions.${status}`),
        })),
        onChange: (status: string | null) =>
          void setState(
            {
              status: isCalendarStatus(status) ? status : null,
            },
            { shallow: false },
          ),
      },
    ];
  }

  const filterSections: FilterDropdownMenuSection[] = [
    ...(activeOrganizationId
      ? [
          {
            id: "scope",
            label: tFilters("scopeLabel"),
            icon: Building2,
            value: state.scope,
            options: [
              { value: "workspace", label: tFilters("scopeWorkspace") },
              { value: "owned", label: tFilters("scopeOwned") },
            ],
            onChange: (scope: string | null) =>
              void setState(
                { scope: scope === "owned" ? "owned" : "workspace" },
                { shallow: false },
              ),
          },
        ]
      : []),
    // A coworker, human or task status chosen while Social is the only
    // feature would empty the calendar: a Social post has none of the three.
    // Posts have their own status and platform filters instead.
    ...(socialOnly ? [] : runFilterSections()),
    ...(socialOnly
      ? [
          {
            id: "postStatus",
            label: tFilters("statusLabel"),
            icon: CircleDashed,
            value: state.postStatus,
            allLabel: tFilters("all"),
            options: SOCIAL_POST_STATUSES.map((status) => ({
              value: status,
              label: tPostStatus(status),
            })),
            onChange: (postStatus: string | null) =>
              void setState(
                {
                  postStatus: isSocialPostStatus(postStatus)
                    ? postStatus
                    : null,
                },
                { shallow: false },
              ),
          },
          socialPlatformFilterSection({
            label: t("socialPost.platform"),
            allLabel: tFilters("all"),
            value: state.provider,
            onChange: (provider) =>
              void setState({ provider }, { shallow: false }),
          }),
        ]
      : []),
    {
      id: "timezone",
      label: t("timezone.label"),
      icon: Clock3,
      value: timeZone,
      options: getTimezoneOptions(timeZone).map((timezone) => ({
        value: timezone,
        label: formatTimezoneLabel(timezone, locale, zoneInstant),
        shortLabel: formatTimezoneLabel(timezone, locale, zoneInstant, "short"),
        searchKeywords: [timezone],
      })),
      onChange: (timezone: string | null) =>
        void setState(
          { timezone: isValidTimezone(timezone) ? timezone : null },
          { shallow: false },
        ),
    },
  ];

  // What hides the period, named so one press can bring it back. The week,
  // view and time zone stay: they say where to look, not what to hide.
  const filterChips = filterSections.flatMap((section) =>
    section.id === "timezone" ||
    section.value === null ||
    (section.id === "scope" && section.value !== "owned")
      ? []
      : [
          {
            id: section.id,
            label: section.label,
            value:
              section.options.find((option) => option.value === section.value)
                ?.label ?? section.value,
          },
        ],
  );
  if (!types && shownTypes.length < availableTypes.length) {
    filterChips.push({
      id: "types",
      label: t("show.label"),
      value: shownTypes.map((type) => t(`show.${type}`)).join(", "),
    });
  }
  function clearFilters() {
    void setState(
      {
        scope: null,
        assigneeId: null,
        assigneeUserId: null,
        status: null,
        ...(types ? {} : { types: null }),
      },
      { shallow: false },
    );
  }

  // A filter, or a feature hidden under Show, can empty a busy period; an
  // empty one otherwise is a new workspace, so say what lands here and how.
  const emptyState = socialOnly ? (
    t("empty.socialOnly")
  ) : filtersActive || shownTypes.length < availableTypes.length ? (
    <>
      <span className="block">{t("empty.filtered")}</span>
      {filterChips.length > 0 ? (
        <>
          <ul
            aria-label={tFilters("activeFilters")}
            className="mt-3 flex flex-wrap justify-center gap-2"
          >
            {filterChips.map((chip) => (
              <li
                key={chip.id}
                className="text-foreground inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3"
              >
                <span className="text-muted-foreground">{chip.label}</span>
                {chip.value}
              </li>
            ))}
          </ul>
          <Button className="mt-4" variant="outline" onClick={clearFilters}>
            {tFilters("clear")}
          </Button>
        </>
      ) : null}
    </>
  ) : (
    <>
      <span className="text-foreground block font-medium">
        {t("empty.title", { view })}
      </span>
      <span className="mt-1 block">{t("empty.hint")}</span>
      {canCreate ? (
        <span className="block">
          {isMobile
            ? // Phones have only the + button; name it as drawn.
              t.rich("empty.createHintMobile", {
                plus: (chunks) => (
                  <span className="bg-primary text-primary-foreground mx-0.5 inline-flex size-5 items-center justify-center rounded-full align-middle font-medium">
                    {chunks}
                  </span>
                ),
              })
            : t("empty.createHint", { view })}
        </span>
      ) : null}
    </>
  );
  const emptyOrLoading = loadingPeriod
    ? t("agenda.loading")
    : morePages
      ? null
      : emptyState;

  return (
    <div className="flex w-full flex-col gap-5 pb-6">
      {currentUserId && workspaceId ? (
        <CalendarRealtimeBridge
          currentUserId={currentUserId}
          workspaceId={workspaceId}
          onAccessRevoked={handleCalendarAccessRevoked}
          onResync={handleCalendarResync}
          onInvalidated={handleCalendarInvalidated}
        />
      ) : null}
      <div className="@container/page-toolbar flex flex-wrap items-center gap-x-4 gap-y-3">
        {view === "month" || view === "week" ? (
          <div
            className={cn(
              "flex items-center gap-1 max-sm:w-full",
              socialOnly && "max-md:order-2 max-md:w-full",
            )}
          >
            <Button
              aria-label={t("previous")}
              size="icon"
              variant="outline"
              onClick={() => handleNavigate(-1)}
            >
              <ChevronLeft aria-hidden />
            </Button>
            {/* On a phone the period leads, left-aligned, with both arrows
                together at the end of the row. */}
            <span
              className={cn(
                "min-w-40 flex-1 text-center text-sm font-medium max-sm:order-first max-sm:min-w-0 max-sm:text-start md:flex-none",
                socialOnly &&
                  "max-md:order-first max-md:min-w-0 max-md:text-start",
              )}
            >
              {getRangeLabel(formatDate, date, view)}
            </span>
            <Button
              aria-label={t("next")}
              disabled={!canNavigateForward}
              size="icon"
              variant="outline"
              onClick={() => handleNavigate(1)}
            >
              <ChevronRight aria-hidden />
            </Button>
            <Button
              disabled={isShowingToday(date, view, timeZone)}
              type="button"
              variant="outline"
              onClick={handleToday}
            >
              {t("today")}
            </Button>
          </div>
        ) : null}
        {socialOnly ? (
          // A post goes out at one instant; say which zone the grid reads it
          // in, since the zone picker sits behind the filters. On a phone it
          // goes under the controls rather than between their two rows.
          <span
            className="text-muted-foreground inline-flex min-w-0 items-center gap-1 text-xs max-md:order-last max-md:w-full"
            data-testid="calendar-timezone"
          >
            <Clock3 className="size-3.5 shrink-0" aria-hidden />
            <span>
              {t("timezone.showing", {
                zone: formatTimezoneLabel(timeZone, locale, zoneInstant),
              })}
            </span>
          </span>
        ) : null}

        <div
          className={cn(
            "ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 max-sm:w-full max-sm:justify-between",
            socialOnly && "max-md:order-1 max-md:w-full max-md:justify-between",
            searchField && "max-sm:justify-end",
          )}
        >
          <div
            className={
              searchField
                ? "flex w-full min-w-0 max-w-full flex-wrap items-center justify-end gap-2 @2xl/page-toolbar:w-auto"
                : "contents"
            }
          >
            {searchField}
            <ToggleGroup
              type="single"
              aria-label={t("view.label")}
              value={view}
              onValueChange={(value) => {
                const nextView = views.find((candidate) => candidate === value);
                if (nextView) {
                  handleViewChange(nextView);
                }
              }}
              className={cn(
                "app-scrollbar h-auto min-w-0 flex-wrap max-sm:flex-nowrap max-sm:justify-start max-sm:gap-0 max-sm:overflow-x-auto",
                socialOnly && "min-h-11 md:min-h-8",
              )}
              data-testid="calendar-views"
            >
              {views.map((calendarView) => (
                <ToggleGroupItem
                  className={cn(
                    "max-sm:px-1.5 max-sm:text-xs",
                    socialOnly && "min-h-11 shrink-0 md:min-h-8",
                  )}
                  key={calendarView}
                  value={calendarView}
                >
                  {t(`view.${calendarView}`)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          {lockedProjectId && !socialOnly ? (
            <Button asChild size="sm" variant="outline">
              <Link
                href={`${TASK_SCHEDULES_PATH}?projectId=${encodeURIComponent(lockedProjectId)}`}
              >
                <Repeat aria-hidden className="size-4" />
                {t("schedules.link")}
              </Link>
            </Button>
          ) : null}
          <div>
            <CalendarFilters
              available={availableTypes}
              selected={shownTypes}
              onChange={types ? undefined : handleTypesChange}
              showCanceled={state.showCanceled}
              onShowCanceledChange={(showCanceled) =>
                void setState(
                  { showCanceled: showCanceled || null },
                  { shallow: false },
                )
              }
              sections={filterSections}
              filtersActive={filtersActive}
              socialOnly={socialOnly}
              surface={surface}
              setSurface={setSurface}
            />
          </div>
          {canCreate ? (
            // Phones have the + button; a day click is pointer-only.
            <Button
              className="max-md:hidden"
              type="button"
              onClick={handleAgendaCreate}
            >
              <Plus aria-hidden />
              {t("create.fab")}
            </Button>
          ) : null}
        </div>
      </div>
      {canCreate ? (
        <ListMobileCreateFab
          ariaLabel={t("create.fab")}
          onOpen={handleAgendaCreate}
        />
      ) : null}

      <div className="flex min-w-0 flex-col gap-4">
        {socialOnly ? (
          <SocialStatusSummary
            counts={statusCounts}
            onPostStatusChange={(postStatus) =>
              void setState({ postStatus }, { shallow: false })
            }
            postCount={visibleItems.filter(inShownPeriod).length}
            postStatus={state.postStatus}
            statuses={SOCIAL_POST_STATUSES}
          />
        ) : null}
        {/* Mounted before loading starts, so its first message is read. */}
        <p className="sr-only" data-testid="calendar-load-status" role="status">
          {loadingPeriod ? t("agenda.loading") : null}
        </p>
        {/* The grid's period, not the whole loaded range: an empty week next
            to a busy one still says so. */}
        {view !== "agenda" && periodEmpty && emptyOrLoading ? (
          <div className="bg-card-background text-muted-foreground rounded-xl p-8 text-center text-sm">
            {emptyOrLoading}
          </div>
        ) : null}
        <CalendarView
          key={calendarRenderEpoch}
          canCreate={canCreate}
          coworkers={coworkers}
          date={date}
          emptyState={emptyOrLoading}
          items={visibleItems}
          onDateClick={handleDateClick}
          runHandlers={runHandlers}
          showProject={!lockedProjectId}
          socialOnly={socialOnly}
          socialPostVariant={
            socialOnly ? (view === "week" ? "week" : "month") : "compact"
          }
          sources={sources}
          timeZone={timeZone}
          view={view}
        />
      </div>
      {view === "agenda" && nextCursor ? (
        <div className="flex justify-center" ref={agendaBoundaryRef}>
          <Button
            variant="outline"
            size="sm"
            disabled={isLoadingRuns}
            onClick={() => void loadNextPage()}
          >
            {t(isLoadingRuns ? "agenda.loading" : "agenda.loadMore")}
          </Button>
        </div>
      ) : null}
      {loadMoreError ? (
        <p className="text-destructive text-sm" role="alert">
          {t("pagination.error")}
        </p>
      ) : null}
      {movingRun ? (
        <RunMoveDialog
          key={movingRun.id}
          name={movingRun.taskName}
          scheduledAt={movingRun.scheduledAt}
          timeZone={timeZone}
          onClose={() => setMovingRun(null)}
          onMove={(scheduledAt) =>
            changeShownRun(movingRun, { action: "move", scheduledAt })
          }
        />
      ) : null}
      {movingBotRun ? (
        <RunMoveDialog
          key={movingBotRun.id}
          name={movingBotRun.name}
          scheduledAt={movingBotRun.scheduledAt}
          timeZone={timeZone}
          onClose={() => setMovingBotRun(null)}
          onMove={(scheduledAt) => moveBotRun(movingBotRun, scheduledAt)}
        />
      ) : null}
    </div>
  );
}
