import { describe, expect, it } from "vitest";
import fixture from "@/test-fixtures/seo-impact-verdict.json";

import {
  auditSeeds,
  brandClicksOf,
  cmoImpactOf,
  cmoSeoNext,
} from "./cmo-seo-briefing";

const audit = (brandTerms?: string[]) =>
  ({
    id: "a",
    observedAt: new Date(),
    payload: { strategy: brandTerms && { brandTerms } },
  }) as unknown as Parameters<typeof brandClicksOf>[0];

const row = (state: string, verdict: unknown = null) => ({
  state,
  verdict,
  changedAt: new Date("2026-11-01T10:00:00Z"),
  windowStart: new Date("2026-11-02T00:00:00Z"),
  windowEnd: null,
});

describe("brandClicksOf", () => {
  const rows = [
    { query: "acme shoes", clicks: 30 },
    { query: "red running shoes", clicks: 12 },
    { query: "Acme", clicks: 8 },
  ];

  it("splits clicks by whether the search names the brand", () => {
    expect(brandClicksOf(audit(["acme"]), rows)).toEqual({
      brand: 38,
      other: 12,
    });
  });

  it("says nothing without brand terms or without a click", () => {
    expect(brandClicksOf(audit(), rows)).toBeUndefined();
    expect(brandClicksOf(audit([]), rows)).toBeUndefined();
    expect(brandClicksOf(null, rows)).toBeUndefined();
    expect(
      brandClicksOf(audit(["acme"]), [{ query: "acme", clicks: 0 }]),
    ).toBeUndefined();
  });
});

describe("cmoImpactOf", () => {
  it("gives the page's own clicks as 28 days before and after", () => {
    // 3315 clicks in 84 days before, 1633 in the 28 days after.
    expect(cmoImpactOf(row("measured", fixture.result))).toMatchObject({
      clicksBefore: 1105,
      clicksAfter: 1633,
    });
  });

  const tested = (verdict: string, direction?: string) => ({
    schema: "sokosumi.seo-impact/1",
    impactId: "7f1f0a0e-3c56-4d1b-9a55-0d5f6a2b9c11",
    pageUrl: "https://acme.test/",
    property: "sc-domain:acme.test",
    changedAt: "2026-11-01T10:00:00Z",
    changeSource: "cuso_done",
    observedAt: "2026-12-01T10:00:00Z",
    windowCrawl: "2026-11-02T10:00:00Z",
    state: "tested",
    verdict: { verdict, direction },
    comparison: null,
    retryAfter: null,
  });
  const stateOf = (state: string, verdict: unknown = null) =>
    cmoImpactOf(row(state, verdict)).state;

  it("reads the worker's verdict of a measured change", () => {
    expect(
      cmoImpactOf(row("measured", tested("effect detected", "up"))),
    ).toEqual({
      state: "up",
      changedAt: "2026-11-01T10:00:00.000Z",
      windowStart: "2026-11-02",
      windowEnd: null,
    });
    expect(stateOf("measured", tested("effect detected", "down"))).toBe("down");
    expect(stateOf("measured", tested("no effect detected"))).toBe("no_effect");
    expect(stateOf("measured", tested("not measurable"))).toBe(
      "not_measurable",
    );
  });

  it("does not call an effect with no direction a win", () => {
    expect(stateOf("measured", tested("effect detected"))).toBe(
      "not_measurable",
    );
  });

  it("does not trust a verdict on a row that is not measured", () => {
    expect(stateOf("waiting_window", tested("effect detected", "up"))).toBe(
      "waiting",
    );
  });

  it("keeps waiting states waiting and unreadable results not measurable", () => {
    for (const state of ["waiting_crawl", "ready", "waiting_retry"])
      expect(stateOf(state)).toBe("waiting");
    expect(stateOf("not_measurable")).toBe("not_measurable");
    expect(stateOf("measured", "garbage")).toBe("not_measurable");
  });
});

describe("auditSeeds", () => {
  const pageUrl = "https://acme.test/shoes";
  const action = (over: object) => ({
    id: "1",
    pageUrl,
    findingIds: [],
    title: "Shorten the title",
    why: "It is cut off in Google.",
    effort: "low",
    expectedEffect: "More people click.",
    edit: null,
    ...over,
  });
  const seeds = (actions: object[], strategyActions: object[] = []) =>
    auditSeeds("p", {
      id: "obs",
      observedAt: new Date("2026-12-01T00:00:00Z"),
      payload: {
        findings: [
          { id: "0:f1", rowId: "title-length", pageUrl, title: "Long" },
        ],
        actions,
        strategy: { actions: strategyActions },
      },
    } as unknown as Parameters<typeof auditSeeds>[1]);

  it("makes a fix for a failed check a page change with the audit's rank", () => {
    const [seed] = seeds([
      action({
        findingIds: ["0:f1"],
        siteRank: 2,
        edit: { target: "title", before: "Old", after: "New" },
      }),
    ]);
    expect(seed).toMatchObject({
      kind: "page_change",
      key: "audit:https://acme.test/shoes:title-length",
      newText: "New",
      body: 'Change the title from "Old".',
      rank: 2,
    });
  });

  it("makes an action with no failed check, and a strategy action, an idea", () => {
    const made = seeds(
      [action({ priority: "high" })],
      [
        {
          kind: "promotion",
          title: "Get listed on Shoe Hub",
          why: "Buyers compare there.",
          expectedEffect: "Visits from the list.",
          effort: "low",
          limit: null,
          place: { name: "Shoe Hub", url: "https://hub.test/", form: "list" },
          draft: "Acme makes running shoes.",
        },
      ],
    );
    expect(made.map((seed) => [seed.kind, seed.rank])).toEqual([
      ["idea", 10],
      ["idea", 25],
    ]);
    expect(made[0]?.key).toMatch(/^audit:idea:[0-9a-f]{16}$/);
    expect(made[1]).toMatchObject({
      pageUrl: "https://hub.test/",
      draft: "Acme makes running shoes.",
    });
    expect(made[0]?.key).not.toBe(made[1]?.key);
  });

  it("keeps the same idea's key from one audit to the next", () => {
    expect(seeds([action({})])[0]?.key).toBe(
      seeds([action({ id: "7" })])[0]?.key,
    );
  });
});

describe("cmoSeoNext", () => {
  const row = (id: string, over: object = {}) => ({
    id,
    key: id,
    kind: "page_change",
    status: "open",
    newText: "text",
    ...over,
  });

  it("puts the audit's first rank in the lead and skips what is not open", () => {
    const rows = [row("a"), row("done", { status: "done" }), row("b")];
    expect(
      cmoSeoNext(
        rows,
        new Map([
          ["b", 1],
          ["done", 1],
        ]),
      ),
    ).toEqual(["b", "a"]);
  });

  it("gives the third place to something other than a text change", () => {
    const rows = [
      row("t1"),
      row("t2"),
      row("t3"),
      row("idea", { kind: "idea", newText: null }),
    ];
    const ranks = new Map([
      ["t1", 1],
      ["t2", 2],
      ["t3", 3],
      ["idea", 25],
    ]);
    expect(cmoSeoNext(rows, ranks)).toEqual(["t1", "t2", "idea"]);
  });

  it("fills up with text changes when nothing else is open", () => {
    expect(
      cmoSeoNext([row("t1"), row("t2"), row("t3"), row("t4")], new Map()),
    ).toEqual(["t1", "t2", "t3"]);
  });
});
