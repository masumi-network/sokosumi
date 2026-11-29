import type { SocialPostPlanning } from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";
import { clipText, placeholderText, postWritten } from "./cmo-post-plan";

function makePlanning(
  overrides: Partial<SocialPostPlanning> = {},
): SocialPostPlanning {
  return {
    id: "entry-1",
    title: "Northwind customer proof",
    format: "post",
    ...overrides,
  };
}

describe("placeholderText", () => {
  it("falls back to brief or title when claim, story, and hook are absent", () => {
    expect(
      placeholderText({ title: "Launch week", brief: "Why now" }, "x"),
    ).toBe("Why now");
    expect(placeholderText({ title: "Launch week" }, "x")).toBe("Launch week");
    expect(placeholderText({ title: "Launch week", brief: "   " }, "x")).toBe(
      "Launch week",
    );
  });

  it("includes concrete proof from claim, story, and hook alongside brief or title", () => {
    const withBrief = placeholderText(
      {
        title: "Customer story",
        brief: "Show enterprise reliability proof.",
        claim: "Northwind cut p95 latency 60% after migrating.",
        story:
          "Their 12-person platform team moved 40M monthly calls in 14 days.",
        hook: "40M monthly calls, 60% less latency.",
      },
      "linkedin",
    );
    expect(withBrief).toBe(
      [
        "Show enterprise reliability proof.",
        "Northwind cut p95 latency 60% after migrating.",
        "Their 12-person platform team moved 40M monthly calls in 14 days.",
        "40M monthly calls, 60% less latency.",
      ].join("\n\n"),
    );

    const withoutBrief = placeholderText(
      {
        title: "Week 3 proof post",
        claim: "Zero-downtime rollout for 40M monthly calls.",
        story: "Northwind shipped the migration in 14 days.",
      },
      "linkedin",
    );
    expect(withoutBrief).toBe(
      [
        "Week 3 proof post",
        "Zero-downtime rollout for 40M monthly calls.",
        "Northwind shipped the migration in 14 days.",
      ].join("\n\n"),
    );
  });

  it("deduplicates repeated or subsumed phrases without falsely dropping short words", () => {
    // Claim already contained in brief, hook duplicates brief with different spacing/case.
    expect(
      placeholderText(
        {
          title: "Launch",
          brief: "Northwind cut latency 60% in two weeks.",
          claim: "Northwind cut latency 60%",
          hook: "  northwind   cut latency 60% in two weeks. ",
          story: "Their team moved 40M calls.",
        },
        "linkedin",
      ),
    ).toBe(
      [
        "Northwind cut latency 60% in two weeks.",
        "Their team moved 40M calls.",
      ].join("\n\n"),
    );

    // Richer claim subsumes a bare title.
    expect(
      placeholderText(
        {
          title: "Northwind migration",
          claim: "Northwind migration cut p95 latency by 60%.",
        },
        "linkedin",
      ),
    ).toBe("Northwind migration cut p95 latency by 60%.");

    // Trailing sentence punctuation differences still deduplicate cleanly.
    expect(
      placeholderText(
        {
          title: "Launch",
          brief: "We cut latency 60%. Northwind proved it.",
          claim: "We cut latency 60%.",
          hook: "We cut latency 60%",
        },
        "linkedin",
      ),
    ).toBe("We cut latency 60%. Northwind proved it.");

    // Short 2-letter word ("AI") must not be dropped because it appears inside "claimed".
    expect(
      placeholderText(
        {
          title: "AI",
          claim: "Teams claimed 3x faster delivery.",
        },
        "linkedin",
      ),
    ).toBe(["AI", "Teams claimed 3x faster delivery."].join("\n\n"));
  });

  it("clips combined placeholder text to the provider limit via clipText", () => {
    const longBrief = "A".repeat(200);
    const longClaim = "B".repeat(120);
    const xResult = placeholderText(
      { title: "Title", brief: longBrief, claim: longClaim },
      "x",
    );
    expect(xResult).toHaveLength(280);
    expect(xResult).toBe(clipText(`${longBrief}\n\n${longClaim}`, "x"));

    const liResult = placeholderText(
      { title: "Title", brief: longBrief, claim: longClaim },
      "linkedin",
    );
    expect(liResult).toBe(`${longBrief}\n\n${longClaim}`);
  });
});

describe("postWritten", () => {
  it("treats both enriched placeholders and legacy brief/title placeholders as unwritten", () => {
    const planning = makePlanning({
      brief: "Share customer metrics.",
      claim: "Northwind cut latency 60%.",
      story: "40M monthly calls migrated in 14 days.",
      hook: "How Northwind cut latency 60%.",
    });

    const enriched = placeholderText(planning, "linkedin");
    expect(
      postWritten({ text: enriched, provider: "linkedin" }, planning),
    ).toBe(false);

    // Legacy draft written before claim/story/hook enrichment stays unwritten.
    expect(
      postWritten(
        { text: "Share customer metrics.", provider: "linkedin" },
        planning,
      ),
    ).toBe(false);

    // Real written post copy counts as written.
    expect(
      postWritten(
        {
          text: "Last month Northwind moved 40M API calls without a minute of downtime.",
          provider: "linkedin",
        },
        planning,
      ),
    ).toBe(true);
  });
});
