import type { CmoOverview } from "@sokosumi/core-client";
import { cmoMonthFloor } from "@sokosumi/utils";
import {
  parkedPostsNote,
  rollingHorizonDays,
  upcomingEntryIds,
} from "./parked";
import { calendarIsExamples, strategyApproved } from "./strategy";

type Production = CmoOverview["production"];

/**
 * How far the month is, in percent. Each piece counts its words, its picture
 * when it needs one, and being finished, so the bar moves while Cuso writes
 * every piece's words before any of them is finished.
 */
export function productionShare(production: Production): number {
  if (production.state === "ready") return 100;
  const steps = production.total * 2 + production.needPictures;
  if (steps === 0) return 0;
  const done = production.written + production.pictured + production.ready;
  return Math.round((done / steps) * 100);
}

/**
 * The two passes of a run, as the owner reads them, out of the month's
 * posts: what Core no longer makes (already out) counts as written.
 */
export function productionSteps(
  production: Production,
  monthTotal: number = production.total,
): string {
  const done = Math.max(0, monthTotal - production.total);
  const words = `Words ${production.written + done} of ${Math.max(monthTotal, production.total)}`;
  return production.needPictures > 0
    ? `${words} · Pictures ${production.pictured} of ${production.needPictures}`
    : words;
}

/**
 * Whether Core gave up writing the month: its writer used every try, so it is
 * stuck on our side with no next run, and nothing tries again on its own.
 */
export function monthGivenUp(production: Production): boolean {
  return (
    production.state === "stuck" &&
    production.writerFailed &&
    production.retryAt === null
  );
}

/** Why a stopped month stopped and what happens next, in one sentence. */
function stoppedReason(
  production: Production,
  timeZone: string,
  now: Date = new Date(),
): string {
  if (monthGivenUp(production))
    return "He couldn't finish this month's posts. Our team has been told, and he won't try again on his own.";
  const when = retryWhen(production.retryAt, timeZone, now);
  return production.writerFailed
    ? `Something on our side stopped him. We're fixing it, and he tries again ${when}.`
    : `His last try made nothing new, so he tries the rest again ${when}.`;
}

/** The note under a stopped month: why it stopped and what happens next. */
export function stoppedNote(
  production: Production,
  monthTotal: number,
  timeZone: string,
): string {
  const reason = stoppedReason(production, timeZone);
  if (monthGivenUp(production)) return reason;
  return `${productionSteps(production, monthTotal)}. ${reason}`;
}

/** "at 14:30", or "tomorrow at 09:10": when a stopped month's next run starts. */
export function retryWhen(
  retryAt: string | null,
  timeZone: string,
  now: Date = new Date(),
): string {
  if (!retryAt) return "soon";
  const at = new Date(retryAt);
  try {
    const time = at.toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    });
    const day = (date: Date) => date.toLocaleDateString("en-CA", { timeZone });
    return day(at) === day(now) ? `at ${time}` : `tomorrow at ${time}`;
  } catch {
    return `at ${at.toISOString().slice(11, 16)} UTC`;
  }
}

/** "1 post has no picture…": posts whose picture never passed the brand check. */
export function withoutPictureLine(production: Production): string | null {
  const count = production.withoutPicture.length;
  if (count === 0) return null;
  return count === 1
    ? "1 post has no picture: none he made fit your brand, so it stays a draft."
    : `${count} posts have no picture: none he made fit your brand, so they stay drafts.`;
}

/**
 * While Core plans a paid cmo-v22 month, the calendar holds only the
 * strategy's example posts: what Today and the Calendar say instead of
 * counting them as the month. Null once the month is written.
 */
export function planningLine(production: Production): string | null {
  if (production.state !== "planning") return null;
  return production.floor
    ? `At least ${production.floor.promised.toLocaleString("en-US")} posts are being planned.`
    : "Your month is being planned.";
}

export type LiveMonthStage = "planning" | "writing" | "media" | "scheduling";

/** A month Core stopped making: why, and when it runs again. */
export interface PausedMonth {
  stage: "paused";
  title: string;
  /** When it runs again, or who has it: the strip's second half. */
  countLabel: string;
  detail: string;
  percent: number;
}

export type MonthStatus = LiveMonthGeneration | PausedMonth;

/**
 * An approved month Cuso may work on: paid for and with credits. The paused
 * and out-of-credits banners speak for the rest.
 */
function monthUnderWay(overview: CmoOverview): boolean {
  const hasApproved =
    Boolean(overview.approvedStrategy) || strategyApproved(overview);
  return (
    hasApproved &&
    overview.subscriptionActive &&
    overview.billing.availableCredits > 0
  );
}

