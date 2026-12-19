import type { CmoSeo, CmoSeoSuggestion } from "@sokosumi/core-client";
import { AGENT_NAME } from "./agent";
import { isSiteFix, NEXT_SHOWN, type SeoStep, seoSteps } from "./seo-next";

/**
 * What waits on the owner's yes, most valuable first, and the rest. Core
 * ranks the first three (`next`); a Core older than that leaves the order to
 * the lists themselves.
 */
export function needsOk(seo: CmoSeo): { first: SeoStep[]; later: SeoStep[] } {
  const steps = seoSteps(seo);
  if (!seo.next) {
    return {
      first: steps.slice(0, NEXT_SHOWN),
      later: steps.slice(NEXT_SHOWN),
    };
  }
  const byId = new Map(steps.map((step) => [step.item.id, step]));
  const first = seo.next.flatMap((id) => byId.get(id) ?? []);
  const led = new Set(first.map((step) => step.item.id));
  return { first, later: steps.filter((step) => !led.has(step.item.id)) };
}

/** The bigger calls the audit raised, which only the owner can make. */
export function openIdeas(seo: CmoSeo): CmoSeoSuggestion[] {
  return (seo.ideas ?? []).filter((idea) => idea.status === "open");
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

/**
 * What a change did, in one line. Core says which way clicks went, not by
 * how much, so this names no number.
 */
export function resultLine(change: CmoSeoSuggestion): string {
  const { impact } = change;
  if (!impact) {
    return change.status === "verified"
      ? "It is live. Too early to compare clicks."
      : "The next weekly audit checks that it is live.";
  }
  switch (impact.state) {
    case "up":
      return "More people clicked through from Google in the 28 days after.";
    case "down":
      return "Fewer people clicked through from Google in the 28 days after.";
    case "no_effect":
      return "Clicks from Google stayed about the same in the 28 days after.";
    case "not_measurable":
      return "Too few people searched for this page to tell.";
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
 * Out of 10 clicks with a known search, how many typed the brand. Null when
 * Core sent no split or the brand is not most of them: the page only leads
 * with it when it is the story.
 */
export function brandShare(seo: CmoSeo): number | null {
  const clicks = seo.brandClicks;
  if (!clicks) return null;
  const all = clicks.brand + clicks.other;
  if (all === 0) return null;
  const share = Math.round((clicks.brand / all) * 10);
  return share >= 6 ? share : null;
}

/** The open technical fixes are forwarded by hand, so they do not count as waiting on a yes. */
export function needsOkCount(seo: CmoSeo): number {
  return (
    seo.pageChanges.filter((c) => c.status === "open" && !isSiteFix(c)).length +
    seo.articles.filter((a) => a.status === "open").length
  );
}
