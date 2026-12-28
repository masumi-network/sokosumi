import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeSeoUrl } from "./project-seo-store";

/** Counts parses through the global URL constructor the normalizer uses. */
function countUrlParses() {
  const counter = { parses: 0 };
  vi.stubGlobal(
    "URL",
    class extends URL {
      constructor(...args: ConstructorParameters<typeof URL>) {
        super(...args);
        counter.parses++;
      }
    },
  );
  return counter;
}

describe("normalizeSeoUrl", () => {
  afterEach(() => vi.unstubAllGlobals());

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

  it("parses a cached address once and again after the cache empties at 10,000 entries", () => {
    const counter = countUrlParses();
    const url = "https://example.test/evicted#top";
    expect(normalizeSeoUrl(url)).toBe("https://example.test/evicted");
    const afterFirst = counter.parses;
    expect(normalizeSeoUrl(url)).toBe("https://example.test/evicted");
    expect(counter.parses).toBe(afterFirst);
    // Enough new addresses to fill the cache whatever earlier tests left in it.
    for (let index = 0; index < 10_000; index++)
      normalizeSeoUrl(`https://example.test/filler-${index}`);
    const afterFill = counter.parses;
    expect(normalizeSeoUrl(url)).toBe("https://example.test/evicted");
    expect(counter.parses).toBe(afterFill + 1);
  });
});
