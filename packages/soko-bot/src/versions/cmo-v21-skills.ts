import type { SokoBotSkill } from "./skills.js";

/**
 * cmo-v21's strategy skill: cmo-v20's with pillars as topics from the buyer's
 * industry instead of the product's pages.
 */
export const CMO_V21_STRATEGY_SKILL = "cmo-strategy-v21";

/**
 * Archetype-generalized strategy skill (new versioned identity so frozen
 * `cmo-strategy-v21` and `cmo-strategy-v22` remain immutable): keeps B2B/SaaS
 * industry-topic pillars while allowing physical, local, hospitality, retail
 * and DTC brands to ground pillars and mix in craft, products and Brand Brain
 * evidence.
 */
export const CMO_ARCHETYPE_STRATEGY_SKILL = "cmo-strategy-archetype";

/** cmo-v21's skill: Core researches the buyer's industry and Cuso works from it. */
export const CMO_INDUSTRY_SKILL = "cmo-industry";

/** Whether a Cuso version works from the buyer's industry research (cmo-v21). */
export function cmoReadsIndustry(skills: readonly string[]): boolean {
  return skills.includes(CMO_INDUSTRY_SKILL);
}

const OLD_PILLARS_LINE =
  "- pillars: the content pillars, 3 to 5 recurring topics you cover, each with a name of two to four words in the contentLanguage";
const NEW_PILLARS_LINE =
  "- pillars: the content pillars, 3 or 4 topics from the buyer's industry that the buyers care about (see Topics from the buyer's industry below), each with a name of two to four words in the contentLanguage";

const OLD_PILLARS_SECTION_START = "\n\n# Pillars rest on facts";

/**
 * NMKR's cmo-v20 plan (2026-11-23): its pillars were NMKR Studio's own
 * workflow steps ("Prepare Token Assets", "Choose Minting Setup", "Set Up
 * Token Sales"), so every helpful tip was a product tutorial in disguise.
 * Cuso had no research beyond the website.
 */
const INDUSTRY_PILLARS = `- **Pillars are 3 or 4 topics the buyers care about in their own world**, built from industryResearch: running their work well, what is changing in their field, the mistakes people like them make, what the market and the competitors do. Never a step of using the product, a feature or a screen of it ("Prepare token assets", "Choose a minting setup", "Set up the dashboard" are steps of a product, never pillars). Each pillar's why names the ids of the research items it rests on, at least three of them.`;

const TOPICS_SECTION = `

# Topics from the buyer's industry

People follow an account that helps them with their own work, not one that explains a product. industryResearch in your context is Core's research into the buyer's industry: news, trends, common problems and mistakes, and competitors, each with its id (i1, i2, …) and its source.

${INDUSTRY_PILLARS}
- **The product comes in because it helps**, inside these topics: a product piece shows the product doing one job the topic is about. Product, proof and offer pieces are spread across the topics like the helpful tips.
- **The mix**: about 60 educational (help with the industry topics, from industryResearch), 20 product-led (the product doing a job inside a topic), 10 social-proof and 10 promotional. Keep social-proof whenever the Brand Brain names a customer, a project built with the business or a result: a few pieces each tell one of them, by name. Only with none at all give its share to educational. Why: buyers follow and trust whoever helps them with their work first; the product sells once they trust you; Core already sends the offer twice a week on each network of the action step.
- **Helpful tips are about the industry, not the product**: what a buyer can do today in their own work, a lesson or a mistake from real projects, what a piece of news means for them. A helpful tip that only works inside the product ("Separate the master file from the mint file in Studio") is a product piece, not a tip.
- **Sources**: a fact about the industry (a number, a trend, a piece of news, a competitor's move) comes only from industryResearch, and the entry's brief names its id ("i4"). Never invent a market number, a study or a trend. Facts about the product (features, prices, plans, customers) still come only from the Brand Brain and the site's pages.
- **Keep it current**: build on the newest items first; an item older than a year is background, never news.
- The strategy review counts each pillar's research items and names a pillar that is a product step, or that rests on fewer than three items: reframe it around what the buyer does in their own world, then move its calendar entries.`;

function swap(content: string, from: string, to: string): string {
  if (!content.includes(from))
    throw new Error(`cmo-v21's strategy no longer finds: ${from.slice(0, 60)}`);
  return content.replaceAll(from, to);
}

/** `v20Strategy` is cmo-v20's strategy skill; its pillars on facts become industry topics. */
export function cmoV21Strategy(v20Strategy: SokoBotSkill): SokoBotSkill {
  const at = v20Strategy.content.indexOf(OLD_PILLARS_SECTION_START);
  if (at < 0)
    throw new Error("cmo-v21's strategy no longer finds cmo-v20's pillars");
  return {
    ...v20Strategy,
    id: CMO_V21_STRATEGY_SKILL,
    content: `${swap(v20Strategy.content.slice(0, at), OLD_PILLARS_LINE, NEW_PILLARS_LINE)}${TOPICS_SECTION}`,
  };
}

const STANDARD_PILLARS_LINE =
  '- pillars: the content pillars, 3 to 5 standard content pillars you cover, each named directly from the plain standard pillar names in the contentLanguage ("Education", "Product", "Social Proof", "Behind the Scenes", "Inspiration", "Entertainment", "Community", "Promotional"; never invented cryptic column titles)';

