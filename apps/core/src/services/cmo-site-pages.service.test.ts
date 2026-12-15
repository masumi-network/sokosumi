import { describe, expect, it, onTestFinished, vi } from "vitest";

const crawlerMocks = vi.hoisted(() => ({
  findCusoForBot: vi.fn(),
  cusoDrive: vi.fn(),
  readCmoResearchJson: vi.fn(),
  saveCmoResearchFile: vi.fn(),
  capturePage: vi.fn(),
  withBrowser: vi.fn(),
  readRobots: vi.fn(),
  readSitemapPages: vi.fn(),
  observedQueue: [] as string[],
  returnObservedQueue: false,
}));

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("@/services/cmo-cuso.service", () => ({
  findCusoForBot: crawlerMocks.findCusoForBot,
}));
vi.mock("@/services/cuso-project-files.service", () => ({
  cusoDrive: crawlerMocks.cusoDrive,
}));
vi.mock("@/services/cmo-brand-media.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-brand-media.service")
  >()),
  readCmoResearchJson: crawlerMocks.readCmoResearchJson,
  saveCmoResearchFile: crawlerMocks.saveCmoResearchFile,
}));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: vi.fn(),
}));
vi.mock("@/lib/site-capture", () => ({
  DESKTOP: {},
  MOBILE: {},
  capturePage: crawlerMocks.capturePage,
  withBrowser: crawlerMocks.withBrowser,
}));
vi.mock("@/lib/site-pages", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/site-pages")>();
  return {
    ...actual,
    readRobots: crawlerMocks.readRobots,
    readSitemapPages: crawlerMocks.readSitemapPages,
    pickSitePages: (...args: Parameters<typeof actual.pickSitePages>) => {
      crawlerMocks.observedQueue = actual.pickSitePages(...args);
      return crawlerMocks.returnObservedQueue ? crawlerMocks.observedQueue : [];
    },
  };
});

import { cmoSiteIndexSchema } from "./cmo-site-index";
import {
  cmoReadsSitePages,
  cmoSiteFacts,
  cmoSitePageName,
  cmoSitePageNote,
  cmoSitePagesContext,
  cmoSitePagesDue,
  cmoWriterSitePages,
  documentCmoSitePages,
  preCrawlCmoSiteDigest,
  sanitizeCmoPageSummary,
  stripRepeatedSiteChrome,
} from "./cmo-site-pages.service";

describe("cmoSitePagesDue", () => {
  const read = (startedAt: string, queue: string[] = [], pages = 1) => ({
    startedAt,
    queue,
    pages: Array.from({ length: pages }, () => ({
      url: "https://acme.io/",
      title: "Acme",
      summary: "",
      facts: [],
      name: "home",
      readAt: startedAt,
      desktopFileId: null,
      phoneFileId: null,
      noteFileId: null,
    })),
  });

  it("reads a site never read, and goes on with one left half read", () => {
    const now = new Date("2026-11-22T10:00:00Z");
    expect(cmoSitePagesDue(null, now)).toBe(true);
    expect(
      cmoSitePagesDue(read("2026-11-22T09:00:00Z", ["https://acme.io/a"]), now),
    ).toBe(true);
  });

  it("reads the site again from the 14th, before the 15th's Brand Brain refresh", () => {
    const index = read("2026-11-02T10:00:00Z");
    expect(cmoSitePagesDue(index, new Date("2026-11-13T23:00:00Z"))).toBe(
      false,
    );
    expect(cmoSitePagesDue(index, new Date("2026-11-14T00:10:00Z"))).toBe(true);
  });

  it("does not read a site again within a week of the last reading", () => {
    expect(
      cmoSitePagesDue(
        read("2026-11-10T10:00:00Z"),
        new Date("2026-11-14T10:00:00Z"),
      ),
    ).toBe(false);
  });

  it("tries a reading that kept no page again after six hours", () => {
    const empty = read("2026-11-22T03:00:00Z", [], 0);
    expect(cmoSitePagesDue(empty, new Date("2026-11-22T08:00:00Z"))).toBe(
      false,
    );
    expect(cmoSitePagesDue(empty, new Date("2026-11-22T09:30:00Z"))).toBe(true);
  });
});

