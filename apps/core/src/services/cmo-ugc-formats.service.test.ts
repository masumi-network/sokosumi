import * as Sentry from "@sentry/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import {
  formatUgcGuidance,
  inferUgcAnalogBrands,
  resetUgcFormatsAuthStateForTests,
  resolveUgcFormatForPiece,
  searchLiveUgcFormatsMcp,
  UGC_FORMAT_CATALOG,
} from "./cmo-ugc-formats.service";

vi.mock("@sentry/node", () => ({
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

describe("cmo-ugc-formats.service", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(Sentry.captureMessage).mockClear();
    resetUgcFormatsAuthStateForTests();
  });

  it("picks character-led formats when a Brand Cast character is assigned and rotates away from recent formats", async () => {
    const first = await resolveUgcFormatForPiece({
      brief: "Walkthrough showing how founders preview a week of drafts",
      hasCharacter: true,
      hasWebsiteVideo: true,
      mcpToken: "",
    });
    expect(first.id).toBe("hook_demo_showcase");
    expect(first.usesCharacter).toBe(true);

    const rotated = await resolveUgcFormatForPiece({
      brief: "Walkthrough showing how founders preview a week of drafts",
      hasCharacter: true,
      hasWebsiteVideo: true,
      recentFormatIds: [first.id],
      mcpToken: "",
    });
    expect(rotated.id).not.toBe(first.id);
    expect(formatUgcGuidance(rotated)).toContain("UGC FORMAT BLUEPRINT");
  });

  it("picks non-character moving B-roll format when no character is assigned", async () => {
    const fmt = await resolveUgcFormatForPiece({
      brief: "Three reasons teams switch away from agencies",
      hasCharacter: false,
      hasWebsiteVideo: false,
      mcpToken: "",
    });
    expect(fmt.usesCharacter).toBe(false);
    expect(fmt.id).toBe("voiceover_broll_listicle");
    expect(UGC_FORMAT_CATALOG.length).toBeGreaterThanOrEqual(4);
    expect(inferUgcAnalogBrands("NFT minting drop studio")).toContain(
      "Whatnot",
    );
  });

  it("alerts Sentry once when ugcformats.com MCP returns 401 and refresh is unavailable", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    const first = await searchLiveUgcFormatsMcp({
      brands: ["Canva"],
      token: "expired-token",
    });
    const second = await searchLiveUgcFormatsMcp({
      brands: ["Canva"],
      token: "expired-token",
    });

    expect(first).toEqual([]);
    expect(second).toEqual([]);
    expectCoreLog("warn", "UGC Formats MCP OAuth token expired");
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect(Sentry.captureMessage).toHaveBeenCalledWith(
      expect.stringContaining("UGC Formats MCP OAuth token expired"),
      expect.objectContaining({
        level: "warning",
        tags: expect.objectContaining({ integration: "ugc-formats-mcp" }),
      }),
    );
  });
});