/** The compiler owns pillar evidence and source IDs. Leave the frozen chat skills intact. */
export function renderCmoStrategySkill(skill: SokoBotSkill): string {
  return skill.content
    .replace(
      `${NEW_PILLARS_LINE} ("Lead routing", "Setup in minutes")`,
      STANDARD_PILLARS_LINE,
    )
    .replace(
      `${OLD_PILLARS_LINE} ("Lead routing", "Setup in minutes")`,
      STANDARD_PILLARS_LINE,
    )
    .replace(NEW_PILLARS_LINE, STANDARD_PILLARS_LINE)
    .replace(OLD_PILLARS_LINE, STANDARD_PILLARS_LINE)
    .replace(
      INDUSTRY_PILLARS,
      "- Ground topics in the buyer's world. Use industryResearch for market changes and buyer problems, and the Brand Brain for the team's work and customer proof.",
    )
    .trim();
}

const ARCHETYPE_TOPICS_SECTION = `

# Topics from the buyer's world

People follow an account that helps them or shows real craft, not one that explains software menus. industryResearch in your context is Core's research into the buyer's industry: news, trends, common problems and mistakes, and competitors, each with its id (i1, i2, …) and its source.

- **Pillars are 3 to 5 topics the buyers care about in their own world**: for B2B, software and complex-purchase brands, build them from industryResearch (running their work well, what is changing in their field, the mistakes people like them make, what the market and competitors do), never software tutorial steps ("Prepare token assets", "Choose a minting setup", "Set up the dashboard"). For local shops, restaurants, venues, services and consumer/DTC brands, pillars should reflect what makes buyers choose them: their craft and ingredients, signature products or dishes, behind-the-scenes process, local community and buyer trust, grounded in the Brand Brain, site pages and industryResearch where relevant.
- **The product comes in because it helps**, inside these topics: a product piece shows the product doing one job the topic is about. Product, proof and offer pieces are spread across the topics like the helpful tips.
- **The mix**: adapt the mix to the business type and buyer barrier instead of forcing one ratio on every brand. For B2B, software and information-heavy markets, start at about 60 educational (help with the industry topics, from industryResearch), 20 product-led (the product doing a job inside a topic), 10 social-proof and 10 promotional. For local shops, hospitality, retail and consumer/DTC brands, shift more share into product-led, people-led and social-proof (craft, dishes, physical products, sourcing, team and customer trust) so the month feels real rather than filled with generic trade tips. Keep social-proof whenever the Brand Brain names a customer, a project built with the business or a result: a few pieces each tell one of them, by name. Only with none at all give its share to educational or product-led.
- **Helpful tips match the buyer's world**: for B2B and software, what a buyer can do today in their own work, a lesson or mistake from real projects, or what news means for them (never a UI click-path tutorial disguised as a tip); for local and DTC brands, craft, tasting, care, sourcing and behind-the-scenes stories count as real value.
- **Sources**: a fact about the industry (a number, a trend, a piece of news, a competitor's move) comes only from industryResearch, and the entry's brief names its id ("i4"). Never invent a market number, a study or a trend. Facts about the product (features, prices, plans, customers) still come only from the Brand Brain and the site's pages.
- **Keep it current**: build on the newest items first; an item older than a year is background, never news.
- The strategy review checks each pillar's evidence (industryResearch for B2B/software brands, or Brand Brain and site pages for local, hospitality, retail and DTC brands) and names a pillar that is a software tutorial step or rests on fewer than three facts: reframe it around what the buyer cares about, then move its calendar entries.`;

/** Derives the archetype-generalized strategy skill from `v22Strategy` without mutating frozen skills. */
export function cmoArchetypeStrategy(v22Strategy: SokoBotSkill): SokoBotSkill {
  return {
    ...v22Strategy,
    id: CMO_ARCHETYPE_STRATEGY_SKILL,
    content: swap(
      v22Strategy.content,
      TOPICS_SECTION,
      ARCHETYPE_TOPICS_SECTION,
    ),
  };
}

export const CMO_INDUSTRY: SokoBotSkill = {
  id: CMO_INDUSTRY_SKILL,
  name: "The buyer's industry",
  description:
    "Works from Core's research into the buyer's industry: news, trends, common problems and competitors, each with its source.",
  content: `# The buyer's industry

Core researches the buyer's industry when you are hired and again before each month's strategy: recent news, trends, the problems and mistakes buyers run into, and the competitors. industryResearch in your context lists each item with its id (i1, i2, …), its date when it has one, and its source. The whole research is the file Brand research/Industry/industry.md.

- Industry facts come only from industryResearch. A number, a trend, a piece of news or a competitor's move that is not there is not a fact: never make one up, and never present an old item as news.
- When a piece rests on an item, its brief names the item's id, and the post says where the fact is from in plain words ("CoinDesk reported…"). On X, LinkedIn and Facebook, a post built on news puts the source's link in firstComment unless it is an offer piece.
- Product facts still come from the Brand Brain and the site's pages, never from industryResearch.
- In chat, when the owner asks what is going on in their market, answer from industryResearch with its sources, and say when it was researched.`,
};
