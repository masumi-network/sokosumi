import type { CmoOverview } from "@sokosumi/core-client";
import { AGENT_NAME } from "./agent";
import { postingByHand, postsToShareToday } from "./by-hand";
import {
  channelLabel,
  connectedNetworks,
  pieceMade,
  waitsForNetwork,
} from "./calendar";
import {
  dismissedChannelSet,
  isDismissedIdea,
  parkedEntryIds,
  upcomingEntryIds,
} from "./parked";
import {
  type MonthStatus,
  monthGivenUp,
  monthStatus,
  onlyLaterPostsLeft,
  readyThroughLabel,
  retryWhen,
} from "./production";
import { isAd, strategyApproved } from "./strategy";
import type { View } from "./views";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];

/** One thing only the owner can do, and the page where they do it. */
export interface NeedsYou {
  id: string;
  title: string;
  detail: string;
  action: string;
  view: View;
  /** The post the action opens on the Calendar, when it is about one. */
  entryId?: string;
}

/**
 * The month as it goes out: the strategy being made, without skipped posts,
 * posts beyond the plan, posts parked for unconnected networks, ideas on
 * channels the owner turned off, and posts whose day passed before they were
 * made: they never go out.
 */
export function monthEntries(
  overview: CmoOverview,
  now: Date = new Date(),
): Entry[] {
  const strategy = overview.approvedStrategy ?? overview.strategy;
  const beyond = new Set(overview.production.beyondPlan);
  const parked = parkedEntryIds(overview);
  const upcoming = upcomingEntryIds(overview);
  const dismissed = dismissedChannelSet(overview);
  const connected = connectedNetworks(overview.channels);
  const today = dayIn(overview.timeZone, now);
  return (strategy?.calendar ?? [])
    .filter(
      (entry) =>
        entry.status !== "skipped" &&
        !beyond.has(entry.id) &&
        !parked.has(entry.id) &&
        !upcoming.has(entry.id) &&
        !isDismissedIdea(entry, dismissed, connected) &&
        !(entry.status === "idea" && entry.date < today),
    )
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.time ?? "").localeCompare(b.time ?? ""),
    );
}

/** The ids of the posts whose picture or video is made. */
export function mediaEntryIds(overview: CmoOverview): ReadonlySet<string> {
  return new Set(overview.media.map((item) => item.entryId));
}

/**
 * The month's posts as they go out, and how many of them are made: the one
 * count Today, the Calendar, the chat and Cuso's pill all say.
 */
export function monthMade(
  overview: CmoOverview,
  now: Date = new Date(),
): {
  ready: number;
  total: number;
} {
  const posts = monthEntries(overview, now).filter((entry) => !isAd(entry));
  const media = mediaEntryIds(overview);
  return {
    ready: posts.filter((entry) => pieceMade(entry, media.has(entry.id)))
      .length,
    total: posts.length,
  };
}

/** At least this share made, a stopped month is a detail, not a stop. */
const MOSTLY_MADE = 0.9;

/** A stopped month's gap: what is ready, what is missing and why. */
export interface MonthGap {
  ready: number;
  total: number;
  missing: number;
  /** Most of the month is made: say what is missing, not that it stopped. */
  mostly: boolean;
  /** Core gave up on it: nothing tries again on its own. */
  givenUp: boolean;
  /** The words are all written; only pictures or videos are missing. */
  picturesOnly: boolean;
  /** Something on our side stopped it. */
  ourSide: boolean;
  /** "at 15:00": when the next try starts. */
  when: string;
}

/** The gap of a stopped month, or null while it is not stopped. */
export function monthGap(
  overview: CmoOverview,
  now: Date = new Date(),
): MonthGap | null {
  const { production } = overview;
  if (production.state !== "stuck") return null;
  const { ready, total } = monthMade(overview, now);
  const missing = Math.max(0, total - ready);
  return {
    ready,
    total,
    missing,
    mostly: missing > 0 && ready / total >= MOSTLY_MADE,
    givenUp: monthGivenUp(production),
    picturesOnly:
      !production.writerFailed && production.written >= production.total,
    ourSide: production.writerFailed,
    when: retryWhen(production.retryAt, overview.timeZone, now),
  };
}

