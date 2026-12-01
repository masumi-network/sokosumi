"use client";

import type {
  CalendarConnection,
  MeetingCalendarItem,
  SocialPostCalendarItem,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import { X } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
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
  isRun,
  joinLink,
  layerStyle,
  runCount,
} from "@/app/calendar/calendar-model";
import { calendarTypeOf } from "@/app/calendar/calendar-types";
import { Button } from "@/components/ui/button";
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
  onDeleteMeeting: (item: MeetingCalendarItem) => void;
}

const PROVIDER_NAME = {
  googlecalendar: "Google Calendar",
  outlook: "Outlook",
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
function GuestChip({ guest }: { guest: string }) {
  return (
    <span className="bg-muted inline-flex h-6 max-w-full items-center gap-1 rounded-full ps-0.5 pe-2 text-2xs">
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
  const link = joinLink(entry);

  return (
    <aside
      aria-label={t("detail.label")}
      className={cn("bg-background flex flex-col overflow-y-auto", className)}
      data-testid="calendar-detail"
      style={layerStyle(type)}
    >
      <div className="border-border flex items-start gap-2 border-b px-3.5 pt-3.5 pb-3">
        <div className="min-w-0 flex-1">
          <div className="text-muted-foreground flex items-center gap-1.5 text-2xs font-medium tracking-wide uppercase">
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
          <h2 className="mt-1 text-base leading-5 font-semibold">
            {isBusy(entry) ? t("meeting.busy") : entryTitle(entry)}
          </h2>
        </div>
        <Button
          aria-label={t("detail.close")}
          onClick={onClose}
          size="icon"
          variant="ghost"
        >
          <X aria-hidden className="size-4" />
        </Button>
      </div>
      <dl className="grid grid-cols-[72px_1fr] gap-x-2.5 gap-y-2 px-3.5 py-3 text-xs">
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
        <div className="flex flex-wrap gap-1.5 px-3.5 pb-3">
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
            variant={link ? "secondary" : "default"}
          >
            {t("detail.edit")}
          </Button>
          <Button
            onClick={() => actions.onDuplicateMeeting(ownMeeting)}
            size="sm"
            variant="secondary"
          >
            {t("detail.duplicate")}
          </Button>
          <Button
            onClick={() => actions.onDeleteMeeting(ownMeeting)}
            size="sm"
            variant="secondary"
          >
            {t("detail.delete")}
          </Button>
        </div>
      ) : null}

      {ownMeeting?.visibility ? (
        <div className="px-3.5 pb-3">
          <p className="text-muted-foreground mb-1.5 text-2xs font-medium tracking-wide uppercase">
            {t("visibility.title")}
          </p>
          <div
            className="flex gap-1"
            data-testid="calendar-visibility"
            role="radiogroup"
            aria-label={t("visibility.title")}
          >
            {(["PRIVATE", "BUSY", "SHARED"] as const).map((value) => (
              <button
                aria-checked={ownMeeting.visibility === value}
                className={cn(
                  "border-border h-7 flex-1 rounded-md border text-2xs",
                  ownMeeting.visibility === value
                    ? "border-foreground text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                key={value}
                onClick={() =>
                  actions.onConnectionVisibility(ownMeeting.connectionId, value)
                }
                role="radio"
                title={t(`visibility.${value}_hint`)}
                type="button"
              >
                {t(`visibility.${value}`)}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5 px-3.5 pb-3.5">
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
        {ownMeeting ? (
          <Button
            onClick={() => actions.onHideMeeting(ownMeeting)}
            size="sm"
            variant="secondary"
          >
            {t("detail.hideOne")}
          </Button>
        ) : null}
        {href ? (
          <Button
            asChild
            size="sm"
            variant={ownMeeting ? "secondary" : "default"}
          >
            {href.startsWith("http") ? (
              <a href={href} rel="noreferrer" target="_blank">
                {openLabel}
              </a>
            ) : (
              <Link href={href}>{openLabel}</Link>
            )}
          </Button>
        ) : null}
      </div>

      {entry.kind === "meeting" ? (
        <p className="bg-muted text-muted-foreground mx-3.5 mb-3.5 rounded-lg p-2.5 text-2xs leading-4">
          {entry.own
            ? t("detail.ownMeetingNote", {
                provider: entry.provider === "outlook" ? "Outlook" : "Google",
              })
            : entry.busy
              ? t("detail.busyNote", { name: person?.name ?? "" })
              : t("detail.sharedNote", { name: person?.name ?? "" })}
        </p>
      ) : isRun(entry) && isLoop(entry) ? (
        <p className="bg-muted text-muted-foreground mx-3.5 mb-3.5 rounded-lg p-2.5 text-2xs leading-4">
          {t("detail.loopNote")}
        </p>
      ) : null}
    </aside>
  );
}
