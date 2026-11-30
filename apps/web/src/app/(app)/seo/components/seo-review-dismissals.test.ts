import { expect, it } from "vitest";
import {
  type SeoReviewTarget,
  seoReviewDismissals,
  seoReviewKey,
  seoReviewTargetId,
  seoReviewView,
} from "./seo-review-dismissals";

it("names each kind of review item as Core stores it", () => {
  expect(seoReviewTargetId.finding({ id: "finding" })).toBe("finding");
  expect(seoReviewTargetId.planStep(3)).toBe("3");
  expect(seoReviewTargetId.pageSpeed("https://example.com/", "mobile")).toBe(
    JSON.stringify(["https://example.com/", "mobile"]),
  );
  expect(
    seoReviewTargetId.discoveryAction("https://example.com/a", "Fix it"),
  ).toBe(JSON.stringify(["https://example.com/a", "Fix it"]));
  expect(seoReviewTargetId.propertySuggestion("https://example.com/a")).toBe(
    "https://example.com/a",
  );
  expect(seoReviewTargetId.siteTarget("https://example.com/b")).toBe(
    "https://example.com/b",
  );
  // A listing page on its own; every other strategy action as a whole.
  expect(seoReviewTargetId.strategyAction(2, "https://lists.example/b")).toBe(
    JSON.stringify([2, "https://lists.example/b"]),
  );
  expect(seoReviewTargetId.strategyAction(2)).toBe("2");
  expect(seoReviewTargetId.strategyAction(2, null)).toBe("2");
});

it("finds a dismissal by kind, check and target, and only there", () => {
  const target: SeoReviewTarget = {
    kind: "finding",
    observationId: "check-1",
    targetId: "f1",
  };
  const dismissed = seoReviewDismissals({
    reviewDismissals: [target],
  });
  expect(dismissed.has(target)).toBe(true);
  expect(dismissed.count).toBe(1);
  // The same finding of a later check, or the same id of another kind, is another item.
  expect(dismissed.has({ ...target, observationId: "check-2" })).toBe(false);
  expect(dismissed.has({ ...target, kind: "plan_step" })).toBe(false);
  expect(dismissed.has({ ...target, targetId: "f2" })).toBe(false);
  // A workspace read before dismissals, or with none, hides nothing.
  expect(seoReviewDismissals({}).has(target)).toBe(false);
  expect(seoReviewDismissals({ reviewDismissals: [] }).count).toBe(0);
  expect(seoReviewKey(target)).toBe(
    JSON.stringify(["finding", "check-1", "f1"]),
  );
});

it("keeps a named audit scope when a page filter remains in the URL", () => {
  const dates = { from: "2026-10-01", to: "2026-10-31" };
  expect(seoReviewView({ id: "audit-scope", ...dates }, "page")).toEqual({
    scopeId: "audit-scope",
    pageId: undefined,
    ...dates,
  });
  expect(seoReviewView({ id: null, ...dates }, "page")).toEqual({
    scopeId: undefined,
    pageId: "page",
    ...dates,
  });
});
