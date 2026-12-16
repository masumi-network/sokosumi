import { expect, it } from "vitest";
import { seoFullAuditCostDetailSchema as schema } from "./seo-audit-price.schema";

it("keeps historical receipts and accepts only bounded step evidence", () => {
  const receipt = { version: 1, models: [], dataForSeo: [], steps: [] };
  const span = {
    step: "business.renderPrices",
    startMs: 89000,
    endMs: 174000,
    input: { urls: ["https://example.com/pricing"] },
    results: { amounts: ["$1299.99"], pages: 1 },
  };
  const withSpan = (row: unknown) => ({
    ...receipt,
    timeline: { spans: [row], omitted: 0 },
  });
  expect(schema.parse(receipt)).toEqual(receipt);
  expect(schema.parse(withSpan(span))).toEqual(withSpan(span));
  for (const change of [
    { input: { urls: ["https://example.com/\u0000"] } },
    { input: { urls: ["https://example.com/\ud800"] } },
    { endMs: 1 },
    { input: { prompt: "private" } },
    { results: { urls: ["https://example.com/?token=hidden"] } },
    { outputTokens: -1 },
  ]) {
    expect(schema.safeParse(withSpan({ ...span, ...change })).success).toBe(
      false,
    );
  }
});
