import type { CmoSeo, CmoSeoSuggestion } from "@sokosumi/core-client";
import { AGENT_NAME } from "./agent";
import { isSiteFix, NEXT_SHOWN, type SeoStep, seoSteps } from "./seo-next";

/**
 * What waits on the owner's yes, most valuable first, and the rest. Core
 * ranks the first three (`next`); a Core older than that leaves the order to
 * the lists themselves.
 */
export function needsOk(
  seo: CmoSeo,
  reviewId?: string,
): { first: SeoStep[]; later: SeoStep[] } {
  const steps = seoSteps(seo);
  const byId = new Map(steps.map((step) => [step.item.id, step]));
  // Core also ranks ideas and technical fixes, which have their own cards:
  // the places they leave go to the next steps in line.
  const priority = new Set([
    reviewId,
    ...(seo.brief?.decisions.map((d) => d.suggestionId) ?? []),
    ...(seo.next ?? []),
  ]);
  const ranked = [...priority]
    .flatMap((id) => (id ? (byId.get(id) ?? []) : []))
    .slice(0, NEXT_SHOWN);
  const led = new Set(ranked.map((step) => step.item.id));
  const rest = steps.filter((step) => !led.has(step.item.id));
  const room = Math.max(0, NEXT_SHOWN - ranked.length);
  return {
    first: [...ranked, ...rest.slice(0, room)],
    later: rest.slice(room),
  };
}

/** The bigger calls the audit raised, which only the owner can make. */
export function openIdeas(seo: CmoSeo): CmoSeoSuggestion[] {
  const featured = new Set(seo.brief?.decisions.map((d) => d.suggestionId));
  return (seo.ideas ?? []).filter(
    (idea) => idea.status === "open" && !featured.has(idea.id),
  );
}

/** Changes the owner said yes to that are not on the site yet. */
export function approvedChanges(seo: CmoSeo): CmoSeoSuggestion[] {
  return seo.pageChanges.filter((change) => change.status === "approved");
}

/** Changes that are on the site, newest first. */
export function liveChanges(seo: CmoSeo): CmoSeoSuggestion[] {
  const at = (change: CmoSeoSuggestion) =>
    (change.doneAt ?? change.verifiedAt ?? change.createdAt).getTime();
  return seo.pageChanges
    .filter((c) => c.status === "done" || c.status === "verified")
    .sort((a, b) => at(b) - at(a));
}

const shortDay = (value: Date | string) =>
  new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

const whole = (value: number) => value.toLocaleString("en-US");

/**
 * The page's own clicks next to the verdict. The weeks before are longer
 * than the 28 days after, so Core sends both as 28 days: "about".
 */
function clicksLine(impact: NonNullable<CmoSeoSuggestion["impact"]>): string {
  const { clicksBefore, clicksAfter } = impact;
  return clicksBefore === undefined || clicksAfter === undefined
    ? ""
    : ` Clicks from Google on this page: about ${whole(clicksBefore)} in 28 days before, about ${whole(clicksAfter)} in the 28 days after.`;
}

/**
 * What a change did, in one line. Core says which way the page went against
 * a comparison page of the same site, so the verdict names no rise or fall
 * in the clicks themselves: the page's own clicks follow it as they are,
 * and can point the other way when the whole site moved.
 */
export function resultLine(change: CmoSeoSuggestion): string {
  const { impact } = change;
  if (!impact) {
    if (change.status !== "verified")
      return "The next weekly audit checks that it is live.";
    // The audit found it live with nobody marking the day. Core compares
    // from the week it went live when it tracks the page; an older one has
    // no day to compare from.
    return change.doneAt
      ? "It is live. Too early to compare clicks."
      : "It is live. Nobody marked the day it went live, so the clicks are not compared.";
  }
  switch (impact.state) {
    case "up":
      return `It helped. In the 28 days after, this page did better on Google than a similar page of yours.${clicksLine(impact)}`;
    case "down":
      return `It did not help. In the 28 days after, this page did worse on Google than a similar page of yours.${clicksLine(impact)}`;
    case "no_effect":
      return `No clear change against a similar page of yours in the 28 days after.${clicksLine(impact)}`;
    case "not_measurable":
      return `${AGENT_NAME} could not compare the clicks for this page.`;
    case "waiting":
      return impact.windowEnd
        ? `Too early to say. ${AGENT_NAME} compares the clicks after ${shortDay(impact.windowEnd)}.`
        : `Too early to say. ${AGENT_NAME} compares the clicks 28 days after the change.`;
  }
}

/** How many changes are still inside their 28 days. */
export function measuring(seo: CmoSeo): number {
  return seo.pageChanges.filter((c) => c.impact?.state === "waiting").length;
}

/**
 * Out of 10 clicks from Google, how many at least typed the brand. Core
 * counts the searches it stored, which can be fewer than all of them, so
 * the share is taken of all clicks: never more than is true. Null when Core
 * sent no split or the brand is not most of them: the page only leads with
 * it when it is the story.
 */
export function brandShare(seo: CmoSeo): number | null {
  const clicks = seo.brandClicks;
  if (!clicks) return null;
  const all = Math.max(
    clicks.brand + clicks.other,
    seo.searchConsole.totals?.clicks ?? 0,
  );
  if (all === 0) return null;
  // Rounded down: the page says "at least".
  const share = Math.floor((clicks.brand / all) * 10);
  return share >= 6 ? share : null;
}

/** The open technical fixes are forwarded by hand, so they do not count as waiting on a yes. */
export function needsOkCount(seo: CmoSeo): number {
  return (
    seo.pageChanges.filter((c) => c.status === "open" && !isSiteFix(c)).length +
    seo.articles.filter((a) => a.status === "open").length
  );
}
