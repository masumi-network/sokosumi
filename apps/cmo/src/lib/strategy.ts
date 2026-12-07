import type { CmoOverview } from "@sokosumi/core-client";
import { channelInfo, channelKey } from "./channels";

/** Whether the newest strategy version is approved, so Cuso carries it out. */
export function strategyApproved(
  overview: Pick<CmoOverview, "strategyVersion">,
): boolean {
  return overview.strategyVersion?.approvedAt != null;
}

/**
 * Core sends the approved strategy beside the one shown, the whole month in
 * each. When they are the same, both name one object, and React's page data
 * then carries it once instead of twice (about 1.4 MB for a big month).
 */
export function oneApprovedStrategy(overview: CmoOverview): CmoOverview {
  const { strategy, approvedStrategy } = overview;
  if (!strategy || !approvedStrategy || !strategyApproved(overview)) {
    return overview;
  }
  if (JSON.stringify(strategy) !== JSON.stringify(approvedStrategy)) {
    return overview;
  }
  return { ...overview, approvedStrategy: strategy };
}

type CalendarEntry = NonNullable<CmoOverview["strategy"]>["calendar"][number];

/**
 * Whether the calendar holds only the strategy's example posts (cmo-v22):
 * Core writes the month after payment, so nothing is counted from it yet.
 */
export function calendarIsExamples(
  strategy: Pick<NonNullable<CmoOverview["strategy"]>, "monthWriter">,
): boolean {
  return (
    strategy.monthWriter != null && strategy.monthWriter.state !== "written"
  );
}

/** A search or social ad: the owner launches it, it is never a post. */
export function isAd(entry: Pick<CalendarEntry, "channel">): boolean {
  return channelInfo(entry.channel)?.group === "ads";
}

/**
 * Posts in the month, counted the same on every page: each piece not
 * skipped, and each other network a talking video also goes out on. Before
 * approval those networks are `alsoOn`; after it each is its own entry
 * (`videoOf`), so it is never counted twice.
 */
export function monthPostCount(calendar: readonly CalendarEntry[]): number {
  const live = calendar.filter(
    (entry) => entry.status !== "skipped" && !isAd(entry),
  );
  const split = new Set(live.flatMap((entry) => entry.videoOf ?? []));
  return (
    live.length +
    live
      .filter((entry) => !entry.videoOf && !split.has(entry.id))
      .reduce((sum, entry) => sum + (entry.alsoOn?.length ?? 0), 0)
  );
}

/** The ads in the month, not skipped. */
export function monthAdCount(calendar: readonly CalendarEntry[]): number {
  return calendar.filter((entry) => entry.status !== "skipped" && isAd(entry))
    .length;
}

/**
 * The posts a plan makes on each network, busiest first: X 84, LinkedIn 28.
 * `made` is the plan's share from `cmoMonthAtLevel`; a talking video not yet
 * split into its copies counts on each network it goes out on. Ads and
 * newsletter issues are made on every plan, so they stay out.
 */
