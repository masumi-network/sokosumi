import { describe, expect, it } from "vitest";
import {
  seoAnalyticsPropertyMatch,
  seoAuditAnalytics,
  seoAuditAnalyticsSettled,
  seoAuditSites,
} from "./seo-audit-analytics-model";

const named = (...names: string[]) =>
  names.map((name, index) => ({ id: `properties/${index + 1}`, name }));
const match = (host: string, ...names: string[]) => {
  const properties = named(...names);
  const id = seoAnalyticsPropertyMatch(properties, host);
  return properties.find((property) => property.id === id)?.name ?? "";
};

describe("seoAnalyticsPropertyMatch", () => {
  it.each([
    [
      "the brand beside its staging copy",
      "talesofus.ai",
      ["talesofus-staging", "talesofus"],
      "talesofus",
    ],
    [
      "a brand written as words",
      "talesofus.ai",
      ["Tales of Us", "Other"],
      "Tales of Us",
    ],
    [
      "a brand marked as production",
      "talesofus.ai",
      ["Talesofus - GA4 (prod)"],
      "Talesofus - GA4 (prod)",
    ],
    [
      "the exact host before the brand",
      "example.com",
      ["example", "www.example.com - GA4"],
      "www.example.com - GA4",
    ],
    [
      "the exact host of a subdomain",
      "blog.example.com",
      ["example.com", "blog.example.com"],
      "blog.example.com",
    ],
    ["a country domain", "example.co.uk", ["Example"], "Example"],
    [
      "a host that holds an environment word",
      "web.dev",
      ["web.dev", "other"],
      "web.dev",
    ],
  ])("finds %s", (_, host, names, expected) => {
    expect(match(host, ...names)).toBe(expected);
  });

  it.each([
    ["a single unrelated property", "talesofus.ai", ["Bakery"]],
    ["a single copy of the site", "talesofus.ai", ["talesofus-staging"]],
    ["a sandbox that names the host", "example.com", ["example.com (Sandbox)"]],
    ["a test host", "example.com", ["test.example.com"]],
    ["a longer host", "example.com", ["myexample.com", "example.com.au"]],
    ["the brand on another domain", "example.com", ["example.org"]],
    [
      "two properties of the host",
      "example.com",
      ["example.com", "example.com app"],
    ],
    ["two properties of the brand", "example.com", ["Example", "example"]],
    [
      "a brand that a second product shares",
      "example.com",
      ["Example", "Example Shop"],
    ],
    ["the brand for a subdomain", "blog.example.com", ["Example"]],
    ["nothing without a host", "", ["Example"]],
  ])("does not guess: %s", (_, host, names) => {
    expect(match(host, ...names)).toBe("");
  });
});

describe("seoAuditAnalytics", () => {
  const base = {
    sites: ["example.com"],
    connection: "connected",
    list: { status: "available", properties: named("Example", "Bakery") },
    savedId: undefined,
    choice: null,
  };

  it("keeps the saved property while the account lists it, and drops it after that", () => {
    expect(
      seoAuditAnalytics({ ...base, savedId: "properties/2" }),
    ).toMatchObject({
      propertyId: "properties/2",
      source: "saved",
    });
    expect(
      seoAuditAnalytics({ ...base, savedId: "properties/9" }),
    ).toMatchObject({
      propertyId: "properties/1",
      source: "matched",
    });
  });

  it("asks when the list was cut short: a match there may not be the only one", () => {
    const state = seoAuditAnalytics({
      ...base,
      list: { ...base.list, status: "partial" },
    });
    expect(state).toMatchObject({ propertyId: "", source: "open" });
    expect(seoAuditAnalyticsSettled(state)).toBe(false);
  });

  it("never picks one property for several sites", () => {
    expect(
      seoAuditAnalytics({
        ...base,
        sites: ["example.com", "other.com"],
        savedId: "properties/1",
      }),
    ).toEqual({ status: "excluded", reason: "sites" });
  });

  it("waits for an explicit decision when a connected account cannot be read", () => {
    for (const change of [
      { connection: "failed" },
      { connection: "needs_reconnect" },
      { list: null },
      { list: { status: "unavailable", properties: [] } },
      { list: { status: "available", properties: [] } },
    ]) {
      const state = seoAuditAnalytics({ ...base, ...change });
      expect(state.status).toBe("failed");
      expect(seoAuditAnalyticsSettled(state)).toBe(false);
      expect(
        seoAuditAnalyticsSettled(
          seoAuditAnalytics({
            ...base,
            ...change,
            choice: { kind: "without" },
          }),
        ),
      ).toBe(true);
    }
  });

  it("counts www. and the bare domain as one site", () => {
    const pages = [
      { id: "a", url: "https://www.example.com/a" },
      { id: "b", url: "https://example.com/b" },
      { id: "c", url: "https://other.com/" },
    ];
    expect(seoAuditSites(pages, ["a", "b"])).toEqual(["example.com"]);
    expect(seoAuditSites(pages, ["a", "c"])).toHaveLength(2);
  });
});
