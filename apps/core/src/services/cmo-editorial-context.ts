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

export const PILLAR_MIX = `Choose 3 to 5 durable, recurring content pillars (4 well-balanced pillars is the sweet spot when evidence supports four distinct roles) anchored in our standard marketing pillar roles. Give each pillar a different primary job, a different buyer question, and one clear standard role (the parenthesized keys match internal strategy.mix values and never appear as founder-facing copy):
- Educational / Buyer Playbook (educational): teach a useful skill, industry shift, teardown, or launch/growth playbook buyers can use in their own world even without buying.
- Product-Led / Craft in Action (product-led): demonstrate the core product, lineup, service, or signature craft delivering a concrete buyer outcome or real transformation (never a dry UI upload tutorial or feature menu; for multi-product brands, span the signature lineup rather than locking the whole pillar to one SKU unless the owner requested a single-product focus).
- Social Proof & Behind the Scenes (social-proof or people-led): earn trust with named customer results, shipped projects, reviews, or (when customer proof is early) honest behind-the-scenes craft, team work, and build-in-public progress.
- Point of View & Relatable Pain (thought-leadership or entertainment): challenge a common industry belief with a strong point of view, call out a painful status quo, entertain through a relatable frustration, invite community discussion, or tell stories through founder lessons.
Cover at least three distinct standard roles across the plan (ideally all four) so the feed never becomes variations of "how our product works". Keep shares balanced with no single pillar above 40% (prefer 35/25/20/20, 30/30/25/15, or 40/30/30; never dump 50%+ into one pillar). Align pillar shares closely with the business's content mix (B2B and software lean heavier on Educational, Product-Led, and Point of View or Social Proof; local, retail, hospitality, and consumer/DTC shift heavier toward Product-Led craft, Social Proof or Behind the Scenes, and Educational/culture). Keep promotional small (woven into action posts across pillars, never a standalone "Waitlist", "Signup", or "Pricing Terms" pillar).
3-Month Durability Test: every pillar must be a broad enough umbrella to sustain 15+ genuinely distinct posts over 3 months without repeating itself. Narrow micro-topics that only support 1 to 3 posts (single fee calculations, sizing one drop, pre-boost checks, pre-send checklists), waitlist or signup logistics ("what happens after leaving an email"), billing terms, UI click-paths or file-upload tutorials, and safety, control, or delegation-boundary promises ("The Founder's Call", "Still on You", "What Stays Yours", "which decisions stay the founder's") are single posts or supporting lines, NEVER standalone pillars and NEVER disguised as Point of View.
Name each like a recurring column readers would open. Give it a concrete, brand-specific 2-4 word name built around a tension, recognizable scene or outcome. Vary the openings. A menu of features, plan terms, setup steps or repeated brand prefixes fails this test. A price, screen or customer is evidence for a series, rarely the whole series. Never use job labels like "Educational" or "Promotional" as names. The job guides the series. Individual posts can still use different formats and approaches.
A secondary feature, add-on, integration or single ad channel can anchor at most one pillar, even under different names or jobs. Only the business's sole core product may anchor several, and even then only under distinct standard roles. Weigh shares by what buyers need this month, not how many facts one feature has.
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
