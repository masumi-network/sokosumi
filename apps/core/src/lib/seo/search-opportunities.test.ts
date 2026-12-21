import { describe, expect, it } from "vitest";

import {
  SEO_OPPORTUNITY_LIMIT,
  SEO_OPPORTUNITY_RULES,
  searchOpportunities,
} from "./search-opportunities";

const source = (rows: Array<Record<string, number | string>>) => ({
  propertyId: "sc-domain:example.test",
  from: "2026-10-09",
  to: "2026-11-05",
  rows: rows.map((row) => ({
    query: "battery health",
    pageUrl: "https://www.example.test/",
    clicks: 0,
    impressions: 10,
    ctr: 0,
    averagePosition: 8,
    ...row,
  })) as Parameters<typeof searchOpportunities>[0]["rows"],
});

describe("search opportunities", () => {
  it("fires snippet review at the named bounds and not past them", () => {
    const rule = SEO_OPPORTUNITY_RULES.snippetReview;
    const [hit] = searchOpportunities(
      source([
        {
          averagePosition: rule.maxAveragePosition,
          impressions: rule.minImpressions,
          ctr: rule.maxCtr,
        },
      ]),
    );
    expect(hit.evidence.at(-1)).toBe(`Heuristic: ${rule.name}`);
    expect(hit.kind).toBe("opportunity");
    expect(hit.why).toContain("not a confirmed problem");
    expect(
      searchOpportunities(
        source([
          {
            averagePosition: rule.maxAveragePosition,
            impressions: rule.minImpressions,
            ctr: rule.maxCtr + 0.001,
          },
        ]),
      )[0]?.evidence.at(-1),
    ).not.toBe(`Heuristic: ${rule.name}`);
  });

  it("fires striking distance only inside its average-position band", () => {
    const rule = SEO_OPPORTUNITY_RULES.strikingDistance;
    const ids = (averagePosition: number) =>
      searchOpportunities(source([{ averagePosition, ctr: 0.5 }])).map((row) =>
        row.evidence.at(-1),
      );
    const hit = `Heuristic: ${rule.name}`;
    expect(ids(rule.minAveragePosition)).toEqual([hit]);
    expect(ids(rule.maxAveragePosition)).toEqual([hit]);
    expect(ids(rule.maxAveragePosition + 0.1)).toEqual([]);
    expect(ids(rule.minAveragePosition - 0.1)).toEqual([]);
  });

  it("ignores rows below the impression floor", () => {
    expect(
      searchOpportunities(
        source([
          {
            impressions:
              SEO_OPPORTUNITY_RULES.strikingDistance.minImpressions - 1,
          },
        ]),
      ),
    ).toEqual([]);
  });

  it("gives stable IDs across syncs and caps the list", () => {
    const first = searchOpportunities(source([{}]))[0].id;
    expect(
      searchOpportunities({
        ...source([{}]),
        from: "2026-11-01",
        to: "2026-11-30",
      })[0].id,
    ).toBe(first);
    const many = source(
      Array.from({ length: SEO_OPPORTUNITY_LIMIT + 5 }, (_, i) => ({
        query: `q${i}`,
      })),
    );
    expect(searchOpportunities(many)).toHaveLength(SEO_OPPORTUNITY_LIMIT);
  });

  it("keeps one ID when the same query and page move to another rule", () => {
    const snippet = searchOpportunities(
      source([{ averagePosition: 4.5, ctr: 0.01 }]),
    )[0];
    const striking = searchOpportunities(
      source([{ averagePosition: 4.5, ctr: 0.03 }]),
    )[0];
    expect(snippet.title).not.toBe(striking.title);
    expect(snippet.id).toBe(striking.id);
  });
});

it("prioritises comparison over pricing and reviews without suggesting navigation or own-brand pricing", () => {
  const input = source([
    { query: "rival.example" },
    { query: "rival" },
    { query: "Rival login" },
    { query: "example pricing" },
    { query: "Rival pricing", impressions: 100 },
    { query: "Rival reviews", impressions: 300 },
    { query: "Rival vs Example", impressions: 6 },
    ...Array.from({ length: 10 }, (_, n) => ({
      query: `battery ${n}`,
      impressions: 500,
    })),
  ]);
  const actions = searchOpportunities(input);
  expect(actions.slice(0, 3).map((a) => a.title)).toEqual([
    'Plan a side-by-side comparison for "Rival vs Example"',
    'Review pricing information for "Rival pricing"',
    'Consider a hands-on review for "Rival reviews"',
  ]);
  expect(
    searchOpportunities({ ...input, rows: input.rows.slice(0, 4) }),
  ).toEqual([]);
  expect(actions[0].why).toContain("6 impressions");
});
