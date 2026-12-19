import { describe, expect, it } from "vitest";

import { brandClicksOf, cmoImpactOf } from "./cmo-seo-briefing";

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
