import { SEO_RANKING_LANGUAGES } from "@sokosumi/utils";
import type { z } from "zod";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { evaluateWithJev } from "@/lib/soko-bot/jev";
import type {
  SeoBriefContent,
  seoBriefSuggestionSchema,
} from "@/schemas/seo-audit-brief.schema";
import { seoBriefAction } from "@/schemas/seo-page.schema";

type Action = SeoBriefContent["pages"][number]["action"];

// No host, user input, customer-specific slug, query, or page contents reach the model.
const routeCues = new Set([
  "pricing",
  "plans",
  "shop",
  "store",
  "products",
  "checkout",
  "signup",
  "sign-up",
  "register",
  "subscribe",
  "newsletter",
  "docs",
  "documentation",
  "guides",
  "help",
  "support",
  "blog",
  "learn",
  "downloads",
  "download",
  "book",
  "booking",
  "contact-sales",
  "demo",
]);
const locale = /^[a-z]{2}(?:-[a-z]{2})?$/i;
const JUDGE_TIMEOUT_MS = 2_000;
const MIN_CHOICE_PROBABILITY = 0.75;
const CUE_CACHE_MS = 10 * 60 * 1_000;

// The question and state are identical for a cue across all users. The finite vocabulary
// bounds the map, and concurrent mounts share its promise, including the manual fallback.
const answers = new Map<
  string,
  { expiresAt: number; result: Promise<Action> }
>();

async function judgeCue(cue: string): Promise<Action> {
  try {
    const result = await evaluateWithJev({
      state: cue,
      questions: {
        action: {
          type: "choice",
          instructions:
            "The state is the public section name of a URL. Suggest the likely visitor action for that section. Choose unsure when the name does not clearly support one action.",
          criteria: {
            buy: "Evaluate a price or plan, shop, or complete a purchase.",
            read: "Read instructions, help, or editorial content.",
            "sign up": "Create a new account or register.",
            subscribe: "Subscribe to recurring content.",
            "contact sales": "Contact the sales team.",
            book: "Schedule a booking or demo.",
            download: "Download a file or application.",
            unsure: "The section does not point to one clear action.",
          },
        },
      },
      timeoutMs: JUDGE_TIMEOUT_MS,
      requireChoiceProbability: true,
    });
    const answer = result.answers.get("action");
    if (
      answer?.type !== "choice" ||
      !(answer.probabilities[answer.choice] >= MIN_CHOICE_PROBABILITY)
    )
      return null;
    const action = seoBriefAction.safeParse(answer.choice);
    return action.success ? action.data : null;
  } catch (error) {
    recordCoreWarning(
      { operation: "seo_setup_action_suggestion" },
      {
        message: "The SEO setup suggestion was unavailable.",
        why: "The page action judge did not complete its read.",
        fix: "Choose a page action manually. If this repeats, check the AI Gateway.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return null;
  }
}

export async function suggestSeoPageAction(url: string): Promise<Action> {
  const path = URL.parse(url)?.pathname;
  if (!path) return null;
  const [first, second] = path.toLowerCase().slice(1).split("/", 2);
  const cue = locale.test(first) ? second : first;
  if (!routeCues.has(cue)) return null;
  const now = Date.now();
  const cached = answers.get(cue);
  if (cached && cached.expiresAt > now) return cached.result;
  const result = judgeCue(cue);
  answers.set(cue, { expiresAt: now + CUE_CACHE_MS, result });
  return result;
}

type Signals = z.infer<typeof seoBriefSuggestionSchema>;
type MarketAdvice = NonNullable<Signals["marketAdvice"]>;
const marketAnswers = new Map<
  string,
  { expiresAt: number; result: Promise<MarketAdvice> }
>();

// Only controlled enums go to Jev. No page text, host, user brief, Google data or customer identifiers.
// A conditional answer is shown only when the current viewer's scope actually meets its traffic condition.
export async function suggestRankingMarkets(
  page: Signals,
  secondaryAction?: SeoBriefContent["pages"][number]["secondaryAction"],
): Promise<NonNullable<Signals["marketAdvice"]>> {
  const locales = page.locales ?? [];
  if (
    page.action === "none" ||
    page.role === "support" ||
    page.objective === "support"
  )
    return [];
  if (!page.primaryLocale || (!page.action && !page.role && !page.objective))
    return [];
  const candidates = Object.entries(SEO_RANKING_LANGUAGES).flatMap(
    ([countryCode, codes]) => {
      const languages = locales
        .map((l) => l.split("-")[0])
        .filter((l) => codes.includes(l));
      const languageCode =
        languages.find((l) => locales.includes(l + "-" + countryCode)) ??
        languages[0];
      if (!languageCode || page.primaryLocale?.endsWith("-" + countryCode))
        return [];
      const reason = page.shippingCountries?.includes(countryCode)
        ? ("shipping" as const)
        : locales.includes(languageCode + "-" + countryCode)
          ? ("regional" as const)
          : ("traffic" as const);
      if (
        page.shippingCountries?.length &&
        reason !== "shipping" &&
        (page.action === "buy" || (!page.action && page.objective === "sales"))
      )
        return [];
      return [{ countryCode, languageCode, reason }];
    },
  );
  if (!candidates.length) return [];
  const state = JSON.stringify({
    primaryLocale: page.primaryLocale,
    role: page.role,
    action: page.action,
    objective: page.objective,
    secondaryAction,
    shippingCountries: page.shippingCountries,
    candidates,
  });
  const now = Date.now();
  const cached = marketAnswers.get(state);
  if (cached && cached.expiresAt > now) return cached.result;
  // Unlike route names, combinations of country and language cues need a size bound.
  if (marketAnswers.size >= 128) {
    const oldest = marketAnswers.keys().next();
    if (!oldest.done) marketAnswers.delete(oldest.value);
  }
  const result = judgeMarkets(state, candidates);
  marketAnswers.set(state, { expiresAt: now + CUE_CACHE_MS, result });
  return result;
}

async function judgeMarkets(state: string, candidates: MarketAdvice) {
  try {
    const result = await evaluateWithJev({
      state,
      questions: Object.fromEntries(
        candidates.map((m) => [
          m.countryCode,
          {
            type: "boolean" as const,
            instructions:
              "Act as a market analyst. Weight the primary goal above the secondary one. For sales consider ability to fulfil orders and local buying intent, for signups consider language and audience fit, for reading weigh relevant reach. Consider likely addressable audience relative to the primary locale, not population alone. Never invent sales, market sizes or conversion rates. Is an extra country-specific organic ranking report for " +
              m.countryCode +
              " in " +
              m.languageCode +
              " useful enough to justify an additional 500 credits given the product goal? " +
              (m.reason === "traffic"
                ? "Evaluate conditionally assuming repeated verified primary goal events or at least 20 clicks from 100+ recent organic impressions in that country. Require a compatible offer and audience as well."
                : "The page explicitly lists " +
                  (m.reason === "regional"
                    ? "a regional language version."
                    : "shipping to this country.")) +
              " Reject unclear audience fit, generic language availability alone, support or local-only use, and low confidence. Do not infer demand from a translation.",
          },
        ]),
      ),
      timeoutMs: JUDGE_TIMEOUT_MS,
    });
    return candidates.filter((m) => {
      const answer = result.answers.get(m.countryCode);
      return answer?.type === "boolean" && answer.probability >= 0.85;
    });
  } catch {
    return [];
  }
}
