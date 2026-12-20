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

export const PILLAR_MIX = `Choose 3 to 5 durable, recurring content pillars (4 well-balanced pillars is the sweet spot when evidence supports four distinct roles) anchored in our standard marketing pillar roles. Give each pillar a different primary job, a different buyer question, and its exact plain standard pillar name (translated cleanly into contentLanguage when contentLanguage is not English; the parenthesized keys match internal strategy.mix values and never appear as founder-facing copy):
- Education (educational): how-tos, useful skills, industry shifts, teardowns, or launch and growth playbooks buyers can use in their own world even without buying.
- Product (product-led): demonstrate the core product, lineup, service, or signature craft delivering a concrete buyer outcome or real transformation (never a dry UI upload tutorial or feature menu; for multi-product brands, span the signature lineup rather than locking the whole pillar to one SKU unless the owner requested a single-product focus).
- Social Proof (social-proof): earn trust with named customer results, shipped projects, reviews, or case studies.
- Behind the Scenes (people-led): honest behind-the-scenes craft, team work, process, and build-in-public progress (especially strong when customer proof is early).
- Inspiration (thought-leadership): founder lessons, point of view, stories, vision, and challenging a common industry belief with a strong take.
- Entertainment (entertainment): call out a painful status quo, entertain through relatable industry frustration, sharp takes, or memes.
- Community (community): invite community discussion, answer recurring buyer questions, cover industry events, or spotlight users.
- Promotional (promotional): offers, launches, pricing, and direct invitations (keep small at 15% max, or weave invites into action posts across pillars; never a standalone "Waitlist", "Signup", or "Pricing Terms" pillar).
Cover at least three distinct standard roles across the plan (ideally four) so the feed never becomes variations of "how our product works". Keep shares balanced with no single pillar above 40% (prefer 35/25/20/20, 30/30/25/15, or 40/30/30; never dump 50%+ into one pillar). Align pillar shares closely with the business's content mix (B2B and software lean heavier on Education, Product, Social Proof or Behind the Scenes, and Inspiration or Entertainment; local, retail, hospitality, and consumer/DTC shift heavier toward Product, Social Proof or Behind the Scenes, and Education or Community).
3-Month Durability Test: every pillar must be a broad enough umbrella to sustain 15+ genuinely distinct posts over 3 months without repeating itself. Narrow micro-topics that only support 1 to 3 posts (single fee calculations, sizing one drop, pre-boost checks, pre-send checklists), waitlist or signup logistics ("what happens after leaving an email"), billing terms, UI click-paths or file-upload tutorials, and safety, control, or delegation-boundary promises ("The Founder's Call", "Still on You", "What Stays Yours", "which decisions stay the founder's") are single posts or supporting lines, NEVER standalone pillars and NEVER disguised as Inspiration.
NEVER invent cute, cryptic, or magazine-column names (such as "From Site to Week", "Before It Ships", "Pick Next Week", or "The Second Shift"). Founders filter their Calendar and Strategy by these pillar names, so every pillar name MUST be one of the clear standard names above (Education, Product, Social Proof, Behind the Scenes, Inspiration, Entertainment, Community, Promotional, translated into contentLanguage when not English). Put the brand-specific focus, angle, and what readers get inside each pillar's why. Individual posts can still use different formats and approaches.
A secondary feature, add-on, integration or single ad channel can anchor at most one pillar, even under different names or jobs. Only the business's sole core product may anchor several, and even then only under distinct standard roles. Weigh shares by what buyers need this month, not how many facts one feature has.
Every pillar starts from a question buyers really ask and stays in territory only this brand can own. No two pillars share a subject, and none is built around one customer. Name and describe them in plain words, with no jargon.`;

/** Every post stays on the brand's field; Core checks the month against it. */
export const MAIN_TOPICS_RULE =
  "Main topics: Product posts are fully about the business's own products or offers. Every other post may be about something beyond the product, but it connects visibly to one of the brand's main topics (mainTopics in the industry research), never a neighbouring field with no link to them.";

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
