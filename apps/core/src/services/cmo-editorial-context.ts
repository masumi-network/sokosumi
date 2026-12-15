import {
  type BrandBrain,
  CMO_NATURAL_WRITING,
  type MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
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

export const EDITORIAL_GROUNDING = [
  CMO_NATURAL_WRITING,
  "Use the editorial evidence privately. Distinguish built-in features from optional integrations and custom work. Choose a destination by what the visitor can do there, then write the call to action. Only signup supports a registration promise. If the destination is missing, change the invitation. Source citations are not offer links. Never invent numbers, quotes or screenshots. Write naturally about what is true. Omit unsupported details silently. Keep verification notes and explanations of missing evidence out of public copy. Retain required disclosures.",
].join("\n");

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

export const PILLAR_MIX = `Choose 3 to 5 recurring themes. Give each a different primary job and a different buyer question. Pick jobs that fit the voice, buyer barrier and available evidence:
- Teach a useful skill, entertain through a relatable frustration, or inspire with a real transformation.
- Demonstrate a product or offer, earn trust with customer results, or show the work behind the scenes.
- Challenge a common belief with a strong point of view, invite community discussion, explain a timely shift, or tell a story through founder lessons.
Start with three complementary reasons to follow: something buyers can use even without buying, proof or a demonstration that helps them decide, and a human perspective that makes them care or disagree. Add a fourth or fifth only for a fresh job.
Name each like a recurring column readers would open. Give it a concrete, brand-specific 2-4 word name built around a tension, recognizable scene or outcome. Vary the openings. A menu of features, plan terms, setup steps or repeated brand prefixes fails this test. A price, screen or customer is evidence for a series, rarely the whole series. Never use job labels like "Educational" or "Promotional" as names. The job guides the series. Individual posts can still use different formats and approaches.
A secondary feature, add-on, integration or single ad channel can anchor at most one pillar, even under different names or jobs. Only the business's sole core product may anchor several. Weigh shares by what buyers need this month, not how many facts one feature has.
Every pillar starts from a question buyers really ask and stays in territory only this brand can own. No two pillars share a subject, and none is built around one customer. Name and describe them in plain words, with no jargon.`;

export const FLAGSHIP_VISUALS = `Give each example post one concrete visual direction, and vary them across the four. Pick from: an editorial campaign photograph or poster, a real product screen in the spotlight, a sharp contrast or diagram built on real figures, or a relatable meme. Say what the picture shows. Never suggest a founder or team headshot for a product or educational post: people appear only in a post about the team, the founder's story or the work behind the scenes. Never suggest a blank form, an empty checklist or a wireframe mock-up.`;

// Give each source a turn before a long product list fills the evidence budget.
export function cmoPillarEvidence(
  sources: readonly (readonly unknown[])[],
  limit: number,
): string[] {
  const facts = new Map<string, string>();
  for (let i = 0; sources.some((source) => i < source.length); i++) {
    for (const source of sources) {
      const value = source[i];
      if (typeof value !== "string") continue;
      const point = value.replace(/\s+/g, " ").trim().slice(0, 220);
      const key = point.toLowerCase();
      if (!point || facts.has(key)) continue;
      facts.set(key, point);
      if (facts.size === limit) return [...facts.values()];
    }
  }
  return [...facts.values()];
}
