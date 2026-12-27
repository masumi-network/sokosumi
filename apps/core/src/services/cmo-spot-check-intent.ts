import { searchQueryIntent } from "@sokosumi/utils";
import type {
  SpotCheckInput,
  SpotCheckResult,
} from "@/schemas/cmo-spot-check.schema";

// Conservative English cues. Ambiguous phrases and languages without cues stay unknown.
export function searchIntent(text: string) {
  const cues = {
    compare: /\b(vs\.?|versus|compar(?:e|ison)|alternatives?|reviews?)\b/i,
    buy: /\b(pricing|prices?|buy|checkout|order now|book (?:a |an )?demo|free trial|subscribe)\b/i,
    support:
      /\b(troubleshoot(?:ing)?|reset password|sign in|log ?in|customer support|help cent(?:er|re))\b/i,
    learn:
      /\b(how to|what (?:is|are)|tutorials?|guides?|explained|getting started)\b/i,
  };
  const found = (Object.keys(cues) as (keyof typeof cues)[]).filter((key) =>
    cues[key].test(text),
  );
  if (found.length) return found.length === 1 ? found[0]! : null;
  switch (searchQueryIntent(text)) {
    case "alternatives":
    case "compare":
    case "reviews":
      return "compare";
    case "price":
      return "buy";
    default:
      return null;
  }
}

export function observations(
  input: SpotCheckInput,
  { repository, html, search }: Omit<SpotCheckResult, "observations">,
) {
  const observationsForPage: string[] = [];
  if (!html)
    observationsForPage.push(
      "I couldn’t read the page. A redirect or a blocked request can prevent a comparison.",
    );
  else if (
    !html.inTitle &&
    !html.inHeading &&
    !html.inBody &&
    !html.inDescription
  ) {
    observationsForPage.push(
      repository === "present"
        ? "The phrase appears in the file but is missing from the server HTML. Check the deployed version and whether JavaScript adds it later."
        : "The phrase is missing from the server HTML. Check the wording and whether JavaScript adds it later.",
    );
  } else if (repository === "absent") {
    observationsForPage.push(
      "The page uses the phrase but the selected file doesn’t. Check which file and version produced this page.",
    );
  } else if (!html.inTitle && !html.inHeading && input.purpose === "seo") {
    observationsForPage.push(
      "The phrase is missing from the title and main heading. Check whether the title and main heading explain the same offer.",
    );
  }
  if (input.purpose === "seo") {
    if (input.intent && html?.intent && input.intent !== html.intent)
      observationsForPage.push(
        "The title and main heading suggest a different goal from the one you selected. Check what the opening promises.",
      );
    const top = search?.queries
      .filter((q) => q.clicks > 0)
      .sort((a, b) => b.clicks - a.clicks)[0];
    if (top && input.intent && top.intent && top.intent !== input.intent) {
      observationsForPage.push(
        "The leading search by clicks suggests a different goal. Check whether the page serves those visitors or needs a separate page.",
      );
    } else if (top?.intent && html?.intent && top.intent !== html.intent) {
      observationsForPage.push(
        "The leading search by clicks suggests a different goal from the page opening. Check whether visitors can find the answer they came for.",
      );
    } else if (
      top &&
      !top.matches &&
      !search?.queries.some((q) => q.matches && q.clicks > 0)
    ) {
      observationsForPage.push(
        "None of the listed searches with clicks uses the exact phrase. Check synonyms before changing the page.",
      );
    }
    if (
      search?.totals &&
      search.totals.impressions > 0 &&
      !search.totals.clicks
    )
      observationsForPage.push(
        "Google showed this page without a click in this period. Check its position and search snippet before blaming the wording.",
      );
  }
  return observationsForPage;
}
