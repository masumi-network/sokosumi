import { describe, expect, it } from "vitest";

import { toSafeImageUrl } from "./agent-registry-badges";

describe("toSafeImageUrl", () => {
  it("keeps absolute http(s) URLs and resolves IPFS values", () => {
    expect(toSafeImageUrl("https://cdn.example/a.png")).toBe(
      "https://cdn.example/a.png",
    );
    expect(toSafeImageUrl("ipfs://QmAbc")).toMatch(/^https:\/\/.+QmAbc$/);
    expect(toSafeImageUrl("bafyAbc")).toMatch(/^https:\/\/.+bafyAbc$/);
  });

  // Each of these would otherwise reach <img src> and fire a same-origin
  // request with the admin's cookies, or render untrusted inline content.
  it.each([
    "/api/admin/users",
    "h",
    "ht",
    "javascript:alert(1)",
    "data:image/svg+xml,<svg/>",
    "",
    null,
    undefined,
  ])("rejects %s", (value) => {
    expect(toSafeImageUrl(value)).toBeUndefined();
  });
});
