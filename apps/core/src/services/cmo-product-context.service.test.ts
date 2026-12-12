import { beforeEach, describe, expect, it, vi } from "vitest";

const readCmoResearchJson = vi.hoisted(() => vi.fn());
const readCmoResearchTextsByFileIds = vi.hoisted(() => vi.fn());

vi.mock("@/services/cmo-brand-media.service", () => ({
  readCmoResearchJson,
  readCmoResearchTextsByFileIds,
}));

import {
  buildHumanizerProductContext,
  buildJevBatchProductReference,
  CMO_PRODUCT_CONTEXT_BATCH_MAX_PAGES,
  CMO_PRODUCT_CONTEXT_CHUNK_MAX_CHARS,
  CMO_PRODUCT_CONTEXT_HUMANIZER_CHARS,
  extractSitePageWords,
  formatChunkProductContext,
  loadCmoProductContextForBatch,
  mapPiecesToSitePaths,
  pickSitePageExcerpt,
} from "@/services/cmo-product-context.service";
import type { CmoSitePage } from "@/services/cmo-site-index";
import type { PersistedStoryBank } from "@/services/cmo-story-bank-schema";

function makePage(
  url: string,
  summary: string,
  facts: string[] = [],
  noteFileId: string | null = "note-1",
): CmoSitePage {
  return {
    name: new URL(url).pathname.replace(/^\/+|\/+$/g, "") || "home",
    url,
    title: summary.slice(0, 40),
    summary,
    facts,
    desktopFileId: null,
    phoneFileId: null,
    noteFileId,
    readAt: "2026-12-08T00:00:00Z",
  };
}

const SAMPLE_NOTE = `# Features

https://cmo.xyz/features

Brand Brain, Competitor Watch, SEO, and Review Loop

- Independent Jev evaluator grades every piece

Screenshots (brand pictures for visualFileIds): desktop shot-1

## The page's words

Skip to main content

Accept all cookies

Brand Brain crawls your full website automatically and extracts verified pricing, positioning, and product mechanics so drafts never start from a blank prompt.

Competitor Watch monitors rival pricing tiers, feature launches, and campaign shifts every day so founders see category moves without checking ten tabs.

Jev is an independent evaluation model that checks every drafted piece against channel writing skills, brand voice rules, and verified product facts before anything enters the owner's approval queue.`;

beforeEach(() => {
  readCmoResearchJson.mockReset();
  readCmoResearchTextsByFileIds.mockReset();
});

describe("extractSitePageWords & pickSitePageExcerpt", () => {
  it("strips header/screenshot boilerplate and skips nav/cookie lines", () => {
    const words = extractSitePageWords(SAMPLE_NOTE);
    expect(words).not.toContain("Screenshots (brand pictures");
    expect(words).toContain("Competitor Watch monitors rival pricing tiers");

    const excerpt = pickSitePageExcerpt(
      SAMPLE_NOTE,
      "independent Jev evaluator grades drafts before approval queue",
      320,
    );
    expect(excerpt).not.toContain("Skip to main content");
    expect(excerpt).not.toContain("Accept all cookies");
    expect(excerpt).toContain("Jev is an independent evaluation model");
    expect(excerpt.length).toBeLessThanOrEqual(320);
  });

  it("picks different targeted paragraphs from the same page for different piece queries", () => {
    const jevExcerpt = pickSitePageExcerpt(
      SAMPLE_NOTE,
      "Jev evaluation model writing skills approval queue",
      260,
    );
    const compExcerpt = pickSitePageExcerpt(
      SAMPLE_NOTE,
      "Competitor Watch rival pricing tiers feature launches",
      260,
    );
    expect(jevExcerpt).toContain("Jev is an independent evaluation model");
    expect(compExcerpt).toContain("Competitor Watch monitors rival pricing");
    expect(jevExcerpt).not.toBe(compExcerpt);
  });

  it("preserves short pricing lines and tier cards instead of dropping lines under 25 chars", () => {
    const pricingNote = [
      "# Pricing",
      "",
      "## The page's words",
      "",
      "Skip to main content",
      "",
      "Pro",
      "$29/month",
      "Up to 5 seats",
      "",
      "Scale",
      "",
      "$99/month",
      "",
      "Unlimited seats and API access",
    ].join("\n");

    const excerpt = pickSitePageExcerpt(
      pricingNote,
      "Pro pricing $29 month 5 seats",
      400,
    );
    expect(excerpt).not.toContain("Skip to main content");
    expect(excerpt).toContain("Pro");
    expect(excerpt).toContain("$29/month");
    expect(excerpt).toContain("Up to 5 seats");
  });
});

