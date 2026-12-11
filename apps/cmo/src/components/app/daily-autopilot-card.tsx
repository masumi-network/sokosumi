"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  CalendarClock,
  MessageSquare,
  Newspaper,
  TrendingUp,
} from "lucide-react";
import { AGENT_NAME } from "../../lib/agent";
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

/**
 * Plain-English summary on Today of what Cuso does automatically every day
 * and every week once the strategy is approved: rolling 7-day post generation,
 * spontaneous news/trend/humor posts, comment replies, and weekly tune-ups.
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
      )}) · ${upcomingCount} planned ahead`
    : "All planned posts for this month are already in the active queue.";

  const dailyReactiveStatus = latestDaily
    ? `Latest daily check: ${latestDaily.headline}`
    : dailyNext
      ? `Next news and trend scan: ${dailyNext}`
      : "Runs every morning in your time zone.";

  const commentsStatus =
    overview.comments.length > 0
      ? `${repliedComments} answered in the last 3 days${
          waitingComments > 0 ? ` · ${waitingComments} waiting for you` : ""
        }`
      : (overview.commentsTotal ?? 0) > 0
        ? `${overview.commentsTotal} handled in total${
            dailyNext ? ` · next check ${dailyNext}` : ""
          }`
        : dailyNext
          ? `No comments waiting · next check ${dailyNext}`
          : "Checks connected accounts every morning.";

  const weeklyStatus = weeklyNext
    ? `Next review: ${weeklyNext}`
    : (weeklyRoutine?.when ?? "Mondays at 09:00");

  return (
    <section className="card today-autopilot" aria-labelledby="today-autopilot">
      <div className="today-section-head">
        <div>
          <h2 id="today-autopilot">Every day on autopilot</h2>
          <p className="note">
            What {AGENT_NAME} handles automatically in the background.
          </p>
        </div>
        <button
          type="button"
          className="button button-ghost button-small"
          {...viewIntent("settings")}
          onClick={() => open("settings")}
        >
          All routines
        </button>
      </div>
      <ul className="today-autopilot-list">
        <li className="today-autopilot-row">
          <span className="today-autopilot-icon" aria-hidden="true">
            <CalendarClock size={16} />
          </span>
          <span className="today-autopilot-body">
            <span className="today-autopilot-top">
              <b>Rolling {horizonDays}-day posts</b>
              <span className="note num">Every day</span>
            </span>
            <span className="note">
              Writes, renders visuals, and schedules {horizonDays} days ahead so
              posts stay fresh with your latest news and edits.
            </span>
            <span className="today-autopilot-meta num">{rollingStatus}</span>
          </span>
        </li>
        <li className="today-autopilot-row">
          <span className="today-autopilot-icon" aria-hidden="true">
            <Newspaper size={16} />
          </span>
          <span className="today-autopilot-body">
            <span className="today-autopilot-top">
              <b>Timely news, trend &amp; humor posts</b>
              <span className="note num">
                {dailyRoutine?.when ?? "Every day at 09:00"}
              </span>
            </span>
            <span className="note">
              Scans industry news and breakout formats, adding or swapping up to
              1 spontaneous or meme post a day when something fits.
            </span>
            <span className="today-autopilot-meta">{dailyReactiveStatus}</span>
          </span>
        </li>
        <li className="today-autopilot-row">
          <span className="today-autopilot-icon" aria-hidden="true">
            <MessageSquare size={16} />
          </span>
          <span className="today-autopilot-body">
            <span className="today-autopilot-top">
              <b>Comment replies</b>
              <span className="note num">
                {dailyRoutine?.when ?? "Every day at 09:00"}
              </span>
            </span>
            <span className="note">
              Reads new comments on connected accounts, replies in your voice,
              and flags anything that needs your OK.
            </span>
            <span className="today-autopilot-meta num">{commentsStatus}</span>
          </span>
        </li>
        <li className="today-autopilot-row">
          <span className="today-autopilot-icon" aria-hidden="true">
            <TrendingUp size={16} />
          </span>
          <span className="today-autopilot-body">
            <span className="today-autopilot-top">
              <b>Weekly review &amp; tune-up</b>
              <span className="note num">
                {weeklyRoutine?.when ?? "Mondays at 09:00"}
              </span>
            </span>
            <span className="note">
              Checks real numbers, competitor moves, and site health each week
              and proposes changes before anything shifts.
            </span>
            <span className="today-autopilot-meta num">{weeklyStatus}</span>
          </span>
        </li>
      </ul>
    </section>
  );
}