/** "4 posts" or "1 post". */
export function postCount(count: number): string {
  return count === 1 ? "1 post" : `${count} posts`;
}

/**
 * Today's month line for a stopped month that is mostly made: what is
 * missing and that the rest goes out, not "Month delayed".
 */
export function withMonthGap(
  status: MonthStatus | null,
  gap: MonthGap | null,
  /** Nothing on Today waits on the owner. */
  quiet: boolean,
): MonthStatus | null {
  if (status?.stage !== "paused" || !gap?.mostly) return status;
  return {
    ...status,
    title: "Month almost made",
    detail: `${gap.ready} of ${gap.total} posts are created. ${gapReason(gap, "he")}${quiet ? " Nothing for you to do." : ""}`,
  };
}

const VOICE = {
  i: { who: "I", tries: "I try", my: "My", own: "my own", wont: "I won't" },
  he: {
    who: "He",
    tries: "he tries",
    my: "His",
    own: "his own",
    wont: "He won't",
  },
} as const;

/**
 * Why the last posts are missing and what happens next, in Cuso's words
 * ("i") or Today's ("he"): "The last 4 still need their picture. My last try
 * made nothing new, so I try again at 15:00."
 */
export function gapReason(
  gap: MonthGap,
  voice: keyof typeof VOICE = "i",
): string {
  const v = VOICE[voice];
  // Every post this month made, Core is stuck on the rest of the plan.
  const last =
    gap.missing === 0
      ? "the rest"
      : gap.missing === 1
        ? "the last post"
        : `the last ${gap.missing}`;
  if (gap.givenUp) {
    return `${v.who} couldn't create ${last}, and our team has been told. ${v.wont} try again on ${v.own}.`;
  }
  if (gap.ourSide) {
    return `Something on our side stopped ${last}. We're fixing it, and ${v.tries} again ${gap.when}.`;
  }
  const what = gap.picturesOnly
    ? `${gap.missing === 1 ? "still needs its" : "still need their"} picture or video`
    : `${gap.missing === 1 ? "isn't" : "aren't"} created yet`;
  return `T${last.slice(1)} ${what}. ${v.my} last try made nothing new, so ${v.tries} again ${gap.when}.`;
}

export function missingComment(entry: Entry): boolean {
  return (
    entry.status === "published" &&
    Boolean(entry.firstComment) &&
    Boolean(entry.firstCommentStatus) &&
    entry.firstCommentStatus !== "sent"
  );
}

/**
 * What waits on the owner, the one count Today, the sidebar and Cuso's pill
 * say. Posting by hand, each of today's posts still to post counts, and the
 * networks they wait for are not asked for.
 */
export function todayAttention(overview: CmoOverview, now: Date = new Date()) {
  const byHand = postingByHand(overview);
  const needs = needsYou(overview).filter(
    (item) => !(byHand && item.id === "connect"),
  );
  const calendar =
    (overview.approvedStrategy ?? overview.strategy)?.calendar ?? [];
  const missing = calendar.filter(missingComment);
  const share = postsToShareToday(
    overview,
    monthEntries(overview, now),
    dayIn(overview.timeZone, now),
  ).left.length;
  return {
    needs,
    missing,
    share,
    count: needs.length + missing.length + share,
  };
}

