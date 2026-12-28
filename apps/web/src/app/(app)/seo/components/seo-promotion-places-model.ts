import { seoHost } from "./seo-competitors-model";
import type { SeoPlace, SeoPlaceEase } from "./seo-places-model";

/** A Reddit path that names a subreddit (/r/macapps): a community of its own on a shared host. */
const SUBREDDIT_PATH = /^\/r\/[^/]+/i;

/**
 * The site of a place, lowercased: a listing page's host; a community has the host of its URL too, at any path (a
 * post form on saashub.com/services/submit), so it meets the site's listing pages. A subreddit (r/macapps on
 * reddit.com) keeps its own name: two subreddits are two places.
 */
function placeSite(place: SeoPlace) {
  if (place.targetUrl) return seoHost(place.targetUrl).toLocaleLowerCase();
  const url = place.action.place?.url;
  const site = url && URL.canParse(url) ? new URL(url) : null;
  const subreddit =
    site !== null &&
    /(^|\.)reddit\.com$/i.test(site.hostname) &&
    SUBREDDIT_PATH.test(site.pathname);
  return (
    site && !subreddit ? seoHost(site.href) : place.name
  ).toLocaleLowerCase();
}

/**
 * The places of one site, in the order the strategy names them. A listing's name is its host, so two pages of
 * one directory merge into one group, and a community post on that site joins them by the host of its URL.
 */
export function seoPromotionGroups<T extends { place: SeoPlace }>(
  items: readonly T[],
): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = placeSite(item.place);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

/** The ease most places share; a row names its ease only when it differs from this one. */
export function seoCommonEase(
  items: readonly { place: SeoPlace }[],
): SeoPlaceEase | null {
  const counts = new Map<SeoPlaceEase, number>();
  let common: SeoPlaceEase | null = null;
  for (const { place } of items) {
    const count = (counts.get(place.ease) ?? 0) + 1;
    counts.set(place.ease, count);
    if (!common || count > (counts.get(common) ?? 0)) common = place.ease;
  }
  return common;
}

/**
 * The bot's note of a site whose terms ban promotion: "X is in 35 of 116 sets of Google results, but its terms ban
 * promotion (https://x/terms), so ...". The end of the sentence is free, as its wording changed between bot versions.
 */
const BANNED_PLACE =
  /^(\S+) is in (\d+) of (\d+) sets? of Google results, but its terms ban promotion(?: \((https?:\/\/[^\s)]+)\))?/;

/** A skipped place as its parts, so the list shows a name and a reason per place. Any other note stays a sentence. */
export function seoSkippedPlace(
  note: string,
): { name: string; seen: number; total: number; terms: string | null } | null {
  const match = BANNED_PLACE.exec(note);
  if (!match?.[1]) return null;
  return {
    name: match[1],
    seen: Number(match[2]),
    total: Number(match[3]),
    terms: match[4] ?? null,
  };
}
