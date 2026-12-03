"use client";

import type {
  SocialPostCalendarItem,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import type { CSSProperties, KeyboardEvent } from "react";
import {
  blockStyle,
  entryDetail,
  entryEnd,
  entryStatus,
  entryTitle,
  isAllDay,
  isBusy,
  isLoop,
  isRun,
  personOf,
  runCount,
} from "@/app/calendar/calendar-model";
import { calendarTypeOf } from "@/app/calendar/calendar-types";
import { socialPostStatusTone } from "@/app/projects/components/social-posts/social-post-status-badge";
import { SocialPostProviderIcon } from "@/components/social-post-provider-icon";
import { getToneStyle } from "@/components/ui/status-marker";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";

/** A block under this height says everything on one line. */
export const SHORT_BLOCK_PX = 40;

/**
 * A post's status as a small mark in its hue. A post that waits on the
 * reader (failed or missed) is a diamond, not only a red dot. Decorative:
 * whatever carries it names the status in words.
 */
export function SocialPostStatusDot({
  status,
  partiallyPublished,
  waitingForQuotedPost,
}: {
  status: SocialPostCalendarItem["status"];
  partiallyPublished?: boolean;
  waitingForQuotedPost?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0",
        status === "FAILED" || status === "MISSED"
          ? "rotate-45 rounded-xs"
          : "rounded-full",
        getToneStyle(
          socialPostStatusTone(status, {
            partiallyPublished,
            waitingForQuotedPost,
          }),
        ).dot,
      )}
      data-testid="calendar-social-post-dot"
    />
  );
}

/** A status as a 5px disc: green done, X-coloured failed, Iris running, else the layer colour. */
export function StatusDot({ status }: { status: string | null }) {
  if (!status) return null;
  const fill =
    status === "done" || status === "COMPLETED" || status === "PUBLISHED"
      ? "bg-status-done"
      : status === "failed" || status === "FAILED" || status === "MISSED"
        ? "bg-status-destructive"
        : status === "running" ||
            status === "RUNNING" ||
            status === "PUBLISHING"
          ? "bg-status-working"
          : "bg-current opacity-70";
  return (
    <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", fill)} />
  );
}

/** The mark before a title: a social post's network, a meeting's provider, else its status. */
function EntryMark({ entry }: { entry: WorkspaceCalendarEntry }) {
  if (entry.kind === "socialPost") {
    return (
      <>
        <SocialPostProviderIcon
          aria-hidden
          className="size-3 shrink-0"
          provider={entry.provider}
        />
        <SocialPostStatusDot
          status={entry.status}
          partiallyPublished={entry.partiallyPublished}
          waitingForQuotedPost={entry.waitingForQuotedPost}
        />
      </>
    );
  }
  if (entry.kind === "meeting") return null;
  return <StatusDot status={entryStatus(entry)} />;
}

export function useEntryTime(timeZone: string) {
  const format = useFormatter();
  return (date: Date) => format.dateTime(date, "time", { timeZone });
}

interface EntryBlockProps {
  entry: WorkspaceCalendarEntry;
  /** `timed` sits on the hour grid, `strip` in the all-day lane, `chip` in a Month or Team cell. */
  variant: "timed" | "strip" | "chip" | "dot";
  selected: boolean;
  onSelect: (entry: WorkspaceCalendarEntry, from?: Element | null) => void;
  timeZone: string;
  viewerId: string | null;
  style?: CSSProperties;
  className?: string;
  /** Hides the title and keeps a 5px bar: the phone's Month and Team. */
  compact?: boolean;
  /** The block's height on the grid, to go single-line when short. */
  height?: number;
  /** Own timed meetings: a press on the body or the bottom edge starts a move or a resize. */
  onDragStart?: (
    event: React.PointerEvent,
    mode: "move" | "resize" | "resize-start",
  ) => void;
  /** Own timed meetings: ⌥ with an arrow moves it by a quarter hour or a day. */
  onNudge?: (days: number, minutes: number) => void;
}

/**
 * One entry as the prototype draws it: the colour as text on a tint of it,
 * a 2px bar on the left, an inset edge. A teammate's block is lighter and
 * in their own hue; a busy block is hatched; a done run is faded; a short
 * block says title and time on one line.
 */
