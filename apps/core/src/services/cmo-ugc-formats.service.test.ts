import * as Sentry from "@sentry/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as envModule from "@/config/env";
import prisma from "@/lib/db/prisma";
import * as blobStore from "@/lib/image-studio/blob-store";
import * as assetsService from "@/services/image-studio-assets.service";
import { expectCoreLog } from "@/test/core-log";
import {
  formatUgcGuidance,
  inferUgcAnalogBrands,
  inferUgcAnalogProfile,
  isCleanRelevantUgcExample,
  resetUgcFormatsAuthStateForTests,
  resolveUgcFormatForPiece,
  searchLiveUgcFormatsMcp,
  setUgcFormatsRefreshLockForTests,
  UGC_FORMAT_CATALOG,
  UGC_FORMATS_MCP_URL,
  UGC_FORMATS_OAUTH_BLOB_PATH,
  UGC_FORMATS_OAUTH_TOKEN_URL,
} from "./cmo-ugc-formats.service";

vi.mock("@sentry/node", () => ({
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

function makeFakeJwt(expSecondsFromNow: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString(
    "base64url",
  );
  const payload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + expSecondsFromNow,
      aud: UGC_FORMATS_MCP_URL,
    }),
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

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

  it("picks non-character moving B-roll format when no character is assigned and maps analog brands by industry", async () => {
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
    expect(
      inferUgcAnalogProfile("GlowLab — organic vitamin C skincare serum"),
    ).toEqual({
      brands: ["The Ordinary", "CeraVe", "e.l.f. Cosmetics", "Laneige"],
      industries: ["Beauty"],
    });
    expect(
      inferUgcAnalogProfile("StrideAI — marathon workout and running tracker"),
    ).toEqual({
      brands: ["Strava", "Oura", "MyFitnessPal", "Cal AI"],
      industries: ["Health & fitness"],
    });
  });

  it("alerts Sentry once with Clerk error details when ugcformats.com MCP returns 401 and refresh fails", async () => {
    const baseEnv = envModule.getEnv();
    vi.spyOn(envModule, "getEnv").mockReturnValue({
      ...baseEnv,
      UGC_FORMATS_MCP_TOKEN: "expired-token",
      UGC_FORMATS_MCP_REFRESH_TOKEN: "revoked-refresh",
      UGC_FORMATS_MCP_CLIENT_ID: "client-123",
    });
    vi.spyOn(blobStore, "readStudioBlobToken").mockReturnValue(undefined);
    setUgcFormatsRefreshLockForTests(async (fn) => fn());

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === UGC_FORMATS_OAUTH_TOKEN_URL) {
        return new Response(
          JSON.stringify({
            error: "invalid_grant",
            error_description: "Refresh token already used",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    });

    const first = await searchLiveUgcFormatsMcp({
      brands: ["Canva"],
      bypassCache: true,
    });
    const second = await searchLiveUgcFormatsMcp({
      brands: ["Canva"],
      bypassCache: true,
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
        extra: expect.objectContaining({
          reason: expect.stringContaining("invalid_grant"),
        }),
      }),
    );
  });

  it("serializes OAuth refresh across concurrent Lambdas via lock + uncached Blob so single-use refresh tokens are never replayed", async () => {
    const expiredJwt = makeFakeJwt(-600);
    const freshJwt = makeFakeJwt(86_399);
    const baseEnv = envModule.getEnv();
    vi.spyOn(envModule, "getEnv").mockReturnValue({
      ...baseEnv,
      UGC_FORMATS_MCP_TOKEN: expiredJwt,
      UGC_FORMATS_MCP_REFRESH_TOKEN: "single-use-rt-1",
      UGC_FORMATS_MCP_CLIENT_ID: "client-123",
    });
    vi.spyOn(blobStore, "readStudioBlobToken").mockReturnValue("blob-token");

    // Shared Blob store across simulated Lambdas.
    const blobs = new Map<string, Buffer>();
    const readSpy = vi
      .spyOn(assetsService, "readStoredAssetBytes")
      .mockImplementation(async (pathname) => {
        const hit = blobs.get(pathname);
        return hit ? new Uint8Array(hit) : null;
      });
    const putSpy = vi
      .spyOn(blobStore, "studioPut")
      .mockImplementation(async (pathname, body) => {
        const buf = Buffer.isBuffer(body)
          ? body
          : Buffer.from(body as Uint8Array);
        blobs.set(pathname, buf);
        return { pathname };
      });

    // Simulate Postgres advisory lock queue across two independent Lambdas.
    let lockChain: Promise<void> = Promise.resolve();
    const acquireLock = async <T>(fn: () => Promise<T>): Promise<T> => {
      const previous = lockChain;
      let release!: () => void;
      lockChain = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await fn();
      } finally {
        release();
      }
    };
    setUgcFormatsRefreshLockForTests(acquireLock);

    let clerkRefreshCalls = 0;
    let firstRefreshStarted!: () => void;
    const waitFirstRefresh = new Promise<void>((resolve) => {
      firstRefreshStarted = resolve;
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === UGC_FORMATS_OAUTH_TOKEN_URL) {
        clerkRefreshCalls += 1;
        firstRefreshStarted();
        // Hold briefly so a second Lambda arrives while the lock is held.
        await new Promise((r) => setTimeout(r, 25));
        return new Response(
          JSON.stringify({
            access_token: freshJwt,
            refresh_token: "single-use-rt-2",
            expires_in: 86_399,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      const authHeader = (init?.headers as Record<string, string>)
        ?.Authorization;
      if (authHeader !== `Bearer ${freshJwt}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }

      const rpc = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
        params?: { name?: string };
      };
      if (rpc.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "mcp-session-id": "sess-1",
          },
        });
      }
      if (rpc.params?.name === "search_posts") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    posts: [
                      {
                        slug: "canva-clean-1",
                        brand: "Canva",
                        hook: "Stop rebuilding decks from scratch",
                        hookType: "Problem/Solution",
                        style: "Talking head",
                        durationSec: 18,
                        views: 240_000,
                        viewsPerFollower: 42,
                        saveRatePct: 2.1,
                        url: "https://www.ugcformats.com/formats/canva-clean-1",
                      },
                    ],
                  }),
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  post: {
                    slug: "canva-clean-1",
                    transcript: [
                      {
                        atSec: 0.4,
                        text: "Stop rebuilding decks from scratch.",
                      },
                      { atSec: 2.8, text: "Drop your URL and let it lay out." },
                    ],
                  },
                }),
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    // Lambda A starts and enters the advisory lock to call Clerk.
    const lambdaA = searchLiveUgcFormatsMcp({
      brands: ["Canva"],
      styles: ["Talking head"],
      bypassCache: true,
    });
    await waitFirstRefresh;

    // Simulate Lambda B starting cold in a separate process (no in-memory cache,
    // no inFlightRefresh) while Lambda A still holds the Postgres advisory lock.
    resetUgcFormatsAuthStateForTests();
    setUgcFormatsRefreshLockForTests(acquireLock);
    const lambdaB = searchLiveUgcFormatsMcp({
      brands: ["Canva"],
      styles: ["Talking head"],
      bypassCache: true,
    });

    const [resA, resB] = await Promise.all([lambdaA, lambdaB]);
    expect(clerkRefreshCalls).toBe(1);
    expect(resA).toHaveLength(1);
    expect(resB).toHaveLength(1);
    expect(resA[0]?.transcriptExcerpt).toContain(
      "[0.4s] Stop rebuilding decks from scratch.",
    );
    expect(readSpy).toHaveBeenCalledWith(
      UGC_FORMATS_OAUTH_BLOB_PATH,
      16_384,
      expect.objectContaining({ useCache: false }),
    );
    expect(putSpy).toHaveBeenCalledWith(
      UGC_FORMATS_OAUTH_BLOB_PATH,
      expect.any(Buffer),
      expect.objectContaining({ cacheControlMaxAge: 0 }),
    );
  });

  it("unwraps nested get_post `{ post }` timed transcripts, filters NSFW transcripts, and caches verified results", async () => {
    const validJwt = makeFakeJwt(3600);
    let fetchCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      fetchCount += 1;
      const rpc = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (rpc.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (rpc.params?.name === "search_posts") {
        expect(rpc.params.arguments).toMatchObject({
          type: "video",
          max_duration_sec: 35,
          languages: ["en"],
          speech: "spoken",
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    posts: [
                      {
                        slug: "bad-comedy-skit",
                        brand: "ChatGPT",
                        hook: "Chat GBT how to become a millionaire",
                        hookType: "Showcase",
                        style: "Talking head",
                        durationSec: 28,
                      },
                      {
                        slug: "good-product-demo",
                        brand: "Notion",
                        hook: "How I plan a whole month in five minutes",
                        hookType: "Tutorial",
                        style: "Talking head",
                        durationSec: 21,
                        views: 310_000,
                        viewsPerFollower: 88,
                        saveRatePct: 3.4,
                      },
                    ],
                  }),
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const slug = rpc.params?.arguments?.slug;
      const post =
        slug === "bad-comedy-skit"
          ? {
              slug,
              transcript: [
                {
                  atSec: 0.3,
                  text: "What do you do when your girlfriend cheat on you",
                },
              ],
            }
          : {
              slug,
              transcript: [
                { atSec: 0.5, text: "Here is the five-minute calendar trick." },
                { atSec: 3.2, text: "Watch every slot fill in cleanly." },
              ],
            };
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ post }) }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const first = await searchLiveUgcFormatsMcp({
      brands: ["Notion", "ChatGPT"],
      styles: ["Talking head"],
      language: "en-US",
      speech: "spoken",
      maxDurationSec: 35,
      minSaveRatePct: 0.5,
      token: validJwt,
    });

    expect(first).toHaveLength(1);
    expect(first[0]?.slug).toBe("good-product-demo");
    expect(first[0]?.hookType).toBe("Tutorial");
    expect(first[0]?.saveRatePct).toBe(3.4);
    expect(first[0]?.transcriptExcerpt).toBe(
      "[0.5s] Here is the five-minute calendar trick. [3.2s] Watch every slot fill in cleanly.",
    );

    const callsAfterFirst = fetchCount;
    const cached = await searchLiveUgcFormatsMcp({
      brands: ["Notion", "ChatGPT"],
      styles: ["Talking head"],
      language: "en-US",
      speech: "spoken",
      maxDurationSec: 35,
      minSaveRatePct: 0.5,
      token: validJwt,
    });
    expect(cached).toEqual(first);
    expect(fetchCount).toBe(callsAfterFirst);

    // Valid consumer categories (beauty/fitness) are no longer falsely blocked.
    expect(
      isCleanRelevantUgcExample({
        hook: "My 3-step morning skincare routine with vitamin C serum",
      }),
    ).toBe(true);
    expect(
      isCleanRelevantUgcExample({
        transcriptExcerpt: "What do you do when your girlfriend cheat on you",
      }),
    ).toBe(false);
  });

  it("proactively refreshes tokens within 15 minutes of JWT expiry before calling MCP", async () => {
    const expiringSoonJwt = makeFakeJwt(300); // 5 minutes left
    const renewedJwt = makeFakeJwt(86_399);
    const baseEnv = envModule.getEnv();
    vi.spyOn(envModule, "getEnv").mockReturnValue({
      ...baseEnv,
      UGC_FORMATS_MCP_TOKEN: expiringSoonJwt,
      UGC_FORMATS_MCP_REFRESH_TOKEN: "rt-proactive-1",
      UGC_FORMATS_MCP_CLIENT_ID: "client-123",
    });
    vi.spyOn(blobStore, "readStudioBlobToken").mockReturnValue(undefined);
    setUgcFormatsRefreshLockForTests(async (fn) => fn());

    const mcpAuthHeaders: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === UGC_FORMATS_OAUTH_TOKEN_URL) {
        return new Response(
          JSON.stringify({
            access_token: renewedJwt,
            refresh_token: "rt-proactive-2",
            expires_in: 86_399,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      mcpAuthHeaders.push(
        String((init?.headers as Record<string, string>)?.Authorization ?? ""),
      );
      const rpc = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
      };
      if (rpc.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ posts: [] }) }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    await searchLiveUgcFormatsMcp({ brands: ["Canva"], bypassCache: true });
    expect(mcpAuthHeaders.length).toBeGreaterThan(0);
    expect(mcpAuthHeaders.every((h) => h === `Bearer ${renewedJwt}`)).toBe(
      true,
    );
  });

  it("never calls Clerk unlocked when Postgres advisory lock fails", async () => {
    const expiredJwt = makeFakeJwt(-600);
    const baseEnv = envModule.getEnv();
    vi.spyOn(envModule, "getEnv").mockReturnValue({
      ...baseEnv,
      DATABASE_URL: "postgresql://test/test",
      UGC_FORMATS_MCP_TOKEN: expiredJwt,
      UGC_FORMATS_MCP_REFRESH_TOKEN: "single-use-rt-guard",
      UGC_FORMATS_MCP_CLIENT_ID: "client-123",
    });
    vi.spyOn(blobStore, "readStudioBlobToken").mockReturnValue("blob-token");
    vi.spyOn(assetsService, "readStoredAssetBytes").mockRejectedValue(
      new Error("Blob 503"),
    );
    vi.spyOn(prisma, "$transaction").mockRejectedValue(
      new Error("Lock wait timeout"),
    );

    let clerkCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === UGC_FORMATS_OAUTH_TOKEN_URL) {
        clerkCalls += 1;
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    });

    const lockFail = await searchLiveUgcFormatsMcp({
      brands: ["Canva"],
      bypassCache: true,
    });
    expect(lockFail).toEqual([]);
    expect(clerkCalls).toBe(0);
    expectCoreLog("warn", "Postgres advisory lock failed");
    expectCoreLog("warn", "UGC Formats MCP OAuth token expired");
  });

  it("never calls Clerk when Blob token reload fails transiently inside the lock", async () => {
    const expiredJwt = makeFakeJwt(-600);
    const baseEnv = envModule.getEnv();
    vi.spyOn(envModule, "getEnv").mockReturnValue({
      ...baseEnv,
      UGC_FORMATS_MCP_TOKEN: expiredJwt,
      UGC_FORMATS_MCP_REFRESH_TOKEN: "single-use-rt-guard",
      UGC_FORMATS_MCP_CLIENT_ID: "client-123",
    });
    vi.spyOn(blobStore, "readStudioBlobToken").mockReturnValue("blob-token");
    vi.spyOn(assetsService, "readStoredAssetBytes").mockRejectedValue(
      new Error("Blob 503"),
    );
    setUgcFormatsRefreshLockForTests(async (fn) => fn());

    let clerkCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === UGC_FORMATS_OAUTH_TOKEN_URL) {
        clerkCalls += 1;
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    });

    const blobFail = await searchLiveUgcFormatsMcp({
      brands: ["Canva"],
      bypassCache: true,
    });
    expect(blobFail).toEqual([]);
    expect(clerkCalls).toBe(0);
    expectCoreLog("warn", "UGC Formats MCP OAuth token expired");
  });

  it("accepts null JSON fields on search_posts rows and does not drop ex-founder hooks", async () => {
    const validJwt = makeFakeJwt(3600);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const rpc = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
        params?: { name?: string };
      };
      if (rpc.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (rpc.params?.name === "search_posts") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    posts: [
                      {
                        slug: "nullable-row-1",
                        brand: "Notion",
                        hook: "As an ex-founder, here is my weekly workflow",
                        hookType: "Tutorial",
                        style: "Talking head",
                        title: null,
                        caption: null,
                        transcript: null,
                        saveRatePct: null,
                        durationSec: 19,
                      },
                    ],
                  }),
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  transcript: [
                    { atSec: 0.2, text: "Three habits every Monday." },
                  ],
                }),
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const rows = await searchLiveUgcFormatsMcp({
      brands: ["Notion"],
      token: validJwt,
      bypassCache: true,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.slug).toBe("nullable-row-1");
    expect(rows[0]?.transcriptExcerpt).toBe(
      "[0.2s] Three habits every Monday.",
    );
  });
});
