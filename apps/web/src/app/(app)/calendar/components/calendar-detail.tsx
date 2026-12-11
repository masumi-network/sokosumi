"use client";

import type {
  CalendarConnection,
  MeetingCalendarItem,
  SocialPostCalendarItem,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import { Ellipsis } from "lucide-react";
import Link from "next/link";
import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import {
  entryDetail,
  entryEnd,
  entryHref,
  entryStatus,
  entryTitle,
  isAllDay,
  isBusy,
  isLoop,
  joinLink,
  layerStyle,
  runCount,
} from "@/app/calendar/calendar-model";
import { calendarTypeOf } from "@/app/calendar/calendar-types";
import { storeTasksReturnPath } from "@/app/tasks/components/task-navigation";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";
import { StatusDot } from "./calendar-entry-block";
import {
  type ChangeableBotRun,
  isChangeableBotRun,
} from "./changeable-bot-run";
import { type ChangeableRun, isChangeableRun, isMovedRun } from "./run-change";
import { isChangeableSocialPost } from "./social-post-change";

export interface DetailActions {
  onMoveRun: (item: ChangeableRun) => void;
  onSkipRun: (item: ChangeableRun) => void;
  onRestoreRun: (item: ChangeableRun) => void;
  onMoveBotRun: (item: ChangeableBotRun) => void;
  onSkipBotRun: (item: ChangeableBotRun) => void;
  onRestoreBotRun: (item: ChangeableBotRun) => void;
  onReschedulePost: (item: SocialPostCalendarItem) => void;
  onConnectionVisibility: (
    connectionId: string,
    visibility: CalendarConnection["calendarVisibility"],
  ) => void;
  onHideMeeting: (item: MeetingCalendarItem) => void;
  onEditMeeting: (item: MeetingCalendarItem) => void;
  onDuplicateMeeting: (item: MeetingCalendarItem) => void;
  /** Opens New task prefilled from a meeting that has started. */
  onFollowUpMeeting: (item: MeetingCalendarItem, when: string) => void;
  onDeleteMeeting: (item: MeetingCalendarItem) => void;
}

const PROVIDER_NAME = {
  googlecalendar: "Google Calendar",
  outlook: "Outlook",
  sokosumi: "Sokosumi calendar",
} as const;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

/** A guest as a chip: the first letter and the name or address. */
function GuestChip({ guest: raw }: { guest: string }) {
  // "Name <a@b.c>": the name when there is one, else the address.
  const guest = raw.replace(/\s*<[^>]+>\s*$/, "") || raw;
  return (
    <span className="bg-muted inline-flex h-6 max-w-full items-center gap-1 rounded-full ps-0.5 pe-2 text-xs">
      <UserProfileAvatar className="size-4" name={guest} />
      <span className="truncate">{guest}</span>
    </span>
  );
}

/** The panel beside the grid: when, where, who, and the actions the source allows. */
export function CalendarDetail({
  entry,
  timeZone,
  onClose,
  actions,
  className,
}: {
  entry: WorkspaceCalendarEntry;
  timeZone: string;
  onClose: () => void;
  actions: DetailActions;
  className?: string;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const type = calendarTypeOf(entry);
  const href = entryHref(entry);
  const person = entry.person;
  const status = entryStatus(entry);
  const day = format.dateTime(entry.scheduledAt, {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone,
  });
  const when = isAllDay(entry)
    ? day
    : `${day} · ${format.dateTime(entry.scheduledAt, "time", { timeZone })}${
        entry.kind === "meeting" && entry.endsAt
          ? ` – ${format.dateTime(entryEnd(entry), "time", { timeZone })}`
          : ""
      }`;
  const openLabel = {
    RUN:
      entry.kind === "RUN" && entry.taskId
        ? t("detail.openTask")
        : t("detail.openSchedule"),
    RUN_AT: t("detail.openTask"),
    socialPost: t("detail.openPost"),
    newsletterIssue: t("detail.openIssue"),
    contactFollowUp: t("detail.openContact"),
    marketingPiece: t("detail.openPiece"),
    sokoBotRun: t("detail.openBot"),
    companyLeave: t("detail.openHolidays"),
    meeting:
      entry.kind === "meeting"
        ? t("detail.openIn", { provider: PROVIDER_NAME[entry.provider] })
        : "",
  }[entry.kind];
  const ownMeeting = entry.kind === "meeting" && entry.own ? entry : null;
  // A started meeting can be followed up; the clock ticks while details stay open.
  const now = useNow({ updateInterval: 30_000 });
  const started = entry.scheduledAt.getTime() <= now.getTime();
  const link = joinLink(entry);

  return (
    <aside
      aria-label={t("detail.label")}
      className={cn("bg-background flex flex-col overflow-y-auto", className)}
      data-testid="calendar-detail"
      style={layerStyle(type)}
    >
      <div className="flex items-start gap-2 px-4 pt-4 pb-1">
        <div className="min-w-0 flex-1">
          <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <i
              aria-hidden
              className="calendar-swatch inline-block size-2 rounded-xs"
            />
            {entry.kind === "meeting"
              ? `${PROVIDER_NAME[entry.provider]}${entry.busy ? ` · ${t("meeting.busy").toLowerCase()}` : ""}`
              : t(`layer.${type}`)}
            {isLoop(entry)
              ? ` · ${t("entry.runs", { count: runCount(entry) })}`
              : ""}
          </div>
          <h2 className="mt-1 text-base leading-6 font-semibold">
            {isBusy(entry) ? t("meeting.busy") : entryTitle(entry)}
          </h2>
        </div>
      </div>
      <dl className="grid grid-cols-[72px_1fr] gap-x-2.5 gap-y-2 px-4 py-3 text-sm">
        <Row label={t("detail.when")}>{when}</Row>
        {status && entry.kind !== "meeting" ? (
          <Row label={t("detail.status")}>
            <span className="inline-flex items-center gap-1.5">
              <StatusDot status={status} />
              {status.toLowerCase()}
            </span>
          </Row>
        ) : null}
        {ownMeeting ? (
          <>
            {ownMeeting.location ? (
              <Row label={t("detail.where")}>{ownMeeting.location}</Row>
            ) : null}
            {ownMeeting.guests.length > 0 ? (
              <Row label={t("detail.guests")}>
                <span className="flex flex-wrap gap-1">
                  {ownMeeting.guests.map((guest) => (
                    <GuestChip guest={guest} key={guest} />
                  ))}
                </span>
              </Row>
            ) : null}
            {ownMeeting.description ? (
              <Row label={t("detail.notes")}>
                <span className="line-clamp-6 whitespace-pre-line">
                  {ownMeeting.description}
                </span>
              </Row>
            ) : null}
            <Row label={t("detail.calendar")}>
              {PROVIDER_NAME[ownMeeting.provider]}
            </Row>
            {ownMeeting.provider === "sokosumi" && ownMeeting.visibility ? (
              <Row label={t("detail.visibleTo")}>
                {t(`visibility.${ownMeeting.visibility}_hint`)}
              </Row>
            ) : null}
          </>
        ) : person ? (
          <Row label={t("detail.person")}>
            <span className="inline-flex items-center gap-1.5">
              <UserProfileAvatar
                image={person.image ?? undefined}
                name={person.name}
              />
              {person.name}
            </span>
          </Row>
        ) : null}
        {entry.kind === "meeting" && !entry.own && person ? (
          <Row label={t("detail.visibleAs")}>
            {t("detail.setBy", {
              visibility: t(
                `visibility.${entry.busy ? "BUSY" : "SHARED"}`,
              ).toLowerCase(),
              name: person.name,
            })}
          </Row>
        ) : null}
        {entry.kind === "sokoBotRun" && entry.shared ? (
          <Row label={t("detail.visibleTo")}>{t("detail.everyone")}</Row>
        ) : null}
        {entry.kind === "companyLeave" ? (
          <Row label={t("detail.dates")}>
            {entry.from === entry.to
              ? entry.from
              : `${entry.from} – ${entry.to}`}
          </Row>
        ) : null}
        {entryDetail(entry) && entry.kind !== "meeting" ? (
          <Row label={t("detail.source")}>{entryDetail(entry)}</Row>
        ) : null}
      </dl>

      {ownMeeting ? (
        <div className="flex flex-wrap gap-1.5 px-4 pb-3">
          {link ? (
            <Button asChild size="sm" variant="default">
              <a href={link} rel="noreferrer" target="_blank">
                {t("detail.join")}
              </a>
            </Button>
          ) : null}
          <Button
            onClick={() => actions.onEditMeeting(ownMeeting)}
            size="sm"
            variant={link || started ? "secondary" : "default"}
          >
            {t("detail.edit")}
          </Button>
          {started ? (
            <Button
              onClick={() => actions.onFollowUpMeeting(ownMeeting, when)}
              size="sm"
              variant={link ? "secondary" : "default"}
            >
              {t("detail.followUp")}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button aria-label={t("detail.more")} size="icon" variant="ghost">
                <Ellipsis aria-hidden className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {href?.startsWith("http") ? (
                <DropdownMenuItem asChild>
                  <a href={href} rel="noreferrer" target="_blank">
                    {openLabel}
                  </a>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onSelect={() => actions.onDuplicateMeeting(ownMeeting)}
              >
                {t("detail.duplicate")}
              </DropdownMenuItem>
              {ownMeeting.provider === "sokosumi" ? null : (
                <DropdownMenuItem
                  onSelect={() => actions.onHideMeeting(ownMeeting)}
                >
                  {t("detail.hideOne")}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => actions.onDeleteMeeting(ownMeeting)}
                variant="destructive"
              >
                {t("detail.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5 px-4 pb-4">
        {isChangeableRun(entry) ? (
          <>
            <Button
              onClick={() => actions.onMoveRun(entry)}
              size="sm"
              variant="default"
            >
              {t("event.moveRun")}
            </Button>
            <Button
              onClick={() => actions.onSkipRun(entry)}
              size="sm"
              variant="secondary"
            >
              {t("event.skipRun")}
            </Button>
            {isMovedRun(entry) ? (
              <Button
                onClick={() => actions.onRestoreRun(entry)}
                size="sm"
                variant="secondary"
              >
                {t("event.restoreRun")}
              </Button>
            ) : null}
          </>
        ) : null}
        {isChangeableBotRun(entry) ? (
          <>
            <Button
              onClick={() => actions.onMoveBotRun(entry)}
              size="sm"
              variant="default"
            >
              {t("event.moveRun")}
            </Button>
            <Button
              onClick={() => actions.onSkipBotRun(entry)}
              size="sm"
              variant="secondary"
            >
              {t("event.skipRun")}
            </Button>
            {entry.originalAt.getTime() !== entry.scheduledAt.getTime() ? (
              <Button
                onClick={() => actions.onRestoreBotRun(entry)}
                size="sm"
                variant="secondary"
              >
                {t("event.restoreRun")}
              </Button>
            ) : null}
          </>
        ) : null}
        {isChangeableSocialPost(entry) ? (
          <Button
            onClick={() => actions.onReschedulePost(entry)}
            size="sm"
            variant="default"
          >
            {t("detail.reschedule")}
          </Button>
        ) : null}
        {href && !ownMeeting ? (
          <Button asChild size="sm" variant="default">
            {href.startsWith("http") ? (
              <a href={href} rel="noreferrer" target="_blank">
                {openLabel}
              </a>
            ) : (
              <Link
                href={href}
                onNavigate={() => {
                  // A task opened here offers Back to this view, period and
                  // filters; a new-tab click keeps this tab's Back as it was.
                  if (href.startsWith("/tasks/")) storeTasksReturnPath(href);
                }}
              >
                {openLabel}
              </Link>
            )}
          </Button>
        ) : null}
      </div>

      {entry.kind === "meeting" && !entry.own ? (
        <p className="text-muted-foreground px-4 pb-4 text-xs">
          {entry.busy
            ? t("detail.busyNote", { name: person?.name ?? "" })
            : t("detail.sharedNote", { name: person?.name ?? "" })}
        </p>
      ) : null}
    </aside>
  );
}
