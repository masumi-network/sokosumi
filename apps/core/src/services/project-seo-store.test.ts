import { describe, expect, it } from "vitest";
import { normalizeSeoUrl } from "./project-seo-store";

describe("normalizeSeoUrl", () => {
  it("returns the same address from its cache and refuses a bad one every time", () => {
    const first = normalizeSeoUrl("https://Example.test/page#top");
    expect(first).toBe("https://example.test/page");
    expect(normalizeSeoUrl("https://Example.test/page#top")).toBe(first);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(() =>
        normalizeSeoUrl("https://user:secret@example.test/"),
      ).toThrow("Use a public page URL without credentials");
      expect(() => normalizeSeoUrl("ftp://example.test/")).toThrow();
      expect(() => normalizeSeoUrl("not a url")).toThrow();
    }
  });
});
