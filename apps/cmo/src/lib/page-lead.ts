import type {
  CmoCompetitors,
  CmoOverview,
  CmoPictureGroup,
  CmoSeo,
} from "@sokosumi/core-client";
import { AGENT_NAME } from "./agent";
import { connectedNetworks } from "./calendar";
import { planningLine } from "./production";
import { brandShare } from "./seo-briefing";
import { withoutAuditIds } from "./seo-copy";
import { isSiteFix, trendLine } from "./seo-next";
import { strategyApproved } from "./strategy";
import { dayIn, monthMade, waitingPosts } from "./today";
import { type TrendPlatform, trendPlatformLabel } from "./trends";
import type { View } from "./views";

/**
 * The head of an app page: a small grey kicker that names it, then the
 * headline that answers what the owner came for, and maybe one line more.
 */
export interface PageLeadText {
  kicker: string;
  /** Strategy leaves it out: its goal, under the lead, is the headline. */
  title?: string;
  line?: string;
}

function count(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n.toLocaleString("en-US")} ${many}`;
}

/** "Monday", or "today" and "tomorrow" when the day is that close. */
export function dayName(
  at: Date | string,
  timeZone: string,
  now: Date = new Date(),
): string {
  const day = dayIn(timeZone, new Date(at));
  const today = dayIn(timeZone, now);
  const tomorrow = dayIn(timeZone, new Date(now.getTime() + 86_400_000));
  if (day === today) return "today";
  if (day === tomorrow) return "tomorrow";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      timeZone,
    }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat("en-GB", { weekday: "long" }).format(
      new Date(at),
    );
  }
}

function hostOf(url: string): string {
  return URL.parse(url)?.host.replace(/^www\./, "") ?? url;
}

/** "16 Nov" on Cuso's clock, or on the reader's where the page reads its own data. */
function shortDate(at: Date | string, timeZone?: string): string {
  const options = { day: "numeric", month: "short" } as const;
  try {
    return new Date(at).toLocaleDateString("en-GB", { ...options, timeZone });
  } catch {
    return new Date(at).toLocaleDateString("en-GB", options);
  }
}

function monthName(timeZone: string, now: Date): string {
  try {
    return now.toLocaleDateString("en-GB", { month: "long", timeZone });
  } catch {
    return now.toLocaleDateString("en-GB", { month: "long" });
  }
}

/** When the weekly review next reads the numbers, once the strategy runs. */
export function nextWeeklyReview(
  overview: CmoOverview,
): { at: Date | string; zone: string | null } | null {
  const review = overview.routines.find(
    (routine) => routine.key === "cmo-weekly-review",
  );
  return review?.nextRunAt && strategyApproved(overview)
    ? { at: review.nextRunAt, zone: review.timezone }
    : null;
}

function resultsTitle(overview: CmoOverview, now: Date): string {
  const out = overview.posts.published;
  const review = nextWeeklyReview(overview);
  const reported = overview.updates.some((update) => update.kind === "weekly");
  if (out > 0 && (reported || !review)) {
    return `${count(out, "post", "posts")} out so far.`;
  }
  if (review) {
    const day = dayName(review.at, review.zone ?? overview.timeZone, now);
    return `Numbers start ${day}.`;
  }
  return "Numbers start once posts go out.";
}

function calendarTitle(overview: CmoOverview): string {
  // The examples are not the month: say what is being planned.
  const planning = planningLine(overview.production);
  if (planning) return planning;
  if (overview.production.publishing) return "Publishing schedule";
  const { total } = monthMade(overview);
  if (total > 0) return `${count(total, "post", "posts")} this month.`;
  if (strategyApproved(overview)) return "Your month is being made.";
  return overview.strategy
    ? "Your month starts once you approve."
    : `${AGENT_NAME} is writing your strategy.`;
}

function channelsLead(overview: CmoOverview): PageLeadText {
  const waiting = waitingPosts(overview).written;
  if (waiting > 0) {
    return {
      kicker: "Channels",
      title: `${count(waiting, "post waits", "posts wait")} for you.`,
      line: "Connect a network to schedule posts there, or copy a draft from Calendar.",
    };
  }
  const connected = connectedNetworks(overview.channels).length;
  return connected > 0
    ? {
        kicker: "Channels",
        title: `${count(connected, "network", "networks")} connected.`,
        line: "Check Calendar to see which posts are scheduled.",
      }
    : {
        kicker: "Channels",
        title: "Connect a network.",
        line: "I post there on your strategy's schedule.",
      };
}

/**
 * The lead of a page whose answer the overview holds. Today greets instead,
 * the chat leads with the thread itself,
 * and SEO and Competitors read their own data (`seoLead`, `competitorsLead`).
 */
export function pageLead(
  view: View,
  overview: CmoOverview,
  now: Date = new Date(),
): PageLeadText | null {
  switch (view) {
    case "calendar":
      return {
        kicker: `Calendar · ${monthName(overview.timeZone, now)}`,
        title: calendarTitle(overview),
      };
    case "results":
      return { kicker: "Results", title: resultsTitle(overview, now) };
    case "strategy": {
      const approved = overview.strategyVersion?.approvedAt;
      return {
        kicker: approved
          ? `Strategy · approved ${shortDate(approved, overview.timeZone)}`
          : "Strategy · draft",
      };
    }
    case "brain":
      return {
        kicker: `Brand Brain · what I know about ${overview.businessName}`,
        title: overview.brandBrain
          ? `Here's ${hostOf(overview.websiteUrl)} as I see it.`
          : "I'm still learning.",
        line: "Tap any line to see the source or fix it.",
      };
    case "channels":
      return channelsLead(overview);
    case "settings":
      return { kicker: "Settings", title: `Your ${AGENT_NAME}.` };
    default:
      return null;
  }
}