/**
 * Where the month stands while it is not made yet, live or stopped. Null once
 * it is made, or while Cuso is paused or out of credits.
 */
export function monthStatus(
  overview: CmoOverview,
  now: Date = new Date(),
): MonthStatus | null {
  return liveMonthGeneration(overview, now) ?? pausedMonth(overview, now);
}

function pausedMonth(overview: CmoOverview, now: Date): PausedMonth | null {
  const { production } = overview;
  if (
    production.state !== "stuck" &&
    production.state !== "blocked" &&
    production.state !== "paused"
  ) {
    return null;
  }
  if (!monthUnderWay(overview)) return null;
  const percent = productionShare(production);
  if (production.state === "paused") {
    return {
      stage: "paused",
      title: "Month paused",
      countLabel: "until you say go on",
      detail:
        "You asked him to pause. He makes no new posts until you tell him to go on. Scheduled posts still go out.",
      percent,
    };
  }
  if (production.state === "blocked") {
    const started = production.ready > 0 || production.written > 0;
    return {
      stage: "paused",
      title: started ? "Month paused" : "Month not started yet",
      countLabel: "trying every ten minutes",
      detail: started
        ? "He couldn't resume your month yet. He keeps trying every ten minutes."
        : "He couldn't start your month yet. He keeps trying every ten minutes.",
      percent,
    };
  }
  // No count of its own: Cuso's pill and Today's bar say how far it got.
  const givenUp = monthGivenUp(production);
  return {
    stage: "paused",
    title: givenUp ? "Month stopped" : "Month delayed",
    countLabel: givenUp
      ? "our team has been told"
      : `tries again ${retryWhen(production.retryAt, overview.timeZone, now)}`,
    detail: stoppedReason(production, overview.timeZone, now),
    percent,
  };
}

export interface LiveMonthGeneration {
  stage: LiveMonthStage;
  title: string;
  detail: string;
  /** Determinate percent (0..100), or null while planning (indeterminate bar). */
  percent: number | null;
  countLabel: string | null;
  /**
   * Optional plain note when some planned posts are parked on unconnected
   * channels, e.g. "+ 326 more when you connect LinkedIn, TikTok, and YouTube".
   */
  parkedNote?: string | null;
  /** Whether the month includes visual/video work (controls the Visuals stage indicator). */
  hasVisuals: boolean;
}

/**
 * Every post is written and today's and tomorrow's are ready: only later
 * posts wait, mostly for their videos. NMKR, 2026-12-20, read "Making
 * visuals and videos · 43 of 54" for hours while every post through the
 * 23rd was ready, and the month looked like it would never finish.
 */
export function onlyLaterPostsLeft(
  overview: CmoOverview,
  now: Date = new Date(),
): boolean {
  const { unreadyFrom, written, total } = overview.production;
  if (!unreadyFrom || written < total) return false;
  return unreadyFrom > dayAfter(localDay(overview.timeZone, now));
}

