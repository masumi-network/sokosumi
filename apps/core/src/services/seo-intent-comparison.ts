import { designMdBrandLook, designMdPalette } from "@sokosumi/utils";
import { z } from "zod";
import type { IntentMismatch, IntentPage } from "@/schemas/seo-intent.schema";
import { searchIntent } from "./cmo-spot-check-intent";

const goals = ["learn", "compare", "buy", "support", "download"] as const;
type Goal = (typeof goals)[number];
const labels: Record<Goal, string> = {
  learn: "learning about the product",
  compare: "comparing alternatives",
  buy: "buying or contacting sales",
  support: "getting help",
  download: "downloading or installing the product",
};
const products = {
  "payment infrastructure":
    /\b(payment(s)? (api|gateway|processing|infrastructure|orchestration)|merchant (payments|acquiring)|payment rails)\b/i,
  "a digital wallet":
    /\b(wallet app|(?:mobile|digital|crypto|consumer|self.custody|bitcoin) wallet)\b/i,
  "a trading platform":
    /\b((?:crypto(?:currency)?|token|bitcoin) exchange|trading platform|swap tokens)\b/i,
  "a developer toolkit":
    /\b(developer (tools?|platform|kit)|software development kit|sdk|client librar(?:y|ies))\b/i,
  "invoicing software":
    /\b(invoicing (software|app|tool)|invoice generator|create invoices)\b/i,
  "a consulting service":
    /\b(consulting (services?|firm)|advisory services?)\b/i,
  "a payroll service":
    /\b(payroll (services?|platform|software)|manage payroll)\b/i,
  "a documentation site":
    /\b(api reference|developer documentation|documentation portal)\b/i,
  "an online store":
    /\b(shopping cart|online store|shop (our|the) collection|add to cart)\b/i,
  "a marketplace": /\b(marketplace|find (a )?freelancers?)\b/i,
  "a project management tool": /\b((project|task) management|kanban board)\b/i,
  "a customer relationship management tool":
    /\b(crm|customer relationship management)\b/i,
  "an analytics product":
    /\b(analytics (dashboard|platform|software)|web analytics|business intelligence)\b/i,
  "an automation service":
    /\b(workflow automation|automate (tasks|workflows)|automation platform)\b/i,
  "a booking service":
    /\b(appointment scheduling|booking (system|software|service)|book an appointment)\b/i,
};
const productKeys = Object.keys(products) as (keyof typeof products)[];
function product(text: string) {
  const found = productKeys.filter((k) => products[k].test(text));
  return found.length === 1 ? found[0] : undefined;
}
function goal(text: string): Goal | undefined {
  const inferred = searchIntent(text);
  if (/\b(download|install)\b/i.test(text))
    return inferred ? undefined : "download";
  if (/\b(contact sales|sign up|schedule a demo)\b/i.test(text))
    return inferred && inferred !== "buy" ? undefined : "buy";
  return inferred ?? undefined;
}
const appearance = z.object({
  fonts: z.array(z.string().max(80)).max(12),
  colors: z.array(z.string().regex(/^#[0-9a-f]{6}$/i)).max(20),
});
export const profileSchema = z.strictObject({
  product: z.enum(productKeys).optional(),
  goal: z.enum(goals).optional(),
  look: appearance.optional(),
});
export type Profile = z.infer<typeof profileSchema>;
export const shareSchema = z.strictObject({
  repository: profileSchema.optional(),
  sourceMatch: z.boolean().optional(),
  bodyMatch: z.boolean().optional(),
  phraseHash: z.string().length(64).optional(),
  phraseWords: z.number().int().min(1).max(140).optional(),
  goal: z.enum(goals).optional(),
  product: z.enum(productKeys).optional(),
  search: z.enum(goals).optional(),
});
export type SharedSignals = z.infer<typeof shareSchema>;

// The introduction is a better signal than dependency lists, examples or later
// sections naming competitors. No model sees the file or follows its links.
export function documentProfile(text: string): Profile {
  const intro = text
    .replace(/^---\s*\n[\s\S]*?\n---\s*\n/, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .split(/\n##\s/)[0]
    .slice(0, 1000);
  const title = text.match(/<(?:title|h1)\b[^>]*>([^<]{2,240})</i)?.[1];
  const metadata = text.match(
    /(?:^|[,{\s])title\s*:\s*["']([^"'\n]{2,240})["']/i,
  )?.[1];
  const leading =
    title ?? metadata ?? intro.trim().split("\n").slice(0, 4).join(" ");
  // Markdown issue numbers are not design tokens. Only read an explicit
  // palette or color declarations from CSS.
  const palette = /^colors:[ \t]*\r?\n/m.test(text)
    ? text
    : [
        ...text.matchAll(
          /(?:color|background(?:-color)?|--[\w-]+)\s*:\s*(#[a-f\d]{3,6})\b/gi,
        ),
      ]
        .map((m) => m[1])
        .join(" ");
  const colors = designMdPalette(palette)
    .filter((v) => /^#[a-f0-9]{6}$/i.test(v))
    .slice(0, 20);
  const fonts = designMdBrandLook(text)
    .fonts.filter((v) => v.length <= 80)
    .slice(0, 12);
  return {
    product: product(leading),
    goal: goal(leading),
    ...(colors.length || fonts.length ? { look: { fonts, colors } } : {}),
  };
}

function visualDifferences(
  expected: Profile["look"],
  actual: NonNullable<IntentPage["rendered"]>["style"],
) {
  if (!expected || !actual) return [];
  const differences: string[] = [];
  const font = (v: string) =>
    v.split(",")[0].replace(/['"]/g, "").toLowerCase().trim();
  if (
    actual.fonts.length &&
    expected.fonts.length &&
    !expected.fonts.some((f) => actual.fonts.some((a) => font(f) === font(a)))
  )
    differences.push("typefaces");
  const rgb = (hex: string) =>
    [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const accent = (hex: string) =>
    Math.max(...rgb(hex)) - Math.min(...rgb(hex)) > 32;
  const colors = expected.colors.filter(accent);
  if (
    colors.length &&
    actual.colors.some(accent) &&
    !colors.some((c) =>
      actual.colors.some((a) =>
        rgb(c).every((v, i) => Math.abs(v - rgb(a)[i]) <= 24),
      ),
    )
  )
    differences.push("accent colors");
  return differences;
}

export function compareIntent(
  page: IntentPage,
  context: {
    shared?: SharedSignals;
    publicRepo?: Profile;
    brand?: Profile;
    phraseVisible?: boolean;
  } = {},
): IntentMismatch[] {
  const { html, rendered, pageUrl } = page;
  const { shared, publicRepo, brand, phraseVisible } = context;
  const observed = rendered ?? html;
  if (!observed) return [];
  const opening = (v: typeof observed) => v.title + " " + v.h1;
  const main = opening(observed);
  const source = shared?.repository ?? publicRepo;
  const actual = goal(main);
  const requested =
    shared?.goal ??
    (page.action === "read"
      ? "learn"
      : page.action === "book"
        ? "buy"
        : goal(page.action ?? "")) ??
    goal(page.goal ?? "");
  const expected = requested ?? source?.goal;
  const rows: IntentMismatch[] = [];
  function add(
    kind: IntentMismatch["kind"],
    expected: string,
    observation: string,
    impact: string,
    recommendation: string,
    severity: IntentMismatch["severity"] = "medium",
    confidence: IntentMismatch["confidence"] = "medium",
  ) {
    rows.push({
      pageUrl,
      kind,
      severity,
      confidence,
      expected,
      observed: observation,
      impact,
      recommendation,
    });
  }
  const offer =
    shared?.product ??
    product(page.goal ?? "") ??
    brand?.product ??
    source?.product;
  const actualOffer =
    product(main) ??
    (!product(observed.description)
      ? undefined
      : product(main + " " + observed.description));
  const origin =
    shared?.product || product(page.goal ?? "")
      ? "The selected brief"
      : brand?.product
        ? "The confirmed brand offer"
        : "The repository introduction";
  if (offer && actualOffer && offer !== actualOffer)
    add(
      "product",
      origin + " describes " + offer + ".",
      "The page opening suggests " + actualOffer + ".",
      "Visitors may expect a different product.",
      "Check whether this page targets a distinct audience. Otherwise align its title, heading and first example with the offer.",
      "high",
    );
  if (
    shared?.sourceMatch !== undefined &&
    phraseVisible !== undefined &&
    !(shared.sourceMatch && shared.bodyMatch) &&
    shared.sourceMatch !== phraseVisible
  )
    add(
      "repository",
      shared.sourceMatch
        ? "The approved file contained the selected wording."
        : "The approved file did not contain the selected wording.",
      phraseVisible
        ? "The audited title, heading or description includes it."
        : "The audited title, heading and description omit it.",
      "The opening and the source use different wording. The phrase may appear elsewhere on the page.",
      "Confirm the deployed revision, page template and intended wording.",
      "low",
      "medium",
    );
  if (shared && shared.sourceMatch === undefined && phraseVisible === false)
    add(
      "intent",
      "The page should address the wording selected in the spot check.",
      "The title, main heading and description do not use that exact phrase.",
      "People scanning the result may miss the offer, although synonyms can work just as well.",
      "Check whether the existing wording expresses the same idea before editing.",
      "low",
      "low",
    );
  if (source?.goal && requested && requested !== source.goal)
    add(
      "repository",
      "The intended visitor goal is " + labels[requested] + ".",
      "The repository introduction suggests " + labels[source.goal] + ".",
      "The source may describe a different step in the visitor journey.",
      "Check whether the source describes this page or a separate workflow.",
      "low",
    );
  if (source?.product && offer && source.product !== offer)
    add(
      "repository",
      "The intended offer describes " + offer + ".",
      "The repository introduction suggests " + source.product + ".",
      "Documentation may set a different expectation.",
      "Check the selected repository and align its introduction with the product brief.",
    );
  if (expected && actual && expected !== actual)
    add(
      "intent",
      (requested
        ? "The intended visitor goal is "
        : "The repository opening suggests ") +
        labels[expected] +
        ".",
      "The page opening suggests " + labels[actual] + ".",
      "The first screen may direct visitors to the wrong task.",
      "Align the title, main heading and primary action with the intended goal.",
      requested ? "high" : "medium",
    );
  if (html && rendered) {
    const initial = goal(opening(html));
    const firstOffer = product(opening(html));
    const change =
      initial && actual && initial !== actual
        ? [labels[initial], labels[actual]]
        : firstOffer && actualOffer && firstOffer !== actualOffer
          ? [firstOffer, actualOffer]
          : null;
    if (change)
      add(
        "intent",
        "The rendered page suggests " + change[1] + ".",
        "Before JavaScript the crawler sees wording about " + change[0] + ".",
        "Crawlers that skip scripts can interpret a different page.",
        "Serve the same title and main heading in the initial response and after rendering.",
      );
  }
  const clicked = page.clicked ?? shared?.search;
  const target = expected ?? actual;
  if (clicked && target && clicked !== target)
    add(
      "search",
      (expected
        ? "The expected visitor goal is "
        : "The page opening suggests ") +
        labels[target] +
        ".",
      "The leading clicked search suggests " + labels[clicked] + ".",
      "The visitors arriving from search may need a different answer. Search data can predate the current page.",
      "Check the reporting period and query mix before changing copy or adding another landing page.",
    );
  for (const [label, look] of [
    ["brand guidelines", brand?.look],
    ["repository style declarations", source?.look],
  ] as const) {
    const differences = visualDifferences(look, rendered?.style);
    if (!differences.length) continue;
    add(
      "style",
      "The " + label + " specify " + differences.join(" and ") + ".",
      "The sampled rendered elements use different " +
        differences.join(" and ") +
        ".",
      "The page can feel disconnected from the product.",
      "Check font loading, theme variants and design tokens before changing styles.",
      "low",
      differences.length > 1 ? "medium" : "low",
    );
  }
  return rows;
}