/** Failed or missed its time: written, with Core's reason why it did not go out. */
function didNotGoOut(entry: Entry): boolean {
  return entry.status === "draft" && Boolean(entry.notSent);
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

/** "X, LinkedIn and Facebook". */
function listed(names: string[]): string {
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Everything waiting on the owner, most urgent first: Cuso stopped, a
 * strategy to approve, posts to approve, the networks posts wait for (one
 * row for all of them).
 */
export function needsYou(overview: CmoOverview): NeedsYou[] {
  const items: NeedsYou[] = [];
  const approved = strategyApproved(overview);
  if (approved && overview.billing.availableCredits <= 0) {
    items.push({
      id: "credits",
      title: `${AGENT_NAME} is out of credits`,
      detail: "Scheduled work waits until you top up.",
      action: "Top up",
      view: "settings",
    });
  }
  if (overview.learning === "failed") {
    items.push({
      id: "learning",
      title: `${AGENT_NAME} could not read your site`,
      detail: "Tell him where to look, or try again.",
      action: `Open ${AGENT_NAME}`,
      view: "chat",
    });
  }
  if (overview.strategy && !approved && overview.viewerCanApprove) {
    items.push({
      id: "strategy",
      title: "Your strategy is ready",
      detail: "Approve it and he makes the month.",
      action: "Review strategy",
      view: "strategy",
    });
  }
  const drafts = overview.drafts.filter(
    (draft) => draft.status === "NEEDS_APPROVAL" && !draft.heldForReview,
  );
  if (drafts.length > 0) {
    items.push({
      id: "drafts",
      title: `${plural(drafts.length, "post needs", "posts need")} approval`,
      detail: "Nothing goes live until you approve.",
      action: drafts.length === 1 ? "Review post" : "Review posts",
      view: "calendar",
    });
  }
  // A post a network's pause moved on is still scheduled: Core retries it,
  // nothing for the owner to do.
  const notSent = monthEntries(overview).filter(didNotGoOut);
  const [first] = notSent;
  if (first?.notSent) {
    items.push({
      id: "not-sent",
      title: `${plural(notSent.length, "post", "posts")} didn't go out`,
      detail: first.notSent,
      action: notSent.length === 1 ? "See post" : "See the first",
      view: "calendar",
      entryId: first.id,
    });
  }
  const { written: count, waitingChannels } = waitingPosts(overview);
  if (count > 0) {
    const names = waitingChannels.map(channelLabel);
    const one = names.length === 1;
    items.push({
      id: "connect",
      title: `Connect ${listed(names)}`,
      detail: `${plural(count, "post is", "posts are")} written and ${count === 1 ? "waits" : "wait"} for ${one ? "it" : "them"}.`,
      action: one ? `Connect ${names[0]}` : "Open Channels",
      view: "channels",
    });
  }
  if (overview.seoReview && overview.viewerCanApprove)
    items.push({
      id: "seo-" + overview.seoReview.id,
      title: "Review a website change",
      detail: overview.seoReview.title,
      action: "See the wording",
      view: "seo",
    });
  return items;
}

/**
 * The month's made posts that wait for a network, counted per network. A post
 * still being made is not counted, so this agrees with the month bar's Written.
 */
export function waitingPosts(overview: CmoOverview) {
  if (overview.production.publishing) return overview.production.publishing;
  const connected = connectedNetworks(overview.channels);
  const media = mediaEntryIds(overview);
  const waiting = new Map<string, number>();
  for (const entry of monthEntries(overview)) {
    if (didNotGoOut(entry) || !pieceMade(entry, media.has(entry.id))) continue;
    const network = waitsForNetwork(entry, connected);
    if (network) waiting.set(network, (waiting.get(network) ?? 0) + 1);
  }
  return {
    written: [...waiting.values()].reduce((sum, n) => sum + n, 0),
    waitingChannels: [...waiting.keys()],
  };
}

/** "27 posts wait for YouTube, Instagram and TikTok.", or null when none wait. */
export function waitingLine(overview: CmoOverview): string | null {
  const { written: count, waitingChannels } = waitingPosts(overview);
  if (!count) return null;
  const names = listed(waitingChannels.map(channelLabel));
  return `${plural(count, "post waits", "posts wait")} for ${names}.`;
}

/** The owner's day (YYYY-MM-DD) in Cuso's time zone. */
export function dayIn(timeZone: string, now: Date = new Date()): string {
  try {
    return now.toLocaleDateString("en-CA", { timeZone });
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Tomorrow is a calendar day in the Project's zone, even across a clock change. */
export function tomorrowPosts(
  overview: CmoOverview,
  now: Date,
  entries = monthEntries(overview, now),
) {
  if (!overview.subscriptionActive) return [];
  const next = new Date(dayIn(overview.timeZone, now) + "T00:00:00Z");
  next.setUTCDate(next.getUTCDate() + 1);
  const tomorrow = next.toISOString().slice(0, 10);
  return entries
    .flatMap((entry) => {
      const delivery = entry.delivery;
      if (
        !delivery ||
        entry.notSent ||
        !entry.socialPostId ||
        entry.channel.toLowerCase() === "tiktok" ||
        (delivery.status === "SCHEDULED"
          ? entry.status !== "scheduled"
          : entry.status !== "draft") ||
        !overview.channels.some(
          (channel) =>
            channel.id === delivery.connectionId &&
            channel.status.toUpperCase() === "ACTIVE" &&
            channel.provider.toLowerCase() === entry.channel.toLowerCase(),
        )
      )
        return [];
      const at = new Date(delivery.scheduledAt);
      if (
        !Number.isFinite(at.getTime()) ||
        dayIn(overview.timeZone, at) !== tomorrow
      )
        return [];
      return [
        {
          entry,
          at,
          postId: entry.socialPostId,
          waiting: delivery.status === "NEEDS_APPROVAL",
        },
      ];
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * Seven days around `day`: the two before it, the day, and the four after.
 * A week that moves with the day never ends on an empty weekend.
 */
export function weekAround(day: string): string[] {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 2);
  return Array.from({ length: 7 }, (_, index) => {
    const next = new Date(date);
    next.setUTCDate(date.getUTCDate() + index);
    return next.toISOString().slice(0, 10);
  });
}

/** How far the month is, in the four places a post can stand. */
export interface MonthProgress {
  out: number;
  scheduled: number;
  written: number;
  /** Failed or missed its time. */
  notSent: number;
  planned: number;
  total: number;
}

/**
 * A written post still waiting for its picture or video counts as still to
 * make, so "Written" never runs ahead of the posts that are ready.
 */
export function monthProgress(
  month: Entry[],
  media: ReadonlySet<string>,
): MonthProgress {
  // Ads are launched by the owner and never go out as posts.
  const entries = month.filter((entry) => !isAd(entry));
  const count = (status: Entry["status"]) =>
    entries.filter((entry) => entry.status === status && !didNotGoOut(entry))
      .length;
  const drafts = entries.filter(
    (entry) => entry.status === "draft" && !didNotGoOut(entry),
  );
  const written = drafts.filter((entry) =>
    pieceMade(entry, media.has(entry.id)),
  ).length;
  return {
    out: count("published"),
    scheduled: count("scheduled"),
    written,
    notSent: entries.filter(didNotGoOut).length,
    planned: count("idea") + drafts.length - written,
    total: entries.length,
  };
}

/** "Good morning" by the hour in Cuso's time zone (the owner's, set at hire or in Settings). */
export function greeting(timeZone: string, now: Date = new Date()): string {
  let hour = now.getUTCHours();
  try {
    hour = Number(
      new Intl.DateTimeFormat("en-GB", {
        hour: "numeric",
        hourCycle: "h23",
        timeZone,
      }).format(now),
    );
  } catch {}
  // Past midnight, "Good evening" reads wrong and "Good night" is a goodbye.
  if (hour < 5) return "Hello";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

/**
 * What Cuso says on top of the day, in one line. "Nothing needs you" only
 * once the month is made: a month that stopped half made says so.
 */
export function todayLine(
  overview: CmoOverview,
  needs: number,
  now: Date = new Date(),
): string {
  const publishingReady =
    overview.production.publishing && overview.production.state === "ready";
  if (postingByHand(overview)) {
    const { left, posted } = postsToShareToday(
      overview,
      monthEntries(overview, now),
      dayIn(overview.timeZone, now),
    );
    const others = needs - left.length;
    const more =
      others > 0
        ? ` ${others === 1 ? "One more thing needs" : `${others} more things need`} you.`
        : "";
    if (left.length > 0)
      return `${postCount(left.length)} left for today. Post each one, then tick Posted.${more}`;
    if (posted.length > 0)
      return `All of today's posts are out. I'll email you tomorrow's in the morning.${more}`;
  }
  if (needs > 0) {
    const asks =
      needs === 1 ? "One thing needs you." : `${needs} things need you.`;
    if (publishingReady) return asks;
    return `${asks} ${monthNote(overview, now) ?? "The rest is on me."}`;
  }
  if (overview.botStatus === "RUNNING") {
    return `I'm on it: ${overview.activity?.step ?? "working"}.`;
  }
  if (publishingReady) return "Here's your publishing schedule.";
  const { state } = overview.production;
  const { ready, total } = monthMade(overview, now);
  if (state === "planning") {
    return "I'm planning your month, topic by topic. It takes a few minutes, then I make every post.";
  }
  if (state === "running" || state === "starting") {
    const through = onlyLaterPostsLeft(overview, now)
      ? readyThroughLabel(overview)
      : null;
    if (through)
      return `Everything through ${through} is ready. I'm making the rest.`;
    if (total && ready === total)
      return `${plural(ready, "post is", "posts are")} ready on your calendar.`;
    return `I'm making your month: ${ready} of ${total} ready.`;
  }
  if (state === "stuck") {
    const gap = monthGap(overview, now);
    if (gap?.mostly)
      return `${gap.ready} of ${gap.total} posts are created. ${gapReason(gap)}`;
    if (monthGivenUp(overview.production))
      return "I couldn't finish this month's posts. Our team has been told, and I won't try again on my own.";
    const when = retryWhen(overview.production.retryAt, overview.timeZone, now);
    if (overview.production.writerFailed)
      return `Your month is delayed at ${ready} of ${total}. Something on our side stopped it; I try again ${when}.`;
    return `I stopped making your month at ${ready} of ${total}. My last try made nothing new, so I try the rest again ${when}.`;
  }
  if (state === "blocked") {
    if (ready > 0 || overview.production.written > 0) {
      return `I couldn't resume your month at ${ready} of ${total}. I keep trying every ten minutes.`;
    }
    return "I couldn't start your month yet. I keep trying every ten minutes.";
  }
  if (state === "paused")
    return `You asked me to pause, so I make no new posts until you tell me to go on. ${plural(ready, "post is", "posts are")} ready, and scheduled posts still go out.`;
  return "Check Calendar to see what's scheduled.";
}

/** The month while it is not made, said beside what needs the owner. */
function monthNote(overview: CmoOverview, now: Date): string | null {
  // Only a month Today's card shows (the strip only while it is made): never past the paused banners.
  if (!monthStatus(overview)) return null;
  const { state } = overview.production;
  const { ready, total } = monthMade(overview, now);
  if (state === "planning") return "I'm still planning your month.";
  if (state === "running" || state === "starting") {
    if (total && ready === total)
      return `${plural(ready, "post is", "posts are")} ready on your calendar.`;
    return `I'm still making your month: ${ready} of ${total} ready.`;
  }
  if (state === "stuck") {
    const gap = monthGap(overview, now);
    if (gap?.mostly && !gap.givenUp)
      return `I try ${gap.missing === 1 ? "the last post" : `the last ${gap.missing} posts`} again ${gap.when}.`;
    return monthGivenUp(overview.production)
      ? "I couldn't finish this month's posts."
      : `Your month continues ${retryWhen(overview.production.retryAt, overview.timeZone, now)}.`;
  }
  if (state === "blocked") {
    return ready > 0 || overview.production.written > 0
      ? "I couldn't resume your month yet."
      : "Your month hasn't started yet.";
  }
  if (state === "paused") return "Your month is paused until you say go on.";
  return null;
}
