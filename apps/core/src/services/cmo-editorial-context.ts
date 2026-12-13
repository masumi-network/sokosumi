import type { BrandBrain, MarketingStrategyPlan } from "@sokosumi/soko-bot";
import { type CmoVolumeLevel, cmoMonthFloor } from "@sokosumi/utils";
import type { CmoSitePage } from "./cmo-site-index";
import { isCmoUserSitePage } from "./cmo-story-bank-schema";

type Destination = {
  kind: NonNullable<CmoSitePage["purpose"]> | "offer";
  url: string;
  label?: string;
};

export function cmoEditorialContext(
  brain: BrandBrain | null,
  pages: readonly CmoSitePage[],
  websiteUrl: string,
  approvedProof?: readonly string[],
) {
  const verified = (
    keys: (keyof BrandBrain["profile"])[],
    approved?: readonly string[],
  ) => {
    const facts = new Map<string, { fact: string; source?: string }>();
    for (const key of keys) {
      const section = brain?.profile?.[key];
      if (section?.fix && !section.fix.fixed) continue;
      for (const item of section?.findings ?? []) {
        const fact = item.point?.trim();
        if (
          item.evidence !== "fact" ||
          item.confidence === "low" ||
          !fact ||
          (approved && !approved.includes(fact))
        )
          continue;
        facts.set(fact, {
          fact,
          ...(item.sourceUrl && item.sourceUrl.length <= 200
            ? { source: item.sourceUrl }
            : {}),
        });
        if (facts.size === 4) return [...facts.values()];
      }
    }
    return [...facts.values()];
  };
  const destinations: Destination[] = [];
  const seen = new Set<string>();
  function add(kind: Destination["kind"], url: string, label?: string) {
    if (!url || url.length > 500 || !URL.canParse(url)) return;
    const address = new URL(url);
    if (
      !["https:", "http:"].includes(address.protocol) ||
      address.username ||
      address.password ||
      seen.has(address.href)
    )
      return;
    seen.add(address.href);
    destinations.push({
      kind,
      url,
      ...(label ? { label: label.slice(0, 85) } : {}),
    });
  }
  const site = pages.filter((p) => !isCmoUserSitePage(p));
  for (const kind of [
    "signup",
    "app",
    "product",
    "pricing",
    "docs",
    "case-study",
  ] as const) {
    const page = site.find((p) => p.purpose === kind);
    if (page) add(kind, page.url, page.title);
  }
  add("homepage", websiteUrl);
  const offer = brain?.offers?.[0];
  if (
    offer?.url &&
    !pages.some((p) => p.url === offer.url && isCmoUserSitePage(p))
  )
    add("offer", offer.url, offer.name);
  for (const page of site
    .filter((p) => !p.purpose || p.purpose === "other")
    .slice(0, 2))
    add("other", page.url, page.summary);
  return {
    capabilities: verified(["technology", "useCases", "offer"]),
    customerStories: verified(["customers", "proof"], approvedProof),
    destinations,
  };
}

export const EDITORIAL_SLATE =
  "Plan the four weeks together. Give each week a different buyer decision and reserve a distinct claim and supporting example for each post. When verified customer outcomes and product capabilities are plentiful, give social-proof and product-led stories more of the mix than generic education. Show the workflow or result that matters to that buyer. Never stretch one lesson across weeks with new hooks. Give every strategy example a different headline, buyer problem and payoff.";

export const EDITORIAL_GROUNDING =
  "Use the editorial evidence privately. Distinguish built-in features from optional integrations and custom work. Choose a destination by what the visitor can do there, then write the call to action. Only signup supports a registration promise. If the destination is missing, change the invitation. Source citations are not offer links. Never invent numbers, quotes or screenshots. Write naturally about what is true. Omit unsupported details silently. Keep verification notes and explanations of missing evidence out of public copy. Retain required disclosures.";

export function cmoStrategyCadence(
  plan: MarketingStrategyPlan | null,
  level: CmoVolumeLevel,
) {
  if (!plan) return null;
  const { byNetwork } = cmoMonthFloor(plan.channels, level);
  return {
    ...plan,
    channels: plan.channels.map((channel) => {
      const target = byNetwork.find(
        (row) => row.network === channel.channel.toLowerCase(),
      );
      if (!target || channel.setByOwner) return channel;
      const weekly = target.posts / 4;
      return {
        ...channel,
        cadence: weekly % 7 === 0 ? `${weekly / 7} a day` : `${weekly} a week`,
      };
    }),
  };
}
