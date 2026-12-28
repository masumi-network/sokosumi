import type { BrandBrain } from "@sokosumi/soko-bot";

/**
 * The brand's main topics (2-5, a few words each) from the industry research
 * plan step. Product posts are about the business's own products or offers;
 * every other post may cover something else but names a main topic. Without
 * them a December 2026 month drifted into generic shipping and checkout
 * advice: 34 of 181 planned posts had nothing to do with the brand's field.
 */
export interface CmoMainTopic {
  name: string;
  /** Words a post on the topic would literally contain: synonyms, short forms. */
  variants: string[];
}

/** What a calendar entry's `topic` says when it serves the business's product. */
export const CMO_PRODUCT_TOPIC = "product";

const PRODUCT_PILLARS = new Set([
  "product",
  "products",
  "produkt",
  "produkte",
  "produit",
  "produits",
  "producto",
  "productos",
  "prodotto",
  "prodotti",
  "produto",
  "produtos",
]);
const PRODUCT_APPROACHES = new Set(["product-led", "promotional"]);

export interface CmoTopicScope {
  business: string;
  /** The business and its products' and offers' names, as matched in text. */
  brandNames: string[];
  mainTopics: CmoMainTopic[];
}

interface TopicSlot {
  pillar?: string | null;
  approach?: string | null;
  topic?: string | null;
}

function normalize(text: string): string {
  return ` ${text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

function mentions(normalizedText: string, term: string): boolean {
  const core = normalize(term).trim();
  if (core.length < 2) return false;
  const forms = [core, `${core}s`, `${core}es`];
  if (core.endsWith("s") && core.length > 3) forms.push(core.slice(0, -1));
  return forms.some((form) => normalizedText.includes(` ${form} `));
}

/** Short words that say nothing about a topic; NFT, ADA and API still count. */
const COMMON_WORDS = new Set(
  "the and for you are our but not all can has was its how why who get use new one two any may out now per your with from that this what when will into than them they their more most also just".split(
    " ",
  ),
);

function wordForms(text: string): Set<string> {
  return new Set(
    normalize(text)
      .trim()
      .split(" ")
      .filter((word) => word.length >= 3 && !COMMON_WORDS.has(word))
      .map((word) =>
        word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word,
      ),
  );
}

/** How many topic words `label` shares with `text`, plurals folded. */
export function cmoSharedWords(label: string, text: string): number {
  const inText = wordForms(text);
  let shared = 0;
  for (const word of wordForms(label)) if (inText.has(word)) shared += 1;
  return shared;
}

/** A product line's name: the words before its description ("Studio: …" → "Studio"). */
function productName(line: string): string | null {
  const name = line.split(/\s[-–—]\s|[:(|,]/)[0]?.trim() ?? "";
  return name && name.split(/\s+/).length <= 5 ? name : null;
}

export function cmoTopicScope(input: {
  businessName: string;
  brain: Pick<BrandBrain, "products" | "offers"> | null;
  mainTopics?: readonly CmoMainTopic[] | null;
}): CmoTopicScope {
  const business = input.businessName.trim();
  const names = [
    business,
    business.split(".")[0] ?? "",
    ...(input.brain?.products ?? []).flatMap((line) => productName(line) ?? []),
    ...(input.brain?.offers ?? []).map((offer) => offer.name),
  ]
    .map((name) => name.trim())
    .filter((name) => name.length >= 2);
  return {
    business,
    brandNames: [...new Set(names)],
    mainTopics: (input.mainTopics ?? []).filter((topic) => topic.name.trim()),
  };
}

/** A slot about the business's own product: the Product pillar, a product-led or promotional approach, or a topic of "product". */
export function cmoIsProductSlot(slot: TopicSlot): boolean {
  return (
    PRODUCT_PILLARS.has(slot.pillar?.trim().toLowerCase() ?? "") ||
    PRODUCT_APPROACHES.has(slot.approach ?? "") ||
    slot.topic?.trim().toLowerCase() === CMO_PRODUCT_TOPIC
  );
}

export function cmoMainTopicsLine(topics: readonly CmoMainTopic[]): string {
  return topics
    .map((topic) =>
      topic.variants.length > 0
        ? `${topic.name} (${topic.variants.join(", ")})`
        : topic.name,
    )
    .join("; ");
}

/**
 * Why `text` breaks the slot's topic rule, or null: a product slot names the
 * business or one of its products or offers; any other slot names a main
 * topic, one of its variants, or the business. Without main topics only the
 * product rule holds.
 */
export function cmoTopicProblem(
  slot: TopicSlot,
  text: string,
  scope: CmoTopicScope,
): string | null {
  const normalizedText = normalize(text);
  const namesBrand = scope.brandNames.some((name) =>
    mentions(normalizedText, name),
  );
  if (cmoIsProductSlot(slot)) {
    return namesBrand
      ? null
      : `A Product post is fully about ${scope.business}'s own products or offers, and this one names none of them (${scope.brandNames.slice(0, 6).join(", ")}). Make it about one of them and name it.`;
  }
  if (scope.mainTopics.length === 0 || namesBrand) return null;
  const onTopic = scope.mainTopics.some((topic) =>
    [topic.name, ...topic.variants].some((term) =>
      mentions(normalizedText, term),
    ),
  );
  return onTopic
    ? null
    : `Off topic: it names none of ${scope.business}'s main topics (${cmoMainTopicsLine(scope.mainTopics)}). Keep the post about something buyers in that field deal with and name the topic it connects to.`;
}