describe("cmoSitePageName", () => {
  it("names a page by its path, home for the homepage, never twice", () => {
    expect(cmoSitePageName("https://acme.io/", new Set())).toBe("home");
    expect(cmoSitePageName("https://acme.io/blog/Launch", new Set())).toBe(
      "blog-launch",
    );
    expect(
      cmoSitePageName("https://acme.io/blog/launch", new Set(["blog-launch"])),
    ).toBe("blog-launch-2");
  });
});

describe("cmoSitePageNote", () => {
  it("leads with the address, summary and facts, then the page's words", () => {
    const note = cmoSitePageNote(
      {
        url: "https://acme.io/pricing",
        title: "Plans",
        summary: "Three plans for small teams.",
        facts: ["Starter $9 a month", "Pro $29 a month"],
        desktopFileId: "f-desk",
        phoneFileId: null,
      },
      "Plans\n\n\n\nStarter $9",
    );
    expect(note).toBe(
      [
        "# Plans",
        "",
        "https://acme.io/pricing",
        "",
        "Three plans for small teams.",
        "",
        "- Starter $9 a month",
        "- Pro $29 a month",
        "",
        "Screenshots (brand pictures for visualFileIds): desktop f-desk",
        "",
        "## The page's words",
        "",
        "Plans",
        "",
        "Starter $9",
      ].join("\n"),
    );
  });
});

describe("cmoSitePagesContext", () => {
  const page = (path: string, summary: string, noteFileId: string | null) => ({
    url: `https://acme.io${path}`,
    title: "Acme",
    summary,
    facts: [],
    name: "page",
    readAt: "2026-11-22T00:00:00Z",
    desktopFileId: null,
    phoneFileId: null,
    noteFileId,
  });

  it("keeps hosted user listings out of strategy context and pillar evidence", () => {
    const pages = [
      {
        ...page("/profile", "A user's page: sample listing", null),
        facts: ["User price"],
      },
      { ...page("/plans", "Team plans", null), facts: ["Team price"] },
    ];
    expect(cmoSitePagesContext(pages, true)).toEqual({
      complete: true,
      pages: ["/plans: Team plans"],
    });
    expect(cmoSiteFacts(pages)).toEqual(["Team price"]);
  });

  it("lists each page in one short line with its note, at most 30", () => {
    const pages = [
      page("/pricing", "Three plans for small teams.", "note-1"),
      page("/about", "x".repeat(200), null),
      ...Array.from({ length: 45 }, (_, index) => page(`/p${index}`, "", null)),
    ];
    const context = cmoSitePagesContext(pages, false);
    expect(context.pages[0]).toBe(
      "/pricing: Three plans for small teams. (note note-1)",
    );
    expect(context.pages[1]).toHaveLength("/about: ".length + 80);
    expect(context.pages[2]).toBe("/p0: Acme");
    expect(context.pages).toHaveLength(30);
    expect(context).toMatchObject({ complete: false, more: 17 });
  });
});

describe("cmoReadsSitePages", () => {
  it("hands the pillar check each page's first facts, each once", () => {
    const page = (facts: string[]) => ({ facts }) as never;
    expect(
      cmoSiteFacts([
        page(["Pro is $49 a year", "a", "b", "c", "dropped"]),
        page(["Pro is $49 a year", "Free preview"]),
      ]),
    ).toEqual(["Pro is $49 a year", "a", "b", "c", "Free preview"]);
  });

  it("is cmo-v20's, not cmo-v15's", () => {
    expect(cmoReadsSitePages("cmo-v20")).toBe(true);
    expect(cmoReadsSitePages("cmo-v15")).toBe(false);
  });
});