export function EntryBlock({
  entry,
  variant,
  selected,
  onSelect,
  timeZone,
  viewerId,
  style,
  className,
  compact = false,
  height,
  onDragStart,
  onNudge,
}: EntryBlockProps) {
  const format = useFormatter();
  const t = useTranslations("App.Calendar");
  const time = useEntryTime(timeZone);
  const title = isBusy(entry) ? t("meeting.busy") : entryTitle(entry);
  const person = personOf(entry);
  const own = !person || person.id === viewerId;
  // A teammate's block is neutral; their avatar is the only identity.
  const who =
    !own && person ? (
      <UserProfileAvatar
        className="ms-auto size-4 shrink-0"
        image={person.image ?? undefined}
        name={person.name}
      />
    ) : null;
  const status = entryStatus(entry);
  const done =
    status === "done" ||
    status === "COMPLETED" ||
    status === "PUBLISHED" ||
    status === "SENT";
  const loop = isLoop(entry);
  const day = format.dateTime(entry.scheduledAt, {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone,
  });
  const range =
    entry.kind === "meeting" && entry.endsAt
      ? `${time(entry.scheduledAt)} – ${time(entryEnd(entry))}`
      : time(entry.scheduledAt);
  const type = calendarTypeOf(entry);
  const source =
    entry.kind === "meeting"
      ? entry.provider === "outlook"
        ? "Outlook"
        : entry.provider === "sokosumi"
          ? "Sokosumi calendar"
          : "Google Calendar"
      : t(`layer.${type}`);
  const label = [
    title,
    isAllDay(entry) ? day : `${day} ${range}`,
    source,
    !own && person ? person.name : null,
    loop ? t("entry.runs", { count: runCount(entry) }) : null,
  ]
    .filter(Boolean)
    .join(", ");

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (onNudge && event.altKey) {
      const step = {
        ArrowUp: [0, -15],
        ArrowDown: [0, 15],
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
      }[event.key];
      if (step) {
        event.preventDefault();
        onNudge(step[0]!, step[1]!);
        return;
      }
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(entry, event.currentTarget);
    }
  }

  const base = cn(
    "calendar-block cursor-pointer overflow-hidden rounded-lg text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
    isBusy(entry) && "calendar-block-busy",
    isAllDay(entry) && entry.kind !== "companyLeave" && "calendar-block-light",
    entry.kind === "companyLeave" && "calendar-block-busy",
    done && "opacity-60",
    selected && "calendar-block-selected",
    className,
  );
  const common = {
    role: "button" as const,
    tabIndex: 0,
    "aria-label": label,
    "aria-pressed": selected,
    "data-testid": "calendar-entry",
    "data-kind": entry.kind,
    "data-entry-id": entry.id,
    onClick: (event: React.MouseEvent) => {
      event.stopPropagation();
      onSelect(entry, event.currentTarget);
    },
    onPointerDown: (event: React.PointerEvent) => {
      event.stopPropagation();
      if (event.button === 0) onDragStart?.(event, "move");
    },
    onKeyDown,
    style: { ...blockStyle(entry, viewerId), ...style },
  };

  if (compact) {
    return (
      <div
        {...common}
        className={cn(base, "h-1.5 rounded-sm before:hidden calendar-swatch")}
      />
    );
  }

  if (variant === "dot") {
    return (
      <div
        {...common}
        className={cn(
          "calendar-block-plain flex h-5 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 text-xs leading-none outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
          done && "opacity-60",
        )}
        title={`${time(entry.scheduledAt)} ${title}`}
      >
        <i
          aria-hidden
          className="calendar-swatch size-1.5 shrink-0 rounded-full"
        />
        <span className="min-w-0 truncate">{title}</span>
        {who}
      </div>
    );
  }

  if (variant === "chip" || variant === "strip") {
    const lead = loop ? `×${runCount(entry)}` : null;
    return (
      <div
        {...common}
        className={cn(
          base,
          "flex h-5 min-w-0 items-center gap-1 ps-2 pe-1 text-xs leading-none font-medium whitespace-nowrap",
        )}
        title={`${time(entry.scheduledAt)} ${title}`}
      >
        <EntryMark entry={entry} />
        {lead ? (
          <span className="shrink-0 tabular-nums opacity-70">{lead}</span>
        ) : null}
        <span className="min-w-0 truncate">{title}</span>
        {variant === "strip" && entry.kind === "companyLeave" ? (
          <span className="min-w-0 truncate opacity-70">
            · {t(`leaveKind.${entry.leaveKind ?? "AWAY"}`)}
          </span>
        ) : null}
        {who}
      </div>
    );
  }

  const span =
    entry.kind === "meeting" && entry.endsAt
      ? `${time(entry.scheduledAt)}–${time(entryEnd(entry))}`
      : time(entry.scheduledAt);
  const meta = span;
  const short = (height ?? Number.POSITIVE_INFINITY) < SHORT_BLOCK_PX;
  const detail = !isBusy(entry) && !isRun(entry) ? entryDetail(entry) : null;

  const handle = onDragStart ? (
    <>
      <span
        aria-hidden
        className="absolute inset-x-0 top-0 h-1.5 cursor-ns-resize"
        data-resize-start=""
        onPointerDown={(event) => {
          event.stopPropagation();
          if (event.button === 0) onDragStart(event, "resize-start");
        }}
      />
      <span
        aria-hidden
        className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
        data-resize=""
        onPointerDown={(event) => {
          event.stopPropagation();
          if (event.button === 0) onDragStart(event, "resize");
        }}
      />
    </>
  ) : null;

  if (short) {
    return (
      <div
        {...common}
        className={cn(
          base,
          "absolute flex items-center gap-1 px-1.5 text-xs leading-4 whitespace-nowrap",
        )}
      >
        <EntryMark entry={entry} />
        <span className="min-w-0 truncate">
          <span className="font-medium">{title}</span>
          <span className="opacity-75"> · {meta}</span>
        </span>
        {who}
      </div>
    );
  }
  return (
    <div
      {...common}
      className={cn(
        base,
        "absolute flex flex-col px-1.5 py-1 text-xs leading-4",
      )}
    >
      <span className="flex min-w-0 items-center gap-1">
        <span className="truncate font-medium">{title}</span>
        {who}
      </span>
      <span className="flex min-w-0 items-center gap-1 truncate opacity-75">
        <EntryMark entry={entry} />
        <span className="truncate">
          {meta}
          {detail ? ` · ${detail}` : ""}
        </span>
      </span>
      {handle}
    </div>
  );
}
