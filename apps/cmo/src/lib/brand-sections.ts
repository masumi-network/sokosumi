import type { CmoOverview } from "@sokosumi/core-client";
import { AGENT_NAME } from "./agent";

export type BrandBrain = NonNullable<CmoOverview["brandBrain"]>;
type RawProfile = NonNullable<BrandBrain["profile"]>;
type RawSection = NonNullable<RawProfile[keyof RawProfile]>;
/** Core fills a missing findings list with [], so a section always has one. */
export type BrandSection = Omit<RawSection, "findings"> & {
  findings: NonNullable<RawSection["findings"]>;
};
export type BrandProfile = { [Key in keyof RawProfile]?: BrandSection };
export type BrandSectionKey = keyof BrandProfile;
export type BrandFinding = BrandSection["findings"][number];

type CompanyLink = BrandBrain["competitors"][number];

/**
 * The homepage of a company named on the market map. Cuso may name it shorter
 * or longer there ("Fathom" for "Fathom Analytics", "Google Analytics 4"), and
 * it may be one of the alternatives rather than a competitor.
 */
export function companyUrl(
  name: string,
  companies: CompanyLink[],
): string | undefined {
  const wanted = name.trim().toLowerCase();
  const sameOrLonger = (a: string, b: string) =>
    a === b || a.startsWith(`${b} `);
  const linked = companies.filter((company) => company.url);
  const exact = linked.find((company) => company.name.toLowerCase() === wanted);
  const close = linked.find((company) => {
    const known = company.name.trim().toLowerCase();
    return sameOrLonger(known, wanted) || sameOrLonger(wanted, known);
  });
  return (exact ?? close)?.url;
}

/** The owner asked Cuso to fix this section and he has not yet. */
export function fixPending(section: BrandSection | undefined): boolean {
  return Boolean(section?.fix && !section.fix.fixed);
}

export function brandProfile(brain: BrandBrain): BrandProfile {
  return (brain.profile as BrandProfile | undefined) ?? {};
}

/** Each profile section as the founder reads it: the question it answers. */
export const BRAND_SECTIONS: Record<
  BrandSectionKey,
  { title: string; question: string }
> = {
  company: { title: "Company basics", question: "Who are they?" },
  offer: { title: "Products and services", question: "What do they sell?" },
  useCases: {
    title: "Use cases and workflows",
    question: "How do customers use it end to end?",
  },
  technology: {
    title: "Architecture and integrations",
    question: "How does it work under the hood?",
  },
  problems: {
    title: "Customer problems",
    question: "What problem do they solve?",
  },
  customers: { title: "Target customers", question: "Who buys?" },
  buyers: {
    title: "Buyers and users",
    question: "Who uses it, and who decides?",
  },
  value: { title: "Value proposition", question: "Why choose them?" },
  pricing: {
    title: "Pricing and business model",
    question: "What does it cost?",
  },
  positioning: {
    title: "Positioning and messaging",
    question: "How do they describe themselves?",
  },
  competition: {
    title: "Competitors and alternatives",
    question: "What else could a customer pick?",
  },
  sales: { title: "Sales process", question: "How does a sale happen?" },
  marketing: {
    title: "Marketing and distribution",
    question: "Where do customers find them?",
  },
  content: {
    title: "Content and search",
    question: "What do they publish, and what ranks?",
  },
  proof: { title: "Customer evidence", question: "What proves it works?" },
  reputation: {
    title: "Brand and reputation",
    question: "How are they seen?",
  },
  team: {
    title: "Founders and story",
    question: "Who built it, and what do they believe?",
  },
  momentum: {
    title: "Strategy and momentum",
    question: "Where are they heading?",
  },
  opportunities: {
    title: "Constraints and opportunities",
    question: "What holds them back, and what is open?",
  },
};

export const BRAND_GROUPS: { title: string; keys: BrandSectionKey[] }[] = [
  {
    title: "The business",
    keys: [
      "company",
      "offer",
      "useCases",
      "technology",
      "pricing",
      "team",
      "momentum",
    ],
  },
  {
    title: "The customer",
    keys: ["problems", "customers", "buyers", "sales"],
  },
  {
    title: "How they win",
    keys: ["value", "positioning", "competition", "proof"],
  },
  {
    title: "Reputation and reach",
    keys: ["reputation", "marketing", "content", "opportunities"],
  },
];

export const EVIDENCE_LABELS: Record<BrandFinding["evidence"], string> = {
  fact: "Fact",
  claim: "Their claim",
  inference: `${AGENT_NAME}'s read`,
};

/** Every open question with the section it belongs to, in profile order. */
export function openQuestions(
  profile: BrandProfile,
): { key: BrandSectionKey; question: string }[] {
  return BRAND_GROUPS.flatMap((group) => group.keys).flatMap((key) =>
    (profile[key]?.openQuestions ?? []).map((question) => ({ key, question })),
  );
}

export function sourceHost(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/$/, "");
    return `${parsed.hostname.replace(/^www\./, "")}${path.length > 24 ? `${path.slice(0, 23)}…` : path}`;
  } catch {
    return url;
  }
}