describe("documentCmoSitePages", () => {
  it("backs off when robots disallows the homepage instead of queuing it again", async () => {
    crawlerMocks.returnObservedQueue = true;
    onTestFinished(() => {
      crawlerMocks.returnObservedQueue = false;
    });
    crawlerMocks.findCusoForBot.mockResolvedValue({
      projectId: "project-1",
      websiteUrl: "https://acme.io/",
    });
    crawlerMocks.cusoDrive.mockResolvedValue({});
    crawlerMocks.readCmoResearchJson.mockResolvedValueOnce(null);
    crawlerMocks.readRobots.mockResolvedValueOnce({
      allows: () => false,
      sitemaps: [],
    });
    crawlerMocks.readSitemapPages.mockResolvedValueOnce([]);
    crawlerMocks.capturePage.mockClear();
    crawlerMocks.saveCmoResearchFile.mockClear();
    crawlerMocks.withBrowser.mockImplementation(
      async (fn: (browser: unknown) => Promise<void>) => fn({}),
    );
    await documentCmoSitePages("bot-1");
    expect(crawlerMocks.capturePage).not.toHaveBeenCalled();
    expect(crawlerMocks.saveCmoResearchFile).toHaveBeenCalledTimes(1);
  });

  it("preserves the owner's explicit websiteUrl locale prefix when picking pages", async () => {
    crawlerMocks.observedQueue = [];
    crawlerMocks.findCusoForBot.mockResolvedValue({
      projectId: "project-1",
      websiteUrl: "https://example.test/fr/",
    });
    crawlerMocks.cusoDrive.mockResolvedValue({});
    crawlerMocks.readCmoResearchJson.mockResolvedValue(null);
    crawlerMocks.readRobots.mockResolvedValue({
      allows: () => true,
      sitemaps: [],
    });
    crawlerMocks.readSitemapPages.mockResolvedValue([]);
    crawlerMocks.capturePage.mockResolvedValue({
      onSiteLinks: [
        "https://example.test/fr/offers",
        "https://example.test/en/offers",
        "https://example.test/de/offers",
      ],
    });
    crawlerMocks.withBrowser.mockImplementation(
      async (fn: (browser: unknown) => Promise<void>) => fn({}),
    );

    await documentCmoSitePages("bot-1");

    expect(crawlerMocks.readRobots).toHaveBeenCalledWith(
      "https://example.test",
    );
    expect(crawlerMocks.readSitemapPages).toHaveBeenCalledWith(
      "https://example.test",
      expect.anything(),
    );
    expect(
      crawlerMocks.observedQueue.filter((url) => url.endsWith("/offers")),
    ).toEqual(["https://example.test/fr/offers"]);
  });

  it("never wipes saved pages when an entire re-read fails and preserves prior snapshots of transiently failed pages", async () => {
    const priorHome = {
      url: "https://acme.io/",
      title: "Acme",
      summary: "Home",
      facts: ["Starter $9"],
      name: "home",
      readAt: "2026-10-01T00:00:00.000Z",
      desktopFileId: "d1",
      phoneFileId: "p1",
      noteFileId: "n1",
    };
    const priorPricing = {
      url: "https://acme.io/pricing",
      title: "Pricing",
      summary: "Plans",
      facts: ["Pro $49"],
      name: "pricing",
      readAt: "2026-10-01T00:00:00.000Z",
      desktopFileId: "d2",
      phoneFileId: "p2",
      noteFileId: "n2",
    };
    const removedPage = {
      url: "https://acme.io/old-page",
      title: "Old",
      summary: "Removed",
      facts: [],
      name: "old-page",
      readAt: "2026-10-01T00:00:00.000Z",
      desktopFileId: null,
      phoneFileId: null,
      noteFileId: null,
    };

    crawlerMocks.findCusoForBot.mockResolvedValue({
      projectId: "project-1",
      websiteUrl: "https://acme.io/",
    });
    crawlerMocks.cusoDrive.mockResolvedValue({});
    crawlerMocks.readRobots.mockResolvedValue({
      allows: () => true,
      sitemaps: [],
    });
    crawlerMocks.withBrowser.mockImplementation(
      async (fn: (browser: unknown) => Promise<void>) => fn({}),
    );

    // Case 1: Full site outage during monthly re-read (every capture returns null).
    crawlerMocks.returnObservedQueue = true;
    crawlerMocks.saveCmoResearchFile.mockClear();
    crawlerMocks.readCmoResearchJson.mockResolvedValueOnce({
      data: {
        startedAt: "2026-10-01T00:00:00.000Z",
        queue: [],
        pages: [priorHome, priorPricing],
      },
    });
    crawlerMocks.readSitemapPages.mockResolvedValueOnce([]);
    crawlerMocks.capturePage.mockResolvedValue(null);

    const outageNow = new Date("2026-12-08T10:00:00Z");
    await documentCmoSitePages("bot-1", outageNow);
    expect(crawlerMocks.saveCmoResearchFile).toHaveBeenCalledTimes(1);
    const outageSaved = JSON.parse(
      (crawlerMocks.saveCmoResearchFile.mock.calls[0]?.[2] as Buffer).toString(
        "utf8",
      ),
    ) as {
      startedAt: string;
      queue: string[];
      pages: { url: string }[];
      failedAttemptAt?: string;
    };
    expect(outageSaved.pages.map((p) => p.url)).toEqual([
      "https://acme.io/",
      "https://acme.io/pricing",
    ]);
    expect(outageSaved.failedAttemptAt).toBe(outageNow.toISOString());
    // Backs off for 6 hours instead of reopening a browser every 10 minutes.
    expect(
      cmoSitePagesDue(outageSaved as never, new Date("2026-12-08T12:00:00Z")),
    ).toBe(false);
    expect(
      cmoSitePagesDue(outageSaved as never, new Date("2026-12-08T17:00:00Z")),
    ).toBe(true);

    // Case 2: Partial re-read where /pricing fails transiently while / was already read.
    crawlerMocks.saveCmoResearchFile.mockClear();
    crawlerMocks.readCmoResearchJson.mockResolvedValueOnce({
      data: {
        startedAt: "2026-12-08T09:00:00.000Z",
        queue: ["https://acme.io/pricing", "https://acme.io/blog/news"],
        pages: [
          { ...priorHome, readAt: "2026-12-08T09:05:00.000Z" },
          priorPricing,
          { ...priorPricing, url: "https://acme.io/blog/news", name: "news" },
          removedPage,
        ],
      },
    });
    crawlerMocks.capturePage.mockResolvedValue(null);

    await documentCmoSitePages("bot-1", new Date("2026-12-08T10:00:00Z"));
    expect(crawlerMocks.saveCmoResearchFile).toHaveBeenCalledTimes(1);
    const savedBuf = crawlerMocks.saveCmoResearchFile.mock
      .calls[0]?.[2] as Buffer;
    const savedIndex = JSON.parse(savedBuf.toString("utf8")) as {
      pages: { url: string }[];
    };
    // Fresh home kept, transiently failed /pricing kept from prior snapshot, truly removed /old-page pruned.
    expect(savedIndex.pages.map((p) => p.url)).toEqual([
      "https://acme.io/",
      "https://acme.io/pricing",
      "https://acme.io/blog/news",
    ]);
    crawlerMocks.returnObservedQueue = false;
  });
});

