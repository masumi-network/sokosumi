import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as blobStore from "@/lib/image-studio/blob-store";
import {
  formatUgcGuidance,
  inferUgcAnalogProfile,
  isCleanRelevantUgcExample,
  resetUgcFormatsCacheForTests,
  resolveUgcFormatForPiece,
  searchLiveUgcFormats,
  UGC_FORMAT_CATALOG,
  UGC_FORMATS_API_URL,
} from "./cmo-ugc-formats.service";

const ai = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: ai.generateText,
}));

interface ApiPost {
  slug: string;
  category: string;
  hookType: string;
  openingLine: string;
  style?: string;
  caption?: string;
}

const post = (input: ApiPost) => ({
  slug: input.slug,
  title: `${input.category} post`,
  category: input.category,
  hookType: input.hookType,
  style: input.style ?? "Talking head",
  durationSec: 18,
  views: 120_000,
  openingLine: input.openingLine,
  source: {
    caption: input.caption ?? null,
    rates: { save: 0.021, views_per_follower: 40 },
  },
});

const POSTS = [
  post({
    slug: "a-showcase",
    category: "Notion",
    hookType: "Showcase",
    openingLine: "Watch me plan a week in one page.",
  }),
  post({
    slug: "b-showcase",
    category: "Notion",
    hookType: "Showcase",
    openingLine: "This template runs my whole launch.",
  }),
  post({
    slug: "c-tutorial",
    category: "Canva",
    hookType: "Tutorial",
    openingLine: "Three clicks to a pitch deck.",
  }),
  post({
    slug: "d-listicle",
    category: "Canva",
    hookType: "Listicle",
    openingLine: "Four tools I stopped paying for.",
  }),
];

/** Answers the list and single-post endpoints; records every URL asked for. */
function stubApi(options: {
  list?: (url: URL) => unknown[];
  transcripts?: Record<string, { t: number; text: string }[]>;
}): URL[] {
  const asked: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL | string) => {
      const url = new URL(String(input));
      asked.push(url);
      if (url.pathname === new URL(UGC_FORMATS_API_URL).pathname) {
        return Response.json({
          formats: options.list ? options.list(url) : POSTS,
        });
      }
      const slug = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      const found = POSTS.find((p) => p.slug === slug);
      return Response.json({
        ...found,
        source: {
          ...found?.source,
          transcript: options.transcripts?.[slug] ?? [],
        },
      });
    }),
  );
  return asked;
}

