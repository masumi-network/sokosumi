import type { CmoOverview } from "@sokosumi/core-client";
import { META_ADS_OFFERED } from "@sokosumi/utils";
import {
  isSocialProvider,
  SOCIAL_PROVIDERS,
  type SocialProvider,
} from "../../lib/calendar";
import { channelInfo, channelKey } from "../../lib/channels";

/** Every channel in the strategy that Cuso runs, by its key. */
export function strategyChannels(overview: CmoOverview): string[] {
  return [
    ...new Set(
      (overview.strategy?.channels ?? [])
        .map((channel) => channelKey(channel.channel))
        .filter(
          (key): key is NonNullable<typeof key> =>
            key !== null && channelInfo(key)?.status === "live",
        ),
    ),
  ];
}

/** The social networks in the strategy, which Cuso can post to once connected. */
export function strategySocialChannels(
  overview: CmoOverview,
): SocialProvider[] {
  return strategyChannels(overview).filter(isSocialProvider);
}

/** SEO has nothing to connect; the newsletter and Google Ads are set up in the app. */
const isOptionalKey = (key: string) =>
  key !== "seo" &&
  key !== "newsletter" &&
  key !== "google_ads" &&
  (key !== "meta_ads" || META_ADS_OFFERED);

/**
 * What the founder may add but need not: every channel CMO can connect that
 * the strategy's networks above do not cover. The plan's ads and the channels
 * Cuso proposed come first, with how much each would bring a month, then the
 * other social networks (TikTok where Core lets this Project connect it) and
 * the Meta ad account. The newsletter and Google Ads are not set up while hiring.
 */
export function optionalChannels(
  overview: CmoOverview,
): { key: string; perMonth: number | null }[] {
  const planned = strategyChannels(overview);
  const calendar = overview.strategy?.calendar ?? [];
  // A channel the plan names but gives no pieces has nothing to offer here.
  const own = planned
    .filter(
      (key) =>
        !isSocialProvider(key) &&
        isOptionalKey(key) &&
        calendar.some((entry) => channelKey(entry.channel) === key),
    )
    .map((key) => ({ key, perMonth: null }));
  const proposed = (overview.strategy?.proposals ?? []).flatMap((proposal) => {
    const key = channelKey(proposal.channel);
    return key &&
      channelInfo(key)?.status === "live" &&
      !planned.includes(key) &&
      isOptionalKey(key)
      ? [{ key, perMonth: proposal.perMonth }]
      : [];
  });
  const everything = [
    // TikTok only where Core can connect it.
    ...SOCIAL_PROVIDERS.filter(
      (key) => key !== "tiktok" || overview.tiktokEnabled,
    ),
    ...(META_ADS_OFFERED ? ["meta_ads"] : []),
  ]
    .filter((key) => !planned.includes(key) || !isSocialProvider(key))
    .map((key) => ({ key, perMonth: null }));
  return [...own, ...proposed, ...everything].filter(
    (channel, index, all) =>
      all.findIndex((other) => other.key === channel.key) === index,
  );
}
