import { describe, expect, it } from "vitest";
import { groundedFeedCopy } from "./cmo-feed-copy";

describe("groundedFeedCopy", () => {
  const draft = "Standard delivery costs €12.50. Collection is free.";
  const comparison = {
    kind: "comparison" as const,
    kicker: "Order options",
    takeaway: "Collect your order to skip the delivery charge.",
    items: [
      { label: "Delivery", text: "Pay €12.50" },
      { label: "Collection", text: "Free" },
    ],
  };

  it("rechecks the amount and currency against the current caption", () => {
    expect(groundedFeedCopy(comparison, draft)).toEqual(comparison);
    for (const updated of [
      "Delivery costs €12.",
      "Delivery costs $12.50.",
      null,
    ]) {
      expect(groundedFeedCopy(comparison, updated)).toBeUndefined();
    }
  });

  it("requires the exact stat and its units, even when the number matches", () => {
    const stat = {
      ...comparison,
      kind: "stat" as const,
      items: [{ label: "14 days", text: "until renewal" }],
    };
    expect(groundedFeedCopy(stat, "You have 14 weeks.")).toBeUndefined();
  });

  it("keeps prose-based steps and insights, dropping incomplete or oversized copy", () => {
    const steps = { ...comparison, kind: "steps" as const };
    const insight = { ...comparison, kind: "insight" as const, items: [] };
    expect(groundedFeedCopy(steps, draft)).toEqual(steps);
    expect(groundedFeedCopy(insight, draft)).toEqual(insight);
    for (const copy of [
      { ...steps, items: steps.items.slice(0, 1) },
      { ...comparison, items: [] },
      { ...insight, takeaway: "x".repeat(105) },
      { ...insight, kicker: "Save 10%" },
    ]) {
      expect(groundedFeedCopy(copy, draft)).toBeUndefined();
    }
  });
});
