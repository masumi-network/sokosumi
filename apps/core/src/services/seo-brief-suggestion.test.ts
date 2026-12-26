import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import { suggestSeoPageAction } from "./seo-brief-suggestion";

const { evaluator } = vi.hoisted(() => ({ evaluator: vi.fn() }));
vi.mock("ai", () => ({
  experimental_evaluate: evaluator,
  gateway: { evaluationModel: vi.fn() },
}));

describe("first audit page action", () => {
  beforeEach(() => {
    evaluator.mockReset();
  });
  it("sends only the public route cue and shares a pending read across unrelated URLs with that cue", async () => {
    evaluator.mockResolvedValueOnce({
      answers: { action: { choice: "buy", probabilities: { buy: 0.98 } } },
    });
    const urls = [
      "https://secret-one.test/en/pricing/owner-name?secret=unpublished#private",
      "https://secret-two.test/pricing/different-owner",
    ];
    expect(await Promise.all(urls.map(suggestSeoPageAction))).toEqual([
      "buy",
      "buy",
    ]);
    expect(evaluator).toHaveBeenCalledTimes(1);
    expect(evaluator.mock.calls[0]?.[0].state).toBe("pricing");
  });

  it("keeps ambiguous homepages, private path suffixes and query parameter guesses out of the model", async () => {
    for (const url of [
      "https://shop.test/?action=buy",
      "https://shop.test/de",
      "https://shop.test/account/name/pricing",
      "https://shop.test/some-order-number?read",
    ])
      expect(await suggestSeoPageAction(url)).toBeNull();
    expect(evaluator).not.toHaveBeenCalled();
  });

  it("leaves the decision manual when the provider fails or returns an uncertain choice", async () => {
    expectCoreLog("warn", "The SEO setup suggestion was unavailable.");
    evaluator.mockRejectedValueOnce(new Error("provider timeout"));
    expect(
      await suggestSeoPageAction("https://example.test/docs/getting-started"),
    ).toBeNull();
    evaluator.mockResolvedValueOnce({
      answers: {
        action: { choice: "read", probabilities: { read: 0.51, unsure: 0.49 } },
      },
    });
    expect(await suggestSeoPageAction("https://example.test/help")).toBeNull();
  });
  it("requires a probability reported by the judge before suggesting an action", async () => {
    evaluator.mockResolvedValueOnce({
      answers: { action: { choice: "subscribe" } },
    });
    expect(
      await suggestSeoPageAction("https://example.test/newsletter"),
    ).toBeNull();
  });
});

it("requires a confident market decision and never sends audience text to the judge", async () => {
  const { suggestRankingMarkets } = await import("./seo-brief-suggestion");
  const page = {
    action: "buy" as const,
    locales: ["de-DE", "fr"],
    primaryLocale: "de-DE",
    shippingCountries: ["AT", "FR"],
    audience: "private",
  };
  evaluator.mockResolvedValueOnce({
    answers: { AT: { probability: 0.93 }, FR: { probability: 0.63 } },
  });
  const before = evaluator.mock.calls.length;
  const [first, second] = await Promise.all([
    suggestRankingMarkets(page),
    suggestRankingMarkets({ ...page, audience: "other" }),
  ]);
  expect(evaluator.mock.calls.length - before).toBe(1);
  expect(second).toEqual(first);
  expect(first).toEqual([
    { countryCode: "AT", languageCode: "de", reason: "shipping" },
  ]);
  expect(evaluator.mock.calls.at(-1)?.[0].state).not.toContain("private");
  evaluator.mockRejectedValueOnce(new Error("timeout"));
  expect(
    await suggestRankingMarkets({ ...page, shippingCountries: ["FR"] }),
  ).toEqual([]);
});

it("keeps country totals out of shared model requests and respects the commercial goal", async () => {
  const { suggestRankingMarkets } = await import("./seo-brief-suggestion");
  const input = {
    action: "buy" as const,
    locales: ["en", "de"],
    primaryLocale: "en",
    shippingCountries: ["DE"],
    marketOutcomes: {
      action: "buy" as const,
      propertyId: "private-property",
      from: "2026-01-01",
      to: "2026-01-31",
      countries: [{ countryCode: "DE", count: 1234 }],
    },
  };
  evaluator.mockResolvedValueOnce({ answers: { DE: { probability: 0.94 } } });
  expect(await suggestRankingMarkets(input, "newsletter")).toEqual([
    { countryCode: "DE", languageCode: "de", reason: "shipping" },
  ]);
  const state = evaluator.mock.calls.at(-1)?.[0].state;
  expect(JSON.parse(state)).toMatchObject({
    action: "buy",
    secondaryAction: "newsletter",
  });
  expect(state).not.toMatch(/1234|private-property/);
  expect(await suggestRankingMarkets({ ...input, role: "support" })).toEqual(
    [],
  );
});
