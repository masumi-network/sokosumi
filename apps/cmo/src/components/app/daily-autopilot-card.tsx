"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  CalendarClock,
  MessageSquare,
  Newspaper,
  TrendingUp,
} from "lucide-react";
import { formatDay } from "../../lib/calendar";
import {
  nextRollingBatch,
  rollingHorizonDays,
  upcomingEntryIds,
} from "../../lib/parked";
import { strategyApproved } from "../../lib/strategy";
import type { View } from "../../lib/views";
import { viewIntent } from "./view-chunks";

function formatRoutineNext(
  value: Date | string | null,
  timeZone: string | null,
): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: timeZone ?? undefined,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }).format(date);
  }
}

/** Shortens "Every day at 09:00" -> "09:00" and "Mondays at 09:00" -> "Mon 09:00". */
function compactCadence(when: string | undefined, fallback: string): string {
  const raw = when?.trim();
  if (!raw) return fallback;
  const daily = /^every day at (\d{1,2}:\d{2})$/i.exec(raw);
  if (daily?.[1]) return daily[1];
  const weekly =
    /^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\s+at\s+(\d{1,2}:\d{2})$/i.exec(raw);
  if (weekly?.[1] && weekly[2]) {
    const day =
      weekly[1].charAt(0).toUpperCase() + weekly[1].slice(1).toLowerCase();
    return `${day} ${weekly[2]}`;
  }
  return raw;
}

/**
 * Compact 2x2 summary on Today of what Cuso runs automatically every day
 * and every week once the strategy is approved.
 */
export function DailyAutopilotCard({
  overview,
  open,
}: {
  overview: CmoOverview;
  open: (view: View) => void;
}) {
  if (!overview.approvedStrategy && !strategyApproved(overview)) return null;

  const horizonDays = rollingHorizonDays(overview);
  const nextBatch = nextRollingBatch(overview);
  const upcomingCount = upcomingEntryIds(overview).size;

  const dailyRoutine = overview.routines.find(
    (routine) => routine.key === "cmo-daily-run",
  );
  const weeklyRoutine = overview.routines.find(
    (routine) => routine.key === "cmo-weekly-review",
  );
  const dailyNext = formatRoutineNext(
    dailyRoutine?.nextRunAt ?? null,
    dailyRoutine?.timezone ?? overview.timeZone,
  );
  const weeklyNext = formatRoutineNext(
    weeklyRoutine?.nextRunAt ?? null,
    weeklyRoutine?.timezone ?? overview.timeZone,
  );

  const latestDaily = overview.updates.find(
    (update) => update.kind === "daily",
  );
  const repliedComments = overview.comments.filter(
    (comment) => comment.status === "replied",
  ).length;
  const waitingComments = overview.comments.filter(
    (comment) => comment.status !== "replied",
  ).length;

  const rollingStatus = nextBatch
    ? `Next batch generates ${formatDay(nextBatch.generatesOn, {
        weekday: "short",
        day: "numeric",
        month: "short",
      })} (${nextBatch.count} ${nextBatch.count === 1 ? "post" : "posts"} for ${formatDay(
        nextBatch.postDate,
        { day: "numeric", month: "short" },
      )}) · ${upcomingCount} planned`
    : "Keeping your next week ready and scheduled.";

  const dailyReactiveStatus = latestDaily
    ? latestDaily.headline
    : dailyNext
      ? `Next scan ${dailyNext}`
      : "Scans every morning";

  const commentsStatus =
    overview.comments.length > 0
      ? `${repliedComments} answered (3d)${
          waitingComments > 0 ? ` · ${waitingComments} waiting` : ""
        }`
      : (overview.commentsTotal ?? 0) > 0
        ? `${overview.commentsTotal} handled${
            dailyNext ? ` · next ${dailyNext}` : ""
          }`
        : dailyNext
          ? `None waiting · next ${dailyNext}`
          : "Checked every morning";

  const weeklyStatus = weeklyNext
    ? `Next review ${weeklyNext}`
    : (weeklyRoutine?.when ?? "Mondays at 09:00");

  const dailyCadence = compactCadence(dailyRoutine?.when, "09:00");
  const weeklyCadence = compactCadence(weeklyRoutine?.when, "Mon 09:00");

  return (
    <section className="card today-autopilot" aria-labelledby="today-autopilot">
      <div className="today-section-head">
        <h2 id="today-autopilot">Every day on autopilot</h2>
        <button
          type="button"
          className="button button-ghost button-small"
          {...viewIntent("settings")}
          onClick={() => open("settings")}
        >
          All routines
        </button>
      </div>
      <ul className="today-autopilot-grid">
        <li className="today-autopilot-tile">
          <div className="today-autopilot-top">
            <span className="today-autopilot-icon" aria-hidden="true">
              <CalendarClock size={14} />
            </span>
            <b>Rolling {horizonDays}-day posts</b>
            <span className="today-autopilot-cadence num">Every day</span>
          </div>
          <span className="today-autopilot-meta num">{rollingStatus}</span>
        </li>
        <li className="today-autopilot-tile">
          <div className="today-autopilot-top">
            <span className="today-autopilot-icon" aria-hidden="true">
              <Newspaper size={14} />
            </span>
            <b>Timely news, trend &amp; humor posts</b>
            <span className="today-autopilot-cadence num">{dailyCadence}</span>
          </div>
          <span className="today-autopilot-meta">{dailyReactiveStatus}</span>
        </li>
        <li className="today-autopilot-tile">
          <div className="today-autopilot-top">
            <span className="today-autopilot-icon" aria-hidden="true">
              <MessageSquare size={14} />
            </span>
            <b>Comment replies</b>
            <span className="today-autopilot-cadence num">{dailyCadence}</span>
          </div>
          <span className="today-autopilot-meta num">{commentsStatus}</span>
        </li>
        <li className="today-autopilot-tile">
          <div className="today-autopilot-top">
            <span className="today-autopilot-icon" aria-hidden="true">
              <TrendingUp size={14} />
            </span>
            <b>Weekly review &amp; tune-up</b>
            <span className="today-autopilot-cadence num">{weeklyCadence}</span>
          </div>
          <span className="today-autopilot-meta num">{weeklyStatus}</span>
        </li>
      </ul>
    </section>
  );
}