/** The gallery counts ads locally and pictures from the selected filters. */
export function generatedContentLead(
  groups: readonly CmoPictureGroup[],
  ads: number,
): PageLeadText {
  const made = groups.reduce(
    (sum, group) =>
      sum +
      group.alternatives.filter(
        (item) => item.hasImage && item.verdict !== "failed",
      ).length,
    0,
  );
  const posted = groups.filter((group) =>
    group.alternatives.some((alternative) => alternative.chosen),
  ).length;
  const counts = [
    ads ? count(ads, "ad", "ads") : null,
    groups.length
      ? `${count(posted, "picture", "pictures")} on your posts.`
      : null,
  ].filter(Boolean);
  return {
    kicker: "Publishing",
    title: "Generated content",
    line:
      !ads && made > posted
        ? `${counts.join(" ")} I made ${count(made, "picture", "pictures")} to choose them: the one on each post, and beside it the ones I left out and why.`
        : counts.join(" · "),
  };
}

/** SEO's lead: clicks from Google and their trend; without Search Console, what the audit says to change. */
export function seoLead(
  seo: CmoSeo,
  timeZone: string,
  now: Date = new Date(),
): PageLeadText {
  const latest = seo.audit.latest;
  const first = seo.brief?.decisions[0];
  const brand = brandShare(seo);
  if (first && seo.brief)
    return {
      kicker: `SEO · ${hostOf(seo.websiteUrl)} · ${shortDate(seo.brief.observedAt)}`,
      title: withoutAuditIds(seo.brief.thesis || first.title),
      line: seo.brief.thesis
        ? brand
          ? `At least ${brand} in 10 clicks came from searches for your name.`
          : undefined
        : withoutAuditIds(first.why),
    };
  const { totals, previousTotals } = seo.searchConsole;
  if (totals) {
    return {
      kicker: `SEO · ${hostOf(seo.websiteUrl)} on Google`,
      // Mostly found by name: the count alone would read as a win it is not.
      ...(brand
        ? {
            title: "Most people find you by typing your name.",
            line: `At least ${brand} in 10 clicks came from searches for your name. ${count(totals.clicks, "click", "clicks")} in all. ${trendLine(totals, previousTotals)}`,
          }
        : {
            title: `${count(totals.clicks, "click", "clicks")} from Google.`,
            line: trendLine(totals, previousTotals),
          }),
    };
  }
  const kicker = latest
    ? `SEO · audit of ${hostOf(seo.websiteUrl)}, ${shortDate(latest.observedAt)}`
    : "SEO";
  const next = seo.audit.nextRunAt;
  const passed = latest
    ? `${latest.passed} of ${latest.checked} checks passed. `
    : "";
  const nextCheck = next ? ` Next check ${dayName(next, timeZone, now)}.` : "";
  const open = seo.pageChanges.filter((change) => change.status === "open");
  const own = open.filter((change) => !isSiteFix(change));
  const fixes = open.length - own.length;
  if (own.length > 0) {
    return {
      kicker,
      title: `${count(own.length, "change", "changes")} to make.`,
      line: `${passed}${own.length === 1 ? "The change below comes" : "Each change below comes"} with the exact new text to copy.${nextCheck}`,
    };
  }
  if (fixes > 0) {
    return {
      kicker,
      title: `${count(fixes, "fix", "fixes")} for whoever builds your site.`,
      line: `${passed}Copy ${fixes === 1 ? "it" : "each one"} and send it on.${nextCheck}`,
    };
  }
  if (latest) {
    return {
      kicker,
      title: "Nothing to change.",
      line: `${passed.trim()}${nextCheck}`,
    };
  }
  return {
    kicker,
    title: next
      ? `First audit ${dayName(next, timeZone, now)}.`
      : "No audit yet.",
    line: "Once a week I check your site and say what to change.",
  };
}

