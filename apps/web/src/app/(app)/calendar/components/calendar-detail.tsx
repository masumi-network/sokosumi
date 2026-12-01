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
  layerStyle,
  runCount,
} from "@/app/calendar/calendar-model";
import { calendarTypeOf } from "@/app/calendar/calendar-types";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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

/** The panel beside the grid: when, status, person, source, and the actions the source allows. */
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
      <dl className="grid grid-cols-[84px_1fr] gap-x-2.5 gap-y-2 px-3.5 py-3 text-xs">
        <Row label={t("detail.when")}>{when}</Row>
        {status && entry.kind !== "meeting" ? (
          <Row label={t("detail.status")}>
            <span className="inline-flex items-center gap-1.5">
              <StatusDot status={status} />
              {status.toLowerCase()}
            </span>
          </Row>
        ) : null}
        {person ? (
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
        {entry.kind === "meeting" && entry.own ? (
          <>
            {entry.guests.length > 0 ? (
              <Row label={t("detail.guests")}>{entry.guests.join(", ")}</Row>
            ) : null}
            {entry.location ? (
              <Row label={t("detail.location")}>{entry.location}</Row>
            ) : null}
            {entry.description ? (
              <Row label={t("detail.notes")}>{entry.description}</Row>
            ) : null}
          </>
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

      {entry.kind === "meeting" && entry.own && entry.visibility ? (
        <div className="px-3.5 pb-3">
          <p className="text-muted-foreground mb-1.5 text-2xs font-medium tracking-wide uppercase">
            {t("visibility.title")}
          </p>
          <RadioGroup
            className="gap-1"
            onValueChange={(value) =>
              actions.onConnectionVisibility(
                entry.connectionId,
                value as CalendarConnection["calendarVisibility"],
              )
            }
            value={entry.visibility}
          >
            {(["PRIVATE", "BUSY", "SHARED"] as const).map((value) => (
              <label
                className={cn(
                  "border-border grid cursor-pointer grid-cols-[16px_1fr] gap-2 rounded-lg border px-2.5 py-2 text-xs",
                  entry.visibility === value && "border-foreground",
                )}
                key={value}
              >
                <RadioGroupItem className="mt-0.5" value={value} />
                <span>
                  <b className="block font-medium">
                    {t(`visibility.${value}`)}
                  </b>
                  <span className="text-muted-foreground">
                    {t(`visibility.${value}_hint`)}
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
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
              variant="default"
            >
              {t("event.skipRun")}
            </Button>
            {isMovedRun(entry) ? (
              <Button
                onClick={() => actions.onRestoreRun(entry)}
                size="sm"
                variant="default"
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
              variant="default"
            >
              {t("event.skipRun")}
            </Button>
            {entry.originalAt.getTime() !== entry.scheduledAt.getTime() ? (
              <Button
                onClick={() => actions.onRestoreBotRun(entry)}
                size="sm"
                variant="default"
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
        {entry.kind === "meeting" && entry.own ? (
          <Button
            onClick={() => actions.onHideMeeting(entry)}
            size="sm"
            variant="default"
          >
            {t("detail.hideOne")}
          </Button>
        ) : null}
        {href ? (
          <Button asChild size="sm" variant="default">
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
            ? t("detail.ownMeetingNote")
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