describe("preCrawlCmoSiteDigest", () => {
  it("uses the supplied locale as the starting page when the root is blocked", async () => {
    crawlerMocks.returnObservedQueue = true;
    onTestFinished(() => {
      crawlerMocks.returnObservedQueue = false;
    });
    const result = await preCrawlCmoSiteDigest("https://acme.io/fr/", {
      readRobots: async () => ({
        allows: (path) => path !== "/",
        sitemaps: [],
      }),
      readSitemapPages: async () => [],
      fetchHtml: async (url) => ({ url, html: "Bienvenue" }),
    });
    expect(result?.discoveredUrls).toEqual(["https://acme.io/fr"]);
    expect(result?.digest).toContain("Bienvenue");
  });

  it("respects a robots opt-out before fetching the first page", async () => {
    const fetchHtml = vi.fn(async () => null);
    const result = await preCrawlCmoSiteDigest("https://acme.io/", {
      readRobots: async () => ({ allows: () => false, sitemaps: [] }),
      readSitemapPages: async () => [],
      fetchHtml,
    });
    expect(result).toBeNull();
    expect(fetchHtml).not.toHaveBeenCalled();
  });

  it("rejects off-site redirects and counts the same final page only once", async () => {
    crawlerMocks.returnObservedQueue = true;
    onTestFinished(() => {
      crawlerMocks.returnObservedQueue = false;
    });
    const result = await preCrawlCmoSiteDigest("https://acme.io/", {
      readRobots: async () => ({ allows: () => true, sitemaps: [] }),
      readSitemapPages: async () => ["/pricing", "/clients"],
      fetchHtml: async (url) =>
        url.endsWith("/pricing")
          ? { url: "https://other.example/", html: "Other company" }
          : { url: "https://www.acme.io/?tracking=id", html: "Home" },
    });
    expect(result?.pages).toHaveLength(1);
    expect(result?.digest).not.toContain("Other company");
    expect(result?.digest).not.toContain("tracking=id");
  });

  it("abandons a stalled robots read at the pre-crawl deadline", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const pending = preCrawlCmoSiteDigest("https://acme.io/", {
      timeoutMs: 500,
      readRobots: () => new Promise(() => {}),
      fetchHtml: async () => null,
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toBeNull();
  });

  it("keeps room for evidence even when the directory alone exceeds the digest", async () => {
    crawlerMocks.returnObservedQueue = true;
    onTestFinished(() => {
      crawlerMocks.returnObservedQueue = false;
    });
    const fetched: string[] = [];
    const result = await preCrawlCmoSiteDigest("https://acme.io", {
      maxPages: 2,
      maxDigestChars: 900,
      readRobots: async () => ({ allows: () => true, sitemaps: [] }),
      readSitemapPages: async () => [
        "/services/product-0",
        ...Array.from({ length: 44 }, (_, i) => `/service-${i}`),
      ],
      fetchHtml: async (url) => {
        fetched.push(url);
        return { url, html: `<main>Real evidence ${"x".repeat(800)}</main>` };
      },
    });
    expect(fetched).toEqual([
      "https://acme.io/",
      "https://acme.io/services/product-0",
    ]);
    expect(result?.digest.length).toBeLessThanOrEqual(900);
    expect(result?.directory.length).toBeGreaterThan(900);
    expect(result?.digest.match(/Real evidence/g)).toHaveLength(2);
  });

  it("discovers 2nd-hop hub subpages and linked first-party subdomains within the char budget", async () => {
    crawlerMocks.returnObservedQueue = true;
    const htmlByUrl: Record<string, string> = {
      "https://acme.io/": `<html><head><title>Acme Home</title></head><body>
        <nav>
          <a href="/products">Products</a>
          <a href="https://docs.acme.io/">Docs</a>
        </nav>
        <main><h1>Acme Platform</h1><p>Unified workflow automation for teams.</p></main>
      </body></html>`,
      "https://acme.io/products": `<html><head><title>Acme Products</title></head><body>
        <main>
          <h1>Products</h1>
          <a href="/products/webhooks">Webhooks</a>
          <a href="https://studio.acme.io/builder">Studio Builder</a>
          <p>Explore our product modules.</p>
        </main>
      </body></html>`,
      "https://docs.acme.io/": `<html><head><title>Acme Docs</title></head><body>
        <main>
          <h1>API Reference</h1>
          <a href="https://docs.acme.io/sdk/typescript">TypeScript SDK</a>
          <p>REST and GraphQL endpoints with 99.99% SLA.</p>
        </main>
      </body></html>`,
      "https://acme.io/products/webhooks": `<html><head><title>Webhooks</title></head><body>
        <main><h1>Signed Webhooks</h1><p>Real-time delivery with automatic exponential backoff.</p></main>
      </body></html>`,
      "https://studio.acme.io/builder": `<html><head><title>Studio Builder</title></head><body>
        <main><h1>Visual Builder</h1><p>Drag-and-drop multi-step automations.</p></main>
      </body></html>`,
      "https://docs.acme.io/sdk/typescript": `<html><head><title>TypeScript SDK</title></head><body>
        <main><h1>TypeScript SDK</h1><p>Typed client for Node 26 and edge runtimes.</p></main>
      </body></html>`,
    };

    const result = await preCrawlCmoSiteDigest("https://acme.io/", {
      timeoutMs: 5_000,
      maxDigestChars: 1_800,
      readRobots: async () => ({ allows: () => true, sitemaps: [] }),
      readSitemapPages: async () => [],
      fetchHtml: async (url) => {
        const html = htmlByUrl[url];
        return html ? { url, html } : null;
      },
    });

    crawlerMocks.returnObservedQueue = false;
    expect(result).not.toBeNull();
    expect(result!.digest.length).toBeLessThanOrEqual(1_800);
    expect(result!.discoveredUrls).toContain(
      "https://acme.io/products/webhooks",
    );
    expect(result!.discoveredUrls).toContain("https://studio.acme.io/builder");
    expect(result!.discoveredUrls).toContain(
      "https://docs.acme.io/sdk/typescript",
    );
    expect(result!.directory).toContain("https://docs.acme.io/");
  });

  it("fails open and returns null when the site is unreachable or throws", async () => {
    const result = await preCrawlCmoSiteDigest("https://down.example/", {
      timeoutMs: 2_000,
      readRobots: async () => {
        throw new Error("network down");
      },
      readSitemapPages: async () => {
        throw new Error("timeout");
      },
      fetchHtml: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(result).toBeNull();
  });

  it("strips select/option/dialog dropdown bloat and repeated chrome across 3+ crawled pages", async () => {
    crawlerMocks.returnObservedQueue = true;
    const sharedNav =
      "Free shipping over $75\nSkip to content\nCookie preferences";
    const htmlByUrl: Record<string, string> = {
      "https://shop.example/": `<html><body>
        <nav><a href="/products">Products</a><a href="/pricing">Pricing</a></nav>
        <p>${sharedNav.replace(/\n/g, "</p><p>")}</p>
        <select name="country"><option>Afghanistan AFN</option><option>Albania ALL</option><option>Algeria DZD</option></select>
        <dialog open><p>Subscribe for 10% off modal noise</p></dialog>
        <main><h1>Merino Runners</h1><p>Breathable everyday knit shoes .</p></main>
      </body></html>`,
      "https://shop.example/products": `<html><body>
        <p>${sharedNav.replace(/\n/g, "</p><p>")}</p>
        <select name="currency"><option>USD $</option><option>EUR €</option></select>
        <main><h1>Catalog</h1><p>Water-repellent uppers with sugarcane midsoles .</p></main>
      </body></html>`,
      "https://shop.example/pricing": `<html><body>
        <p>${sharedNav.replace(/\n/g, "</p><p>")}</p>
        <main><h1>Pricing</h1><p>Starts at $98 with 30-day wear test .</p></main>
      </body></html>`,
    };
    const result = await preCrawlCmoSiteDigest("https://shop.example/", {
      timeoutMs: 5_000,
      maxDigestChars: 4_000,
      readRobots: async () => ({ allows: () => true, sitemaps: [] }),
      readSitemapPages: async () => [
        "https://shop.example/products",
        "https://shop.example/pricing",
      ],
      fetchHtml: async (url) => {
        const html = htmlByUrl[url];
        return html ? { url, html } : null;
      },
    });
    crawlerMocks.returnObservedQueue = false;
    expect(result).not.toBeNull();
    expect(result!.digest).not.toContain("Afghanistan AFN");
    expect(result!.digest).not.toContain("Subscribe for 10% off modal noise");
    expect(result!.digest).not.toContain("Free shipping over $75");
    expect(result!.digest).not.toContain("Cookie preferences");
    expect(result!.digest).toContain("Breathable everyday knit shoes.");
    expect(result!.digest).toContain("Starts at $98 with 30-day wear test.");
  });
});

describe("cmo-v38 site-crawl writer fuel helpers", () => {
  it("stripRepeatedSiteChrome drops >=60% repeated short lines, leaked HTML attributes, and fixes punctuation spacing", () => {
    const pages = [
      {
        url: "https://northwind.example/",
        text: [
          "Sign in",
          "Start free trial",
          'class="fixed inset-0 backdrop-blur-lg z-50" fetchpriority="high" src="/hero.png"',
          "Automated invoices in 4 seconds , zero spreadsheets .",
        ].join("\n"),
      },
      {
        url: "https://northwind.example/pricing",
        text: [
          "Sign in",
          "Start free trial",
          "Pro plan is $49/month with unlimited seats .",
        ].join("\n"),
      },
      {
        url: "https://northwind.example/customers",
        text: [
          "Sign in",
          "Start free trial",
          "Operations teams cut close time from 6 days to 1 day .",
        ].join("\n"),
      },
    ];
    const cleaned = stripRepeatedSiteChrome(pages);
    expect(cleaned.get("https://northwind.example/")).toBe(
      "Automated invoices in 4 seconds, zero spreadsheets.",
    );
    expect(cleaned.get("https://northwind.example/pricing")).toBe(
      "Pro plan is $49/month with unlimited seats.",
    );
    expect(cleaned.get("https://northwind.example/customers")).toBe(
      "Operations teams cut close time from 6 days to 1 day.",
    );
  });

  it("cmoWriterSitePages filters out hosted user pages while keeping first-party site pages", () => {
    const pages = [
      {
        url: "https://northwind.example/pricing",
        title: "Pricing",
        summary: "$49/mo",
        facts: ["$49/mo"],
        signatureLines: ["Close the books before lunch."],
        name: "pricing",
        readAt: "2026-12-14T00:00:00.000Z",
        desktopFileId: null,
        phoneFileId: null,
        noteFileId: null,
      },
      {
        url: "https://northwind.example/u/alex",
        title: "Alex's profile",
        summary: "A user's page: Alex's public profile",
        facts: [],
        name: "u-alex",
        readAt: "2026-12-14T00:00:00.000Z",
        desktopFileId: null,
        phoneFileId: null,
        noteFileId: null,
      },
      {
        url: "https://northwind.example/users/sam",
        title: "Sam's page",
        summary: "A user's page: Sam's hosted workspace",
        facts: [],
        name: "users-sam",
        readAt: "2026-12-14T00:00:00.000Z",
        desktopFileId: null,
        phoneFileId: null,
        noteFileId: null,
      },
    ];
    const kept = cmoWriterSitePages(pages);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toContain("/pricing:");
    expect(kept.join("\n")).not.toContain("/u/alex");
    expect(kept.join("\n")).not.toContain("/users/sam");

    const parsed = cmoSiteIndexSchema.parse({
      startedAt: "2026-12-14T00:00:00.000Z",
      queue: [],
      pages: [pages[0]!],
    });
    expect(parsed.pages[0]?.signatureLines).toEqual([
      "Close the books before lunch.",
    ]);
  });

  it("stripRepeatedSiteChrome normalizes spaced punctuation in both passes so repeated chrome lines are stripped", () => {
    const pages = [
      {
        url: "https://northwind.example/",
        text: "Home . Pricing . Docs\nClose every month in one afternoon .",
      },
      {
        url: "https://northwind.example/pricing",
        text: "Home . Pricing . Docs\nStarter plan is $0/month .",
      },
      {
        url: "https://northwind.example/docs",
        text: "Home . Pricing . Docs\nWire approvals run over signed webhooks .",
      },
    ];
    const cleaned = stripRepeatedSiteChrome(pages);
    expect(cleaned.get("https://northwind.example/")).toBe(
      "Close every month in one afternoon.",
    );
    expect(cleaned.get("https://northwind.example/pricing")).toBe(
      "Starter plan is $0/month.",
    );
    expect(cleaned.get("https://northwind.example/docs")).toBe(
      "Wire approvals run over signed webhooks.",
    );
  });

  it("sanitizeCmoPageSummary trims, drops empties, clips >160 chars, and caps at 3 signatureLines without dropping the page", () => {
    const oversized = `  ${"Long line ".repeat(22)}  `;
    const sanitized = sanitizeCmoPageSummary({
      purpose: "pricing",
      summary: "  Three clear plans for finance teams.  ",
      facts: ["  Starter is $0/mo  ", ""],
      signatureLines: [
        "   ",
        oversized,
        "  Close the books before lunch.  ",
        "Every wire rule is auditable.",
        "Fourth extra line that should be dropped",
      ],
    });
    expect(sanitized.purpose).toBe("pricing");
    expect(sanitized.summary).toBe("Three clear plans for finance teams.");
    expect(sanitized.facts).toEqual(["Starter is $0/mo"]);
    expect(sanitized.signatureLines).toHaveLength(3);
    expect(sanitized.signatureLines?.[0]?.length).toBeLessThanOrEqual(160);
    expect(sanitized.signatureLines?.[1]).toBe("Close the books before lunch.");
    expect(sanitized.signatureLines?.[2]).toBe("Every wire rule is auditable.");
  });
});