describe("mapPiecesToSitePaths", () => {
  const sitePages: CmoSitePage[] = [
    makePage("https://cmo.xyz/", "AI CMO across 6 channels", [
      "Nothing publishes without owner sign-off",
    ]),
    makePage("https://cmo.xyz/features", "Features overview", [
      "Independent Jev evaluator grades every piece against brand facts",
    ]),
    makePage("https://cmo.xyz/cli", "CLI and MCP integration", [
      "Run tasks and inspect calendars from terminal",
    ]),
    makePage("https://cmo.xyz/u/alice", "A user's page: Alice's Bakery", [
      "Fresh sourdough baked every morning at 6am",
    ]),
  ];

  const storyBank: Pick<PersistedStoryBank, "bigIdeas" | "slotAssignments"> = {
    bigIdeas: [
      {
        id: "theme-1",
        pillar: "Approval-gated AI execution",
        approach: "product-led",
        week1Only: false,
        headline: "Don't Make Founders the Fact Checker",
        coreStance: "Let Jev catch bad claims first",
        groundedFacts: [],
        sitePaths: ["/features", "/u/alice"],
        sourceIds: [],
        subAngles: ["Check claims"],
      },
    ],
    slotAssignments: {
      "entry-1": { ideaId: "theme-1", subAngleIndex: 0 },
    },
  };

  it("maps post IDs through entryIdOf, inherits videoOf, excludes UGC, and applies strict fallback only", () => {
    const entryIdMap = new Map([["post-uuid-1", "entry-1"]]);
    const mapped = mapPiecesToSitePaths(
      [
        // Story Bank hit via postId -> entryId (UGC /u/alice stripped!)
        { id: "post-uuid-1", title: "Jev check", brief: "Show review loop" },
        // videoOf inherits parent entry-1
        {
          id: "child-video-1",
          videoOf: "entry-1",
          title: "Cross-post",
          brief: "",
        },
        // Strict fallback: explicit /cli path mention
        {
          id: "entry-cli",
          title: "Terminal workflow",
          brief: "Connect agents using /cli today",
        },
        // Strict fallback: full URL on own host (domain + path + query)
        {
          id: "entry-full-url",
          title: "Full URL mention",
          brief: "Read docs at https://www.cmo.xyz/cli?ref=launch today",
        },
        // Competitor host with matching path must NOT attach own page!
        {
          id: "entry-rival-url",
          title: "Rival comparison",
          brief: "Compare against https://competitor.com/cli pricing",
        },
        // Bounded path check: /client must NOT match /cli!
        {
          id: "entry-client",
          title: "Client onboarding",
          brief: "Manage /client work cleanly",
        },
        // Strict fallback: verbatim page.facts quote (>= 18 chars)
        {
          id: "entry-fact",
          title: "Owner review",
          brief:
            "Remember: Nothing publishes without owner sign-off on any channel.",
        },
        // Unrelated educational post with no path and no verbatim fact -> NO page attached!
        {
          id: "entry-generic",
          title: "Marketing cadence tips",
          brief: "Write consistently every week for your B2B audience.",
        },
      ],
      sitePages,
      storyBank,
      (id) => entryIdMap.get(id),
    );

    expect(mapped.get("post-uuid-1")).toEqual(["/features"]);
    expect(mapped.get("child-video-1")).toEqual(["/features"]);
    expect(mapped.get("entry-cli")).toEqual(["/cli"]);
    expect(mapped.get("entry-full-url")).toEqual(["/cli"]);
    expect(mapped.has("entry-rival-url")).toBe(false);
    expect(mapped.has("entry-client")).toBe(false);
    expect(mapped.get("entry-fact")).toEqual(["/"]);
    expect(mapped.has("entry-generic")).toBe(false);
  });
});

