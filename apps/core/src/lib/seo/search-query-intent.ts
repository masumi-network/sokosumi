import type { QueryIntent } from "@sokosumi/utils";

export {
  domainNames,
  type QueryIntent,
  searchQueryIntent,
} from "@sokosumi/utils";

export const intentPriority = (intent: QueryIntent) =>
  ({
    alternatives: 3,
    compare: 3,
    switch: 3,
    price: 2,
    reviews: 1,
    general: 0,
    navigate: -1,
  })[intent];

/** Content ideas must fit the query. The URL with impressions is evidence, not necessarily the best destination. */
export function comparisonAdvice(intent: QueryIntent, query: string) {
  const idea = (title: string, why: string, expectedEffect: string) => ({
    title: `${title} for "${query}"`,
    why,
    expectedEffect,
  });
  switch (intent) {
    case "alternatives":
      return idea(
        "Compare alternatives",
        "People may be looking for a replacement. Check whether your product serves the same need before creating an alternatives page.",
        "Help readers choose by comparing real use cases, limits and current costs. Show who would be better off staying with their existing option.",
      );
    case "compare":
      return idea(
        "Plan a side-by-side comparison",
        "This search names two options. Check that the comparison fits your offering and look for an existing comparison page first.",
        "Show which option fits each use case. Cite dated sources for differences in features, limits and price.",
      );
    case "switch":
      return idea(
        "Check whether a migration guide would help",
        "This search suggests someone wants to switch. Verify that the move is possible before recommending it.",
        "Document the steps you tested, what transfers, what could be lost and any fees or downtime.",
      );
    case "price":
      return idea(
        "Review pricing information",
        "The search asks about cost. If it names another product, check whether a pricing comparison would help buyers.",
        "Show comparable plans, billing periods, limits and fees. Link to current prices and date the comparison.",
      );
    case "reviews":
      return idea(
        "Consider a hands-on review",
        "The search suggests someone is researching a product. Only publish a review if you can provide first-hand evidence.",
        "Explain the test method, show results and limitations, and disclose your relationship to the product.",
      );
    default:
      return null;
  }
}
