import { beforeEach, describe, expect, it, vi } from "vitest";

const { ssrfSafeFetch, readPageText } = vi.hoisted(() => ({
  ssrfSafeFetch: vi.fn(),
  readPageText: vi.fn(),
}));

vi.mock("@sokosumi/net", () => ({
  ssrfSafeFetch,
}));

vi.mock("@/lib/site-capture", () => ({
  withBrowser: async <T>(fn: (browser: unknown) => Promise<T>) => fn({}),
  readPageText,
}));

import { readSocialProfile } from "./social-profile";

describe("readSocialProfile truncation metadata", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks rendered X profiles as truncated when clipped at 3,000 chars", async () => {
    const longText = `18.3K followers 210 posts ${"A".repeat(3_500)}`;
    readPageText.mockResolvedValueOnce(longText);

    const clipped = await readSocialProfile("https://x.com/acme_hq");
    expect(clipped.readable).toBe(true);
    expect(clipped.text?.length).toBe(3_000);
    expect(clipped.truncated).toBe(true);

    readPageText.mockResolvedValueOnce("18.3K followers 210 posts Short bio.");
    const full = await readSocialProfile("https://x.com/acme_hq");
    expect(full.readable).toBe(true);
    expect(full.truncated).toBeUndefined();
  });

  it("marks YouTube profiles as truncated when more than 15 uploads are present", async () => {
    const makeHtml = (count: number) =>
      `"subscriberCountText":{"simpleText":"12K subscribers"}` +
      Array.from(
        { length: count },
        (_, index) =>
          `"title":{"content":"Video ${index + 1}"} "${index + 1} days ago"`,
      ).join(" ");

    ssrfSafeFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => makeHtml(18),
    });
    const clipped = await readSocialProfile("https://www.youtube.com/@acme");
    expect(clipped.readable).toBe(true);
    expect(clipped.recent).toHaveLength(15);
    expect(clipped.truncated).toBe(true);

    ssrfSafeFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => makeHtml(5),
    });
    const full = await readSocialProfile("https://www.youtube.com/@acme");
    expect(full.readable).toBe(true);
    expect(full.recent).toHaveLength(5);
    expect(full.truncated).toBeUndefined();
  });
});