/** Competitors' lead: what moved in the week the last check read. */
export function competitorsLead(data: CmoCompetitors): PageLeadText {
  const { feed } = data;
  const kicker = feed
    ? `Competitors · checked ${shortDate(feed.checkDay, "UTC")}`
    : "Competitors";
  if (data.competitors.length === 0) {
    return {
      kicker,
      title: "Nobody watched yet.",
      line: "Add a competitor and I check it within the hour.",
    };
  }
  if (!feed) {
    return {
      kicker,
      title: data.check.lastCheckedAt
        ? "Reading this week's check."
        : "First check within the hour.",
      line: `I watch ${count(data.competitors.length, "competitor", "competitors")} and tell you what moved, with the source.`,
    };
  }
  const big = feed.items.filter((item) => item.big).length;
  const moves = feed.items.length;
  const title =
    moves === 0
      ? "A quiet week."
      : big === 1
        ? "One big move this week."
        : big > 1
          ? `${big} big moves this week.`
          : moves === 1
            ? "One move this week."
            : `${moves} moves this week.`;
  return { kicker, title };
}

/** Trends' lead: breakout patterns and rising formats from watched accounts. */
export function trendsLead(data: {
  breakoutsCount: number;
  risingCount: number;
  watchedCount: number | null;
  maxSources: number;
  platform: TrendPlatform | null;
  windowDays: number;
  breakoutsFailed?: boolean;
  watchlistFailed?: boolean;
}): PageLeadText {
  const scope = [
    "What's working",
    data.platform ? trendPlatformLabel(data.platform) : null,
    `last ${data.windowDays} days`,
  ]
    .filter(Boolean)
    .join(" · ");

  if (data.breakoutsFailed && data.watchlistFailed) {
    return {
      kicker: "What's working",
      title: "What's working did not load.",
    };
  }

  if (data.breakoutsFailed) {
    return {
      kicker: scope,
      title: "Breakout posts did not load.",
    };
  }

  if (data.breakoutsCount > 0) {
    const line =
      data.risingCount > 0
        ? `${count(data.risingCount, "rising format", "rising formats")} showing up across networks and in your market right now.`
        : `Repeatable formats working across networks and in your market, ready for ${AGENT_NAME} to adapt for your business.`;
    return {
      kicker: scope,
      title: `${count(data.breakoutsCount, "breakout post", "breakout posts")} right now.`,
      line,
    };
  }

  if (data.watchlistFailed || data.watchedCount === null) {
    return {
      kicker: scope,
      title: "Your watched accounts did not load.",
    };
  }

  if (data.watchedCount === 0) {
    return {
      kicker: "What's working",
      title: "No accounts watched yet.",
      line: `Watch up to ${data.maxSources} accounts in your market to spot repeatable post formats as they take off.`,
    };
  }

  if (data.platform) {
    return {
      kicker: scope,
      title: `No breakout posts on ${trendPlatformLabel(data.platform)} yet.`,
      line: "Try another network, widen the time window, or refresh your watchlist.",
    };
  }

  return {
    kicker: scope,
    title: `Watching ${count(data.watchedCount, "account", "accounts")}.`,
    line: "Breakout posts appear here once accounts are checked and a post beats its usual reach.",
  };
}