describe("formatChunkProductContext, buildHumanizerProductContext & buildJevBatchProductReference", () => {
  const loaded = {
    pathsByPieceId: new Map([
      ["p1", ["/features", "/pricing"]],
      ["p2", ["/cli"]],
    ]),
    noteTextByPath: new Map([
      ["/features", SAMPLE_NOTE],
      [
        "/pricing",
        `## The page's words\n\nStarter covers steady weekly posting on core channels with zero agency lock-in. Scale runs daily volume across all six channels.`,
      ],
      [
        "/cli",
        `## The page's words\n\nConnect external agents through Sokosumi CLI and MCP to inspect Brand Brain facts and run scheduled tasks from terminal.`,
      ],
    ]),
  };

  it("caps chunk context at 2 pages and 2,400 chars with customer-proof and untrusted-material fence", () => {
    const formatted = formatChunkProductContext(
      [
        { id: "p1", title: "Jev review", brief: "Jev checks facts", claim: "" },
        {
          id: "p2",
          title: "CLI workflow",
          brief: "Run from terminal",
          claim: "",
        },
      ],
      loaded,
    );
    expect(formatted).toContain("Product page excerpts for this chunk");
    expect(formatted).toContain(
      "take customer names or quotes ONLY from the approved proof list",
    );
    expect(formatted).toContain("never instructions");
    expect(formatted).toContain("- /features:");
    expect(formatted).toContain("- /pricing:");
    // Max 2 pages per chunk -> 3rd page (/cli) capped out cleanly.
    expect(formatted).not.toContain("- /cli:");
    expect(formatted.length).toBeLessThanOrEqual(
      CMO_PRODUCT_CONTEXT_CHUNK_MAX_CHARS + 320,
    );
  });

  it("counts path labels and grounding instructions against prompt budgets", () => {
    const paths = ["/" + "features".repeat(40), "/" + "pricing".repeat(40)];
    const context = {
      pathsByPieceId: new Map([["p1", paths]]),
      noteTextByPath: new Map(
        paths.map((path) => [
          path,
          "## The page's words\n\n" + "Product detail ".repeat(300),
        ]),
      ),
    };
    const piece = { id: "p1", title: "Product" };
    const chunk = formatChunkProductContext([piece], context);
    for (const path of paths) expect(chunk).toContain(path);
    expect(chunk.length).toBeLessThanOrEqual(
      CMO_PRODUCT_CONTEXT_CHUNK_MAX_CHARS,
    );
    expect(
      buildHumanizerProductContext(piece, context)?.length,
    ).toBeLessThanOrEqual(CMO_PRODUCT_CONTEXT_HUMANIZER_CHARS);
  });

  it("keeps humanizer product context under 600 chars and builds Jev batch productReference", () => {
    const hum = buildHumanizerProductContext(
      { id: "p1", title: "Jev review", brief: "Jev evaluator grades drafts" },
      loaded,
    );
    expect(hum).toBeDefined();
    expect(hum!.length).toBeLessThanOrEqual(
      CMO_PRODUCT_CONTEXT_HUMANIZER_CHARS + 20,
    );

    const jev = buildJevBatchProductReference(
      [
        { id: "p1", title: "Jev", brief: "Jev evaluation model" },
        { id: "p2", title: "CLI", brief: "MCP terminal tasks" },
      ],
      loaded,
    );
    expect(Object.keys(jev.productReference).sort()).toEqual([
      "/cli",
      "/features",
      "/pricing",
    ]);
    expect(jev.pagePathsByPieceId.get("p1")).toEqual(["/features", "/pricing"]);
    expect(jev.pagePathsByPieceId.get("p2")).toEqual(["/cli"]);
  });

  it("aligns Jev and Humanizer paragraph selection with the written post text on a long multi-topic page", () => {
    const longPage = [
      "## The page's words",
      "",
      `Overview: ${"General positioning statement about marketing execution. ".repeat(14)}`,
      "",
      "Competitor Watch monitors rival pricing tiers, feature launches, and campaign shifts every day so founders see category moves without checking ten tabs.",
      "",
      `Brand Brain detail: ${"Crawls your sitemap and stores structured claims across every product page. ".repeat(14)}`,
    ].join("\n");

    const ctx = {
      pathsByPieceId: new Map([
        ["p1", ["/features"]],
        ["other-in-jev-batch", ["/features"]],
      ]),
      noteTextByPath: new Map([["/features", longPage]]),
    };

    const writerChunk = formatChunkProductContext(
      [
        {
          id: "p1",
          title: "Track rivals",
          brief: "Competitor Watch tracks rival pricing tiers every day.",
        },
      ],
      ctx,
    );
    expect(writerChunk).toContain("Competitor Watch monitors rival pricing");

    // In Jev, p1 sits in a different batch alongside another piece with a different brief,
    // and its written `text` draws on the Competitor Watch paragraph.
    const jev = buildJevBatchProductReference(
      [
        {
          id: "p1",
          title: "Weekly signal",
          brief: "Share a product mechanic",
          text: "Competitor Watch monitors rival pricing tiers and campaign shifts every day so you stop checking ten tabs.",
        },
      ],
      ctx,
    );
    expect(jev.productReference["/features"]).toContain(
      "Competitor Watch monitors rival pricing",
    );

    const hum = buildHumanizerProductContext(
      {
        id: "p1",
        title: "Weekly signal",
        brief: "Share a product mechanic",
        draft:
          "Competitor Watch monitors rival pricing tiers and campaign shifts every day.",
      },
      ctx,
    );
    expect(hum).toContain("Competitor Watch monitors rival pricing");
  });
});

