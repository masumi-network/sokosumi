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
  firstName,
  isBusy,
  isLoop,
  isOthers,
  isRun,
  personOf,
  runCount,
} from "@/app/calendar/calendar-model";
import { socialPostStatusTone } from "@/app/projects/components/social-posts/social-post-status-badge";
import { SocialPostProviderIcon } from "@/components/social-post-provider-icon";
import { getToneStyle } from "@/components/ui/status-marker";
import { cn } from "@/lib/utils";

/** A block under this height says everything on one line. */
export const SHORT_BLOCK_PX = 34;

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
  if (entry.kind === "meeting") {
    if (entry.busy) return null;
    return (
      <span
        aria-hidden
        className="rounded-sm border border-current px-0.5 text-2xs leading-3 font-semibold opacity-80"
      >
        {entry.provider === "googlecalendar" ? "G" : "O"}
      </span>
    );
  }
  return <StatusDot status={entryStatus(entry)} />;
}

export function useEntryTime(timeZone: string) {
  const format = useFormatter();
  return (date: Date) => format.dateTime(date, "time", { timeZone });
}

interface EntryBlockProps {
  entry: WorkspaceCalendarEntry;
  /** `timed` sits on the hour grid, `strip` in the all-day lane, `chip` in a Month or Team cell. */
  variant: "timed" | "strip" | "chip";
  selected: boolean;
  onSelect: (entry: WorkspaceCalendarEntry) => void;
  timeZone: string;
  viewerId: string | null;
  style?: CSSProperties;
  className?: string;
  /** Hides the title and keeps a 5px bar: the phone's Month and Team. */
  compact?: boolean;
  /** The block's height on the grid, to go single-line when short. */
  height?: number;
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
}: EntryBlockProps) {
  const t = useTranslations("App.Calendar");
  const time = useEntryTime(timeZone);
  const title = isBusy(entry) ? t("meeting.busy") : entryTitle(entry);
  const person = personOf(entry);
  const own = !person || person.id === viewerId;
  const status = entryStatus(entry);
  const done =
    status === "done" ||
    status === "COMPLETED" ||
    status === "PUBLISHED" ||
    status === "SENT";
  const loop = isLoop(entry);
  const label = [
    title,
    person ? firstName(person.name) : null,
    loop ? t("entry.runs", { count: runCount(entry) }) : null,
  ]
    .filter(Boolean)
    .join(", ");

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(entry);
    }
  }

  const base = cn(
    "calendar-block cursor-pointer overflow-hidden rounded text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
    isOthers(entry, viewerId) && !isBusy(entry) && "calendar-block-other",
    isBusy(entry) && "calendar-block-busy",
    entry.kind === "companyLeave" && "calendar-block-busy",
    done && "opacity-60",
    selected && "ring-2 ring-foreground ring-offset-1 ring-offset-background",
    className,
  );
  const common = {
    role: "button" as const,
    tabIndex: 0,
    "aria-label": label,
    "aria-pressed": selected,
    "data-testid": "calendar-entry",
    "data-kind": entry.kind,
    onClick: (event: React.MouseEvent) => {
      event.stopPropagation();
      onSelect(entry);
    },
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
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

  if (variant === "chip" || variant === "strip") {
    const lead =
      variant === "chip" &&
      !loop &&
      entry.kind !== "contactFollowUp" &&
      entry.kind !== "companyLeave" &&
      !(entry.kind === "meeting" && entry.allDay)
        ? time(entry.scheduledAt)
        : loop
          ? `×${runCount(entry)}`
          : null;
    return (
      <div
        {...common}
        className={cn(
          base,
          "flex h-5 min-w-0 items-center gap-1 ps-2 pe-1 text-2xs leading-none font-medium whitespace-nowrap",
        )}
      >
        <EntryMark entry={entry} />
        {lead ? (
          <span className="shrink-0 tabular-nums opacity-70">{lead}</span>
        ) : null}
        <span className="min-w-0 truncate">{title}</span>
        {!own && person ? (
          <span className="min-w-0 truncate opacity-70">
            · {firstName(person.name)}
          </span>
        ) : null}
        {variant === "strip" && entry.kind === "companyLeave" ? (
          <span className="min-w-0 truncate opacity-70">
            · {t(`leaveKind.${entry.leaveKind}`)}
          </span>
        ) : null}
      </div>
    );
  }

  const span =
    entry.kind === "meeting" && entry.endsAt
      ? `${time(entry.scheduledAt)}–${time(entryEnd(entry))}`
      : time(entry.scheduledAt);
  const meta = [span, !own && person ? firstName(person.name) : null]
    .filter(Boolean)
    .join(" · ");
  const short = (height ?? Number.POSITIVE_INFINITY) < SHORT_BLOCK_PX;
  const detail = !isBusy(entry) && !isRun(entry) ? entryDetail(entry) : null;

  if (short) {
    return (
      <div
        {...common}
        className={cn(
          base,
          "absolute flex items-center gap-1 px-1.5 ps-2 text-2xs leading-4 whitespace-nowrap",
        )}
      >
        <EntryMark entry={entry} />
        <span className="min-w-0 truncate">
          <span className="font-medium">{title}</span>
          <span className="opacity-75"> · {meta}</span>
        </span>
      </div>
    );
  }
  return (
    <div
      {...common}
      className={cn(
        base,
        "absolute flex flex-col px-1.5 ps-2 py-0.5 text-2xs leading-4",
      )}
    >
      <span className="truncate font-medium">{title}</span>
      <span className="flex min-w-0 items-center gap-1 truncate opacity-75">
        <EntryMark entry={entry} />
        <span className="truncate">
          {meta}
          {detail ? ` · ${detail}` : ""}
        </span>
      </span>
    </div>
  );
}