export function madeByNetwork(
  calendar: readonly CalendarEntry[],
  made: ReadonlySet<string>,
): { key: string; posts: number }[] {
  const counts = new Map<string, number>();
  for (const entry of calendar) {
    if (!made.has(entry.id)) continue;
    const split = calendar.some((copy) => copy.videoOf === entry.id);
    for (const network of [
      entry.channel,
      ...(split ? [] : (entry.alsoOn ?? [])),
    ]) {
      const key = channelKey(network) ?? network;
      if (channelInfo(key)?.owner !== "connect") continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([key, posts]) => ({ key, posts }))
    .sort((a, b) => b.posts - a.posts);
}

/** Newsletter issues in a plan's share: made on every plan, never a network's post. */
export function newsletterIssues(
  calendar: readonly CalendarEntry[],
  made: ReadonlySet<string>,
): number {
  return calendar.filter(
    (entry) => made.has(entry.id) && channelKey(entry.channel) === "newsletter",
  ).length;
}

/**
 * The posts a plan's share sends out: one on every network a piece goes out
 * on, plus newsletter issues. At the top plan it is `monthPostCount`, so the
 * strategy's "Up to N posts", the plan table and Subscribe say one number.
 */
export function postsGoingOut(
  calendar: readonly CalendarEntry[],
  made: ReadonlySet<string>,
): number {
  return (
    madeByNetwork(calendar, made).reduce((sum, { posts }) => sum + posts, 0) +
    newsletterIssues(calendar, made)
  );
}

/**
 * About how much of the month's posts serves each funnel step, in whole
 * percent, from the step Cuso tags each piece with (cmo-v20). A short video
 * counts on every network it goes out on. Null when no piece is tagged.
 */
export function stageShares(
  calendar: readonly CalendarEntry[],
): Map<string, number> | null {
  const counts = new Map<string, number>();
  let total = 0;
  for (const entry of calendar) {
    if (!entry.stage || entry.status === "skipped" || entry.videoOf) continue;
    const posts = 1 + (entry.alsoOn?.length ?? 0);
    counts.set(entry.stage, (counts.get(entry.stage) ?? 0) + posts);
    total += posts;
  }
  if (total === 0) return null;
  return new Map(
    [...counts].map(([stage, posts]) => [
      stage,
      Math.round((posts / total) * 100),
    ]),
  );
}

type FunnelStage = NonNullable<
  NonNullable<CmoOverview["strategy"]>["funnel"]
>[number];

const UNMEASURED_TEXT =
  /\b(?:no\s+(?:site\s+analytics|connected|recent|pricing|baseline|click|traffic|conversion|account|data|figures|numbers|tracking)|does not measure|not\s+(?:measured|supplied|connected|tracked|provided|available|counted)|missing\s+analytics|unavailable)\b/i;

/** Whether a strategy baseline/measure string is a missing-data disclaimer rather than a real number. */
export function isUnmeasuredText(text: string | null | undefined): boolean {
  const trimmed = text?.trim();
  if (!trimmed) return true;
  return UNMEASURED_TEXT.test(trimmed);
}

/**
 * Plain-language connection guidance for a funnel metric that does not yet have
 * a live measured baseline. During onboarding (before Launch), tell the owner
 * which account or analytics tool to connect instead of showing missing-data errors.
 */
export function stageConnectionToMeasure(
  stage: Pick<FunnelStage, "stage" | "metric" | "channels">,
  options: {
    hasShopify?: boolean;
    sourceOfTruth?: string | null;
    approved?: boolean;
  } = {},
): string {
  const metric = (stage.metric ?? "").toLowerCase();
  const stageName = stage.stage.toLowerCase();
  const sourceOfTruth = (options.sourceOfTruth ?? "").toLowerCase();
  const isShopify =
    Boolean(options.hasShopify) || /\bshopify\b/.test(sourceOfTruth);
  const where = options.approved ? "on Results" : "on Launch";
  const whereSocial = options.approved ? "in Channels" : "on Launch";

  const socialOnlyMetric =
    /\b(?:saw posts|post views?|impressions?|reach|followers?|video views?|watch(?:es| time)?|replies|comments?|shares?|saves?|likes?|engagement)\b/.test(
      metric,
    );
  const searchMetric =
    /\b(?:search|google|organic|queries|rankings?|seo)\b/.test(metric);
  const siteMetric =
    /\b(?:visits?|page(?:s|\s+views?)?|clicks?|pricing|landing|website|site|traffic|sessions?)\b/.test(
      metric,
    );
  const conversionMetric =
    /\b(?:accounts?|sign-?ups?|sales?|orders?|purchases?|revenue|bookings?|demos?|trials?|checkout|customers?|leads?|conversions?)\b/.test(
      metric,
    );

  if (
    socialOnlyMetric ||
    (stageName === "awareness" &&
      !siteMetric &&
      !searchMetric &&
      !conversionMetric)
  ) {
    const socialChannels = (stage.channels ?? [])
      .map((ch) => channelKey(ch))
      .filter((key): key is NonNullable<typeof key> =>
        Boolean(key && channelInfo(key)?.owner === "connect"),
      );
    const unique = [...new Set(socialChannels)];
    if (unique.length === 1) {
      return `Connect ${channelInfo(unique[0]!)?.name ?? "your social account"} ${whereSocial}`;
    }
    if (unique.length === 2) {
      const a = channelInfo(unique[0]!)?.name ?? unique[0];
      const b = channelInfo(unique[1]!)?.name ?? unique[1];
      return `Connect ${a} and ${b} ${whereSocial}`;
    }
    return `Connect your social accounts ${whereSocial}`;
  }

  if (searchMetric && !conversionMetric) {
    return `Connect Google Search Console ${where}`;
  }

  if (
    conversionMetric ||
    stageName === "action" ||
    stageName === "conversion"
  ) {
    if (isShopify) {
      return `Connect Shopify ${where}`;
    }
    if (/\bsearch console\b/.test(sourceOfTruth)) {
      return `Connect Google Search Console ${where}`;
    }
    return `Connect Google Analytics ${where}`;
  }

  return `Connect Google Analytics ${where}`;
}

/**
 * Value shown for one funnel stage metric on the Strategy Deck ("What we
 * measure") and Results panel: keeps real measured values and clean estimates,
 * and explains what to connect whenever the metric has no baseline yet.
 */
export function describeStageMeasure(
  stage: Pick<FunnelStage, "stage" | "metric" | "channels" | "measure">,
  options: {
    hasShopify?: boolean;
    sourceOfTruth?: string | null;
    approved?: boolean;
  } = {},
): { value: string; needsConnection: boolean } {
  const measure = stage.measure;
  const rawValue = measure?.value?.trim();
  const rawSource = measure?.source?.trim();

  if (
    measure?.basis === "measured" &&
    rawValue &&
    !isUnmeasuredText(rawValue)
  ) {
    return {
      value:
        rawSource && !isUnmeasuredText(rawSource)
          ? `${rawValue}, from ${rawSource}`
          : rawValue,
      needsConnection: false,
    };
  }

  if (
    measure?.basis === "estimated" &&
    rawValue &&
    !isUnmeasuredText(rawValue)
  ) {
    return {
      value: /estimat/i.test(rawValue) ? rawValue : `${rawValue} (my estimate)`,
      needsConnection: false,
    };
  }

  return {
    value: stageConnectionToMeasure(stage, options),
    needsConnection: true,
  };
}