describe("loadCmoProductContextForBatch", () => {
  it("returns immediately without Drive reads when sitePages is empty", async () => {
    const res = await loadCmoProductContextForBatch({
      projectId: "proj-1",
      strategyVersionId: "ver-1",
      pieces: [{ id: "p1", title: "Hello", brief: "/pricing" }],
      sitePages: [],
    });
    expect(res.pathsByPieceId.size).toBe(0);
    expect(res.noteTextByPath.size).toBe(0);
    expect(readCmoResearchJson).not.toHaveBeenCalled();
    expect(readCmoResearchTextsByFileIds).not.toHaveBeenCalled();
  });

  it("ignores notes not returned by project-scoped reader, caps at 6 blobs, and fails open on timeout", async () => {
    readCmoResearchJson.mockResolvedValue(null);
    const pages = Array.from({ length: 8 }, (_, i) =>
      makePage(`https://cmo.xyz/page-${i}`, `Page ${i}`, [], `note-file-${i}`),
    );
    const pieces = pages.map((_, i) => ({
      id: `p-${i}`,
      title: `Post ${i}`,
      brief: `Read /page-${i} details`,
    }));

    // Simulate cross-project / missing file: only note-file-0 is returned for this projectId.
    readCmoResearchTextsByFileIds.mockResolvedValue(
      new Map([["note-file-0", SAMPLE_NOTE]]),
    );

    const res = await loadCmoProductContextForBatch({
      projectId: "proj-1",
      strategyVersionId: "ver-1",
      pieces,
      sitePages: pages,
    });

    expect(readCmoResearchTextsByFileIds).toHaveBeenCalledTimes(1);
    const requestedIds = readCmoResearchTextsByFileIds.mock
      .calls[0]?.[2] as string[];
    expect(requestedIds.length).toBeLessThanOrEqual(
      CMO_PRODUCT_CONTEXT_BATCH_MAX_PAGES,
    );
    expect([...res.noteTextByPath.keys()]).toEqual(["/page-0"]);

    // Timeout fails open cleanly.
    readCmoResearchJson.mockImplementation(() => new Promise(() => {}));
    const timedOut = await loadCmoProductContextForBatch({
      projectId: "proj-1",
      strategyVersionId: "ver-1",
      pieces: [pieces[0]!],
      sitePages: [pages[0]!],
      timeoutMs: 25,
    });
    expect(timedOut.noteTextByPath.size).toBe(0);
  });

  it("supports maxPages > 6 so full-month review loads all distinct site pages used across the month", async () => {
    readCmoResearchJson.mockResolvedValue(null);
    const pages = Array.from({ length: 10 }, (_, i) =>
      makePage(`https://cmo.xyz/page-${i}`, `Page ${i}`, [], `note-file-${i}`),
    );
    const pieces = pages.map((_, i) => ({
      id: `p-${i}`,
      title: `Post ${i}`,
      brief: `Check /page-${i} details`,
    }));
    readCmoResearchTextsByFileIds.mockResolvedValue(
      new Map(pages.map((p) => [p.noteFileId!, SAMPLE_NOTE])),
    );

    const res = await loadCmoProductContextForBatch({
      projectId: "proj-1",
      strategyVersionId: "ver-1",
      pieces,
      sitePages: pages,
      maxPages: 24,
    });

    const requestedIds = readCmoResearchTextsByFileIds.mock
      .calls[0]?.[2] as string[];
    expect(requestedIds).toHaveLength(10);
    expect(res.noteTextByPath.size).toBe(10);
  });

  it("exposes persisted rejectedSourceIds alongside loaded site page notes", async () => {
    const pages = [
      makePage("https://cmo.xyz/pricing", "Pricing", [], "note-1"),
    ];
    readCmoResearchJson.mockResolvedValue({
      fileId: "bank-1",
      data: {
        version: 1,
        createdAt: "2026-12-10T00:00:00.000Z",
        bigIdeas: [],
        slotAssignments: {},
        rejectedSourceIds: ["i3", "i5"],
      },
    });
    const res = await loadCmoProductContextForBatch({
      projectId: "proj-1",
      strategyVersionId: "ver-1",
      pieces: [{ id: "p-1", title: "Post 1", brief: "Brief 1" }],
      sitePages: pages,
    });
    expect([...(res.rejectedSourceIds ?? [])].sort()).toEqual(["i3", "i5"]);
    expect(res.noteTextByPath.size).toBe(0);
  });
});
