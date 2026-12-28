import { describe, expect, it } from "vitest";
import { formatUsdcAmount, parseX402Request } from "./x402-request-summary";

const input = (x402: object, request: object = {}) =>
  JSON.stringify({
    request: {
      resource: "https://api.twitterapi.io/x402/twitter/user/last_tweets",
      method: "get",
      query: { userName: "mrosberghaus" },
      body: null,
      ...request,
    },
    x402,
  });

describe("parseX402Request", () => {
  it("formats USDC on Base", () => {
    const s = parseX402Request(
      input({
        payTo: "0xabc",
        amount: "3000",
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        network: "eip155:8453",
      }),
    );
    expect(s?.endpoint).toBe("GET /x402/twitter/user/last_tweets");
    expect(s?.query).toEqual([{ key: "userName", value: "mrosberghaus" }]);
    expect(s?.body).toBeNull();
    expect(s?.paid).toEqual({ kind: "usdc-base", amount: "0.003" });
  });

  it("falls back to raw amount for other assets", () => {
    const s = parseX402Request(
      input(
        {
          payTo: "0x1",
          amount: "5",
          asset: "0x1234567890abcdef1234",
          network: "eip155:1",
        },
        { body: { a: 1 } },
      ),
    );
    expect(s?.paid).toEqual({
      kind: "raw",
      amount: "5",
      asset: "0x1234...1234",
    });
    expect(s?.body).toBe('{"a":1}');
  });

  it("accepts a numeric amount", () => {
    const s = parseX402Request(
      input({
        amount: 3000,
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        network: "eip155:8453",
      }),
    );
    expect(s?.paid).toEqual({ kind: "usdc-base", amount: "0.003" });
  });

  it("returns null for other shapes", () => {
    expect(parseX402Request(null)).toBeNull();
    expect(parseX402Request('{"q":"x"}')).toBeNull();
    expect(parseX402Request("nope")).toBeNull();
  });
});

describe("formatUsdcAmount", () => {
  it("handles whole, small and invalid amounts", () => {
    expect(formatUsdcAmount("1000000")).toBe("1.00");
    expect(formatUsdcAmount("1")).toBe("0.000001");
    expect(formatUsdcAmount("1500000")).toBe("1.50");
    expect(formatUsdcAmount("-1")).toBeNull();
  });
});