/** The last day before the first post that is not ready, as "23 Dec". */
export function readyThroughLabel(overview: CmoOverview): string | null {
  const from = overview.production.unreadyFrom;
  if (!from) return null;
  const day = new Date(`${from}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

function localDay(timeZone: string, now: Date): string {
  try {
    return now.toLocaleDateString("en-CA", { timeZone });
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function dayAfter(day: string): string {
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/**
 * Live ongoing month-generation status shared by the Launch success page,
 * Today's month card and the strip on every other page. Null once the month
 * is ready, paused, or stopped (`monthStatus` then says why it stopped), and
 * once only later posts are left (`onlyLaterPostsLeft`).
 * Uses the active approved strategy even when a newer unapproved draft exists,
 * and derives counts from Core's active production cohort so unscheduled drafts
 * on connected accounts never read as ready.
 */
export function liveMonthGeneration(
  overview: CmoOverview,
  now: Date = new Date(),
): LiveMonthGeneration | null {
  if (!monthUnderWay(overview)) return null;

  const { production } = overview;
  if (
    production.state === "ready" ||
    production.state === "stuck" ||
    production.state === "blocked" ||
    production.state === "paused"
  ) {
    return null;
  }

  const plan = overview.approvedStrategy ?? overview.strategy;
  const planning =
    production.state === "planning" ||
    Boolean(plan && calendarIsExamples(plan));
  if (planning) {
    const floorTotal =
      (plan ? cmoMonthFloor(plan.channels, production.level).total : 0) ||
      production.floor?.promised ||
      0;
    // Core's tries added nothing and it waits before the next: say so, and
    // when, so a long wait never reads as work under way.
    if (production.state === "planning" && production.retryAt) {
      const when = retryWhen(production.retryAt, overview.timeZone, now);
      return {
        stage: "planning",
        title: "Planning is taking longer",
        detail: `He couldn't plan every post yet. He tries the rest again ${when}. You can close this tab; we'll email you as soon as all your posts are ready.`,
        percent: null,
        countLabel: `tries again ${when}`,
        hasVisuals: true,
      };
    }
    return {
      stage: "planning",
      title: "Planning your month, topic by topic",
      detail:
        floorTotal > 0
          ? `Mapping out at least ${floorTotal.toLocaleString("en-US")} posts for your calendar. You can close this tab; we'll email you as soon as all your posts are ready.`
          : "Mapping out your month for your calendar. You can close this tab; we'll email you as soon as all your posts are ready.",
      percent: null,
      countLabel:
        floorTotal > 0
          ? `At least ${floorTotal.toLocaleString("en-US")} posts`
          : null,
      hasVisuals: true,
    };
  }

  if (production.state !== "running" && production.state !== "starting") {
    return null;
  }

  const total = production.total;
  if (total === 0) return null;
  const share = productionShare(production);
  const readyCount = Math.min(total, production.ready);
  const writtenCount = Math.min(total, production.written);
  const countLabel = `${readyCount} of ${total} ready`;
  const parkedNote = parkedPostsNote(overview);
  const upcomingCount = upcomingEntryIds(overview).size;
  const horizonDays = rollingHorizonDays(overview);
  const rollingTail =
    upcomingCount > 0
      ? ` The remaining ${upcomingCount.toLocaleString("en-US")} planned posts generate automatically ${horizonDays} days ahead.`
      : "";
  // Terminal withoutPicture pieces gave up on media: keep them out of readyCount
  // and out of remaining visual work so strip, stages, and detail always agree.
  const abandonedPictures = production.withoutPicture.length;
  const activePictures = Math.max(
    0,
    production.needPictures - abandonedPictures,
  );
  const pictureTotal = Math.max(production.pictured, activePictures);
  const remainingPictures = Math.max(0, activePictures - production.pictured);
  const hasVisuals = pictureTotal > 0;
  const abandonedNote =
    abandonedPictures === 1
      ? " · 1 without picture"
      : abandonedPictures > 1
        ? ` · ${abandonedPictures} without pictures`
        : "";
  const emailDone =
    upcomingCount > 0
      ? "and we'll email you once they're done."
      : "and we'll email you once the whole month is done.";
  const liveSteps =
    pictureTotal > 0
      ? `Words ${writtenCount} of ${total} · Pictures ${production.pictured} of ${pictureTotal}${abandonedNote}`
      : `Words ${writtenCount} of ${total}${abandonedNote}`;

  if (production.written < total) {
    return {
      stage: "writing",
      title:
        upcomingCount > 0
          ? `Writing your next ${horizonDays} days`
          : "Writing your posts",
      detail:
        production.state === "starting" && production.written === 0
          ? hasVisuals
            ? `Starting now: writing every post first, then making visuals and scheduling. You can close this tab; we'll email you once all your posts are ready.${rollingTail}`
            : `Starting now: writing every post first, then scheduling them. You can close this tab; we'll email you once all your posts are ready.${rollingTail}`
          : `${liveSteps}. Posts appear on Calendar as they are ready, ${emailDone}${rollingTail}`,
      percent: share,
      countLabel,
      ...(parkedNote ? { parkedNote } : {}),
      hasVisuals,
    };
  }

  if (onlyLaterPostsLeft(overview, now)) return null;

  if (remainingPictures > 0) {
    return {
      stage: "media",
      title: "Making visuals and videos",
      detail: `${liveSteps}. Posts appear on Calendar as each visual finishes, ${emailDone}${rollingTail}`,
      percent: share,
      countLabel,
      ...(parkedNote ? { parkedNote } : {}),
      hasVisuals: true,
    };
  }

  return {
    stage: "scheduling",
    title: "Scheduling your posts",
    detail: `${readyCount} of ${total} ready${abandonedNote}. Scheduling on your connected accounts, and we'll email you as soon as everything is ready.${rollingTail}`,
    percent: share,
    countLabel,
    ...(parkedNote ? { parkedNote } : {}),
    hasVisuals,
  };
}