describe("cmo-ugc-formats.service", () => {
  beforeEach(() => {
    // No Blob store in a unit run: the search cache stays in memory.
    vi.spyOn(blobStore, "readStudioBlobToken").mockReturnValue(undefined);
    ai.generateText.mockReset();
    ai.generateText.mockRejectedValue(new Error("no model in a unit run"));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetUgcFormatsCacheForTests();
  });

  it("picks a character-led blueprint and rotates away from the formats used last", async () => {
    stubApi({ list: () => [] });
    const brief = "Walkthrough showing how founders preview a week of drafts";
    const first = await resolveUgcFormatForPiece({
      brief,
      hasCharacter: true,
      hasWebsiteVideo: true,
    });
    expect(first.id).toBe("hook_demo_showcase");
    expect(first.liveExamples).toBeUndefined();

    const rotated = await resolveUgcFormatForPiece({
      brief,
      hasCharacter: true,
      hasWebsiteVideo: true,
      recentFormatIds: [first.id],
    });
    expect(rotated.id).not.toBe(first.id);
    expect(formatUgcGuidance(rotated)).toContain("UGC FORMAT BLUEPRINT");
  });

  it("picks the B-roll blueprint without a character and maps a brand to its closest brands", async () => {
    stubApi({ list: () => [] });
    const fmt = await resolveUgcFormatForPiece({
      brief: "Three reasons teams switch away from agencies",
      hasCharacter: false,
      hasWebsiteVideo: false,
    });
    expect(fmt.id).toBe("voiceover_broll_listicle");
    expect(UGC_FORMAT_CATALOG.length).toBeGreaterThanOrEqual(4);
    expect(inferUgcAnalogProfile("NFT minting drop studio").brands).toContain(
      "Whatnot",
    );
    expect(
      inferUgcAnalogProfile("GlowLab — organic vitamin C skincare serum"),
    ).toEqual({
      brands: ["The Ordinary", "CeraVe", "e.l.f. Cosmetics", "Laneige"],
      industries: ["Beauty"],
    });
  });

  it("leads with the posts chosen as fitting the brief, and falls back to the ranking when the choice fails", async () => {
    stubApi({});
    const search = {
      brief: "Show founders the pitch deck tool",
      brands: ["Canva"],
    };
    ai.generateText.mockResolvedValueOnce({
      text: '```json\n{"slugs": ["d-listicle", "not-a-post"]}\n```',
    });
    const fitted = await searchLiveUgcFormats(search);
    expect(fitted.map((example) => example.slug)).toEqual([
      "d-listicle",
      "a-showcase",
      "c-tutorial",
    ]);
    expect(ai.generateText.mock.calls[0]?.[0].prompt).toContain(
      'd-listicle | Canva | Listicle | Talking head | 2.1% saves | "Four tools I stopped paying for."',
    );

    ai.generateText.mockRejectedValueOnce(new Error("gateway down"));
    const ranked = await searchLiveUgcFormats(search);
    expect(ranked.map((example) => example.slug)).toEqual([
      "a-showcase",
      "c-tutorial",
      "d-listicle",
    ]);
  });

  it("asks the public API without a key and returns three references that differ in hook type", async () => {
    const asked = stubApi({
      transcripts: {
        "a-showcase": [
          { t: 0.2, text: "Watch me plan a week." },
          { t: 3.4, text: "One page." },
        ],
      },
    });
    const examples = await searchLiveUgcFormats({
      brands: ["Notion", "Canva"],
      industries: ["AI & productivity"],
      styles: ["Talking head"],
      language: "en-US",
      speech: "spoken",
      minSaveRatePct: 0.5,
    });

    const list = asked[0]!;
    expect(`${list.origin}${list.pathname}`).toBe(UGC_FORMATS_API_URL);
    expect(Object.fromEntries(list.searchParams)).toEqual({
      type: "video",
      sort: "reach",
      limit: "24",
      maxDuration: "35",
      language: "en",
      speech: "spoken",
      style: "Talking head",
      saves: "0.5",
      category: "Notion,Canva",
    });
    const init = vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has("authorization")).toBe(false);

    expect(examples.map((e) => e.hookType)).toEqual([
      "Showcase",
      "Tutorial",
      "Listicle",
    ]);
    expect(examples[0]).toMatchObject({
      slug: "a-showcase",
      brand: "Notion",
      hook: "Watch me plan a week in one page.",
      saveRatePct: 2.1,
      viewsPerFollower: 40,
      url: "https://www.ugcformats.com/formats/a-showcase",
      transcriptExcerpt: "[0.2s] Watch me plan a week. [3.4s] One page.",
    });
    // Only the first two references are opened for a transcript.
    expect(asked.filter((u) => u.pathname.includes("/formats/"))).toHaveLength(
      2,
    );
  });

  it("keeps weakly saved posts out while three well saved ones remain", async () => {
    const weak = {
      ...post({
        slug: "e-weak",
        category: "Notion",
        hookType: "Review",
        openingLine: "Everyone asked about this planner.",
      }),
      source: { caption: null, rates: { save: 0.006 } },
    };
    stubApi({ list: () => [weak, ...POSTS] });
    expect(
      (await searchLiveUgcFormats({ brands: ["Notion"] })).map((e) => e.slug),
    ).not.toContain("e-weak");
    // With the well saved ones used up, it fills in.
    expect(
      (
        await searchLiveUgcFormats({
          brands: ["Notion"],
          excludeSlugs: ["a-showcase", "b-showcase"],
        })
      ).map((e) => e.slug),
    ).toContain("e-weak");
  });

  it("leaves out posts the Project already borrowed from and puts recent hook types last", async () => {
    stubApi({});
    const examples = await searchLiveUgcFormats({
      brands: ["Notion"],
      excludeSlugs: ["a-showcase"],
      avoidHookTypes: ["Showcase"],
    });
    expect(examples.map((e) => e.slug)).toEqual([
      "c-tutorial",
      "d-listicle",
      "b-showcase",
    ]);
  });

  it("widens from the closest brands to the industry only while the pool is thin", async () => {
    const asked = stubApi({
      list: (url) =>
        url.searchParams.has("industry") ? POSTS : POSTS.slice(0, 1),
    });
    const examples = await searchLiveUgcFormats({
      brands: ["Notion"],
      industries: ["AI & productivity"],
      minSaveRatePct: 0.5,
    });
    const lists = asked.filter((u) => !u.pathname.includes("/formats/"));
    expect(lists.map((u) => Object.fromEntries(u.searchParams))).toMatchObject([
      { category: "Notion", saves: "0.5" },
      { category: "Notion" },
      { industry: "AI & productivity", saves: "0.5" },
    ]);
    expect(lists[1]?.searchParams.has("saves")).toBe(false);
    expect(examples).toHaveLength(3);
  });

  it("drops profanity and off-topic drama, in the opening line or the transcript", async () => {
    stubApi({
      list: () => [
        post({
          slug: "x-drama",
          category: "Notion",
          hookType: "Storytime",
          openingLine: "My boyfriend cheated on me so I made a spreadsheet.",
        }),
        ...POSTS,
      ],
      transcripts: { "a-showcase": [{ t: 1, text: "I was so drunk, lol." }] },
    });
    const examples = await searchLiveUgcFormats({ brands: ["Notion"] });
    expect(examples.map((e) => e.slug)).toEqual(["c-tutorial", "d-listicle"]);
    expect(
      isCleanRelevantUgcExample({ hook: "Three clicks to a pitch deck." }),
    ).toBe(true);
  });

  it("asks the API once for the same search and still rotates references from the cached pool", async () => {
    const asked = stubApi({});
    await searchLiveUgcFormats({ brands: ["Notion"] });
    const lists = () =>
      asked.filter((u) => !u.pathname.includes("/formats/")).length;
    const before = lists();
    const next = await searchLiveUgcFormats({
      brands: ["Notion"],
      excludeSlugs: ["a-showcase", "c-tutorial", "d-listicle"],
    });
    expect(lists()).toBe(before);
    expect(next.map((e) => e.slug)).toEqual(["b-showcase"]);
  });

  it("stops every request when the caller's signal ends, and still returns the blueprint", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: URL, init?: RequestInit) => {
        signals.push(init?.signal);
        init?.signal?.throwIfAborted();
        return new Response("{}");
      }),
    );
    const fmt = await resolveUgcFormatForPiece({
      brief: "Show the upload flow for a brand nobody searched before",
      brandContext: "Aborted lookup brand",
      hasCharacter: true,
      hasWebsiteVideo: false,
      signal: AbortSignal.abort(),
    });
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
    expect(fmt.id).toBeTruthy();
    expect(fmt.liveExamples).toBeUndefined();
  });

  it("returns no references, and the blueprint alone, when the API is down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("rate limited", { status: 429 })),
    );
    expect(await searchLiveUgcFormats({ brands: ["Notion"] })).toEqual([]);
    const fmt = await resolveUgcFormatForPiece({
      brief: "Show the upload flow",
      hasCharacter: true,
      hasWebsiteVideo: false,
    });
    expect(fmt.liveExamples).toBeUndefined();
  });

  it("tells the writer to open the way the first reference does", async () => {
    stubApi({});
    const fmt = await resolveUgcFormatForPiece({
      brief: "Show the upload flow",
      brandContext: "A project management app for small teams",
      hasCharacter: true,
      hasWebsiteVideo: false,
      recentHookTypes: ["Showcase"],
    });
    expect(fmt.liveExamples?.[0]?.hookType).toBe("Tutorial");
    const guidance = formatUgcGuidance(fmt);
    expect(guidance).toContain(
      "Open the way the first one does (a Tutorial hook)",
    );
    expect(guidance).toContain('hook: "Three clicks to a pitch deck."');
  });
});
