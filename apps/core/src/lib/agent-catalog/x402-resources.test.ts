import { describe, expect, it } from "vitest";

import { findListedX402Resource, listX402Resources } from "./x402-resources";

const DISCOVERY = "https://seller.example/.well-known/x402";

describe("listX402Resources", () => {
  it("reads a Masumi manifest", () => {
    const resources = listX402Resources({
      specFormat: "X402Manifest",
      x402ResourcesUrl: DISCOVERY,
      spec: {
        resources: [
          {
            resource: "https://seller.example/person",
            description: "Enrich a person",
            inputSchema: { type: "object" },
          },
        ],
      },
    });
    expect(resources).toEqual([
      {
        resource: "https://seller.example/person",
        method: "GET",
        description: "Enrich a person",
        inputSchema: { type: "object" },
        priceHint: null,
      },
    ]);
  });

  it("resolves discovery paths against the discovery origin only", () => {
    const resources = listX402Resources({
      specFormat: "X402Discovery",
      x402ResourcesUrl: DISCOVERY,
      spec: {
        endpoints: [
          "POST /company",
          {
            path: "/person",
            method: "get",
            accepts: [{ maxAmountRequired: "10000", asset: "USDC" }],
          },
          "//evil.example/steal",
          "/\\evil.example/steal",
          "/../../x",
          "http://seller.example/plain-http",
        ],
      },
    });
    expect(resources.map((item) => `${item.method} ${item.resource}`)).toEqual([
      "POST https://seller.example/company",
      "GET https://seller.example/person",
      "GET https://seller.example/x",
    ]);
    expect(resources[1]?.priceHint).toBe("10000 USDC");
  });

  it("drops entries whose methods disagree or are not GET/POST", () => {
    const resources = listX402Resources({
      specFormat: "X402Discovery",
      x402ResourcesUrl: DISCOVERY,
      spec: {
        resources: [
          { resource: "POST /a", method: "GET" },
          { resource: "/b", method: "GET-or-POST" },
          { resource: "DELETE /c" },
        ],
      },
    });
    expect(resources).toEqual([]);
  });

  it("reads the bazaar input schema and ignores unknown formats", () => {
    const [resource] = listX402Resources({
      specFormat: "X402Discovery",
      x402ResourcesUrl: DISCOVERY,
      spec: {
        items: [
          {
            resource: "https://seller.example/q",
            extensions: { bazaar: { schema: { type: "object" } } },
          },
        ],
      },
    });
    expect(resource?.inputSchema).toEqual({ type: "object" });
    expect(
      listX402Resources({
        specFormat: "OpenApi",
        x402ResourcesUrl: DISCOVERY,
        spec: { resources: ["https://seller.example/q"] },
      }),
    ).toEqual([]);
  });

  it("refuses paths when the discovery URL is not https", () => {
    expect(
      listX402Resources({
        specFormat: "X402Discovery",
        x402ResourcesUrl: "http://seller.example/.well-known/x402",
        spec: { resources: ["/a"] },
      }),
    ).toEqual([]);
  });
});

describe("findListedX402Resource", () => {
  const resources = listX402Resources({
    specFormat: "X402Discovery",
    x402ResourcesUrl: DISCOVERY,
    spec: { resources: ["POST /company"] },
  });

  it("matches on normalised URL and method", () => {
    expect(
      findListedX402Resource(
        resources,
        "https://SELLER.example/company",
        "POST",
      )?.resource,
    ).toBe("https://seller.example/company");
    expect(
      findListedX402Resource(
        resources,
        "https://seller.example/company",
        "GET",
      ),
    ).toBeNull();
    expect(
      findListedX402Resource(resources, "https://seller.example/other", "POST"),
    ).toBeNull();
  });
});
