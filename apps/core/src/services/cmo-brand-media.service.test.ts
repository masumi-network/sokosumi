import type { BrandBrain } from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { SiteVideo } from "@/lib/site-capture";
import { UnusableSiteVideoError } from "@/lib/site-video";
import { coreLogEvents, expectCoreLogWhys } from "@/test/core-log";

const db = vi.hoisted(() => ({
  workspace: { findUnique: vi.fn() },
  fileResource: { findUnique: vi.fn() },
  fileProjectLink: { findFirst: vi.fn(), findMany: vi.fn() },
}));
const logo = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("@/services/cmo-brand-visual.service", () => ({
  refreshCmoBrandLogo: logo.refresh,
}));
const files = vi.hoisted(() => ({
  put: vi.fn(),
  list: vi.fn(),
  head: vi.fn(),
  reserve: vi.fn(),
  activate: vi.fn(),
  updateFileMetadata: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ default: db }));
const redis = vi.hoisted(() => ({
  client: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
}));
vi.mock("@/lib/redis", () => ({ getRedisClient: redis.client }));
const lane = vi.hoisted(() => ({ isEval: vi.fn(async () => false) }));
vi.mock("@/lib/evals/eval-lane-lookup", () => ({
  isEvalProjectNow: lane.isEval,
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), BLOB_READ_WRITE_TOKEN: "t" }),
  };
});
vi.mock("@vercel/blob", () => ({
  put: files.put,
  list: files.list,
  head: files.head,
}));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: vi.fn(),
}));
vi.mock("@/services/file-catalog.service", () => ({
  reserveDriveUploadResource: files.reserve,
  activateDriveUploadResource: files.activate,
}));
vi.mock("@/services/file-metadata.service", () => ({
  updateFileMetadata: files.updateFileMetadata,
}));
const cuso = vi.hoisted(() => ({ findForBot: vi.fn() }));
vi.mock("@/services/cmo-cuso.service", () => ({
  cmoRunnerUserId: async () => "user-1",
  findCusoForBot: cuso.findForBot,
}));
const net = vi.hoisted(() => ({
  /** Answers a URL in place of the picture every fetch gets otherwise. */
  respond: {
    fn: null as
      | ((url: string, init: { maxResponseBytes: number }) => Response)
      | null,
  },
}));
vi.mock("@sokosumi/net", () => ({
  ssrfSafeFetch: async (url: string, init: { maxResponseBytes: number }) =>
    net.respond.fn?.(url, init) ??
    new Response(new Uint8Array([1, 2, 3]), {
      headers: { "content-type": "image/jpeg" },
    }),
}));
const probe = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/lib/site-video", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-video")>()),
  probeSiteVideo: probe.run,
}));
const site = vi.hoisted(() => ({
  robots: vi.fn(),
  sitemap: vi.fn(),
  /** A host whose capture throws, as a browser that died does. */
  dies: { host: "" },
  /** Set when Chromium does not start. */
  noBrowser: { on: false },
  phoneShot: { buffer: null as Buffer | null },
  /** The videos a page plays, per URL. */
  videosForUrl: {
    fn: null as ((url: string) => SiteVideo[]) | null,
  },
  /** Optional per-URL image override for capture tests. */
  imagesForUrl: {
    fn: null as
      | ((
          url: string,
        ) => { url: string; width: number; height: number; alt: string }[])
      | null,
  },
}));
vi.mock("@/lib/site-pages", () => ({
  readRobots: site.robots,
  readSitemapPages: site.sitemap,
}));
vi.mock("@/lib/site-capture", () => ({
  DESKTOP: { width: 1440, height: 900 },
  MOBILE: { width: 390, height: 844 },
  withBrowser: async (work: (browser: unknown) => unknown) => {
    if (site.noBrowser.on) throw new Error("Failed to launch the browser");
    return work({});
  },
  capturePage: async (
    _browser: unknown,
    url: string,
    viewport?: { sections?: number; fullScreens?: number; scale?: number },
  ) => {
    const own = new URL(url).hostname === "acme.io";
    if (new URL(url).hostname === site.dies.host) {
      throw new Error("Protocol error: Target closed");
    }
    return {
      url: url.endsWith("/moved-home") ? "https://acme.io/" : url,
      title: "Acme",
      screenshot:
        (viewport?.scale && site.phoneShot.buffer) || Buffer.from("shot"),
      images: site.imagesForUrl.fn
        ? site.imagesForUrl.fn(url)
        : own
          ? [
              {
                url: "https://acme.io/sneaker.jpg",
                width: 1200,
                height: 900,
                alt: "Red sneaker on white",
              },
            ]
          : [],
      videos: site.videosForUrl.fn?.(url) ?? [],
      links: own
        ? [
            {
              url: "https://acme.io/pricing",
              text: "Pricing",
              place: "header",
            },
            { url: "https://acme.io/login", text: "Log in", place: "header" },
          ]
        : [],
      ...(viewport?.fullScreens ? { fullPage: Buffer.from("full") } : {}),
      sections: viewport?.sections
        ? [
            {
              kind: "pricing",
              title: "Plans: Starter & Pro",
              screenshot: Buffer.from("section"),
            },
          ]
        : [],
    };
  },
}));

import {
  CMO_OWNER_LOGO_FILES,
  captureCmoBrandMedia,
  captureCmoHomepage,
  cmoBrandMedia,
  cmoBrandPictureFileIds,
  cmoCompetitorPages,
  cmoOwnerLogoFileIds,
  cmoOwnPages,
  isCmoPeopleOrAvatarPicture,
  isNonSoftwareBrand,
  listCmoBrandPictures,
  listCmoBrandVideos,
  listCmoChangeablePictures,
  readCmoBrandLogo,
  readCmoBrandLogoMetadata,
  scheduleCmoBrandMedia,
  scheduleMissingCmoBrandIndex,
  videoFallbackPictureIds,
} from "./cmo-brand-media.service";

const finding = (sourceUrl: string) => ({
  point: "A finding.",
  evidence: "fact" as const,
  confidence: "high" as const,
  sourceUrl,
});

function brain(extra: Partial<BrandBrain>): BrandBrain {
  return {
    summary: "Acme sells rockets.",
    voice: { tone: "Direct", do: [], dont: [], examples: [] },
    audience: [],
    products: [],
    offers: [],
    competitors: [],
    alternatives: [],
    channels: [],
    profile: {},
    questions: [],
    ...extra,
  };
}

describe("cmoOwnPages", () => {
  it("takes the homepage, then one cited pricing, product and customers page", () => {
    const pages = cmoOwnPages(
      "https://www.acme.io/start",
      brain({
        offers: [
          {
            name: "Pro",
            what: "A rocket",
            price: "$49",
            url: "https://acme.io/pricing?plan=pro",
          },
        ],
        profile: {
          company: {
            answer: "Rockets.",
            findings: [
              finding("https://acme.io/about"),
              finding("https://acme.io/features/launch"),
              finding("https://acme.io/customers"),
              finding("https://elsewhere.example/pricing"),
              finding("https://acme.io/blog/post"),
            ],
            openQuestions: [],
          },
        },
      }),
    );
    expect(pages).toEqual([
      { label: "Home", url: "https://www.acme.io/" },
      { label: "Pricing", url: "https://acme.io/pricing" },
      { label: "Product", url: "https://acme.io/features/launch" },
      { label: "Customers", url: "https://acme.io/customers" },
      { label: "About", url: "https://acme.io/about" },
      { label: "Blog", url: "https://acme.io/blog/post" },
    ]);
  });

  it("fills in the pages the site links and lists, the section's own page first", () => {
    const pages = cmoOwnPages("https://acme.io", brain({}), [
      "https://acme.io/blog/why-our-pricing-changed",
      "https://acme.io/login",
      "https://acme.io/plans",
      "https://acme.io/blog",
      "https://acme.io/docs/api/authentication",
      "https://acme.io/docs",
      "https://other.example/about",
    ]);
    expect(pages).toEqual([
      { label: "Home", url: "https://acme.io/" },
      { label: "Pricing", url: "https://acme.io/plans" },
      { label: "Blog", url: "https://acme.io/blog" },
      { label: "Docs", url: "https://acme.io/docs" },
    ]);
  });

  it("never reads an about page as pricing, and tries /pricing when none was cited", () => {
    const pages = cmoOwnPages(
      "https://acme.io",
      brain({
        profile: {
          company: {
            answer: "Rockets.",
            findings: [finding("https://acme.io/about")],
            openQuestions: [],
          },
        },
      }),
    );
    expect(pages).toEqual([
      { label: "Home", url: "https://acme.io/" },
      { label: "Pricing", url: "https://acme.io/pricing" },
      { label: "About", url: "https://acme.io/about" },
    ]);
  });
});

describe("cmoCompetitorPages", () => {
  it("captures each competitor's homepage, at most eight", () => {
    const pages = cmoCompetitorPages(
      brain({
        competitors: [
          { name: "No link" },
          ...Array.from({ length: 10 }, (_, index) => ({
            name: `Rival ${index}`,
            url: `https://rival${index}.example/product?ref=x`,
          })),
        ],
      }),
    );
    expect(pages).toHaveLength(8);
    expect(pages[0]).toEqual({
      name: "Rival 0",
      url: "https://rival0.example/",
    });
  });
});

const ORG = "drive/organizations/org-1/Brand research";

function researchFile(id: string, path: string, displayName?: string) {
  return { resource: { id, sourceId: `${ORG}/${path}`, displayName } };
}

describe("isCmoPeopleOrAvatarPicture", () => {
  it("flags About/Team pages, headshot/avatar URLs, and staff role alt text", () => {
    expect(
      isCmoPeopleOrAvatarPicture({
        pageLabel: "About",
        url: "https://nmkr.io/img/photo.jpg",
        alt: "Photo",
      }),
    ).toBe(true);
    expect(
      isCmoPeopleOrAvatarPicture({
        url: "https://nmkr.io/assets/team/alice.jpg",
        alt: "Alice",
      }),
    ).toBe(true);
    expect(
      isCmoPeopleOrAvatarPicture({
        url: "https://nmkr.io/uploads/headshot-01.jpg",
        alt: "",
      }),
    ).toBe(true);
    expect(
      isCmoPeopleOrAvatarPicture({
        alt: "Patrick Tobler, CEO and Co-Founder",
      }),
    ).toBe(true);
    expect(
      isCmoPeopleOrAvatarPicture({
        alt: "Team member headshot",
      }),
    ).toBe(true);
  });

  it("keeps product, dashboard, and generic brand scene photos", () => {
    expect(
      isCmoPeopleOrAvatarPicture({
        pageLabel: "Home",
        url: "https://nmkr.io/img/studio-dashboard.png",
        alt: "NMKR Studio minting dashboard",
      }),
    ).toBe(false);
    expect(
      isCmoPeopleOrAvatarPicture({
        alt: "team at work",
      }),
    ).toBe(false);
    expect(
      isCmoPeopleOrAvatarPicture({
        pageLabel: "Product",
        url: "https://acme.io/img/red-sneaker.jpg",
        alt: "Red sneaker on white",
      }),
    ).toBe(false);
  });
});

describe("captureCmoBrandMedia", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cuso.findForBot.mockResolvedValue({
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "ws-1",
      websiteUrl: "https://acme.io",
      brandBrain: brain({
        competitors: [{ name: "Rival Co", url: "https://rival.example/x" }],
      }),
    });
    db.workspace.findUnique.mockResolvedValue({ organizationId: "org-1" });
    db.fileProjectLink.findFirst.mockResolvedValue(null);
    db.fileProjectLink.findMany.mockResolvedValue([]);
    db.fileResource.findUnique.mockResolvedValue({ metadataRevision: 3 });
    files.put.mockImplementation(async (pathname: string) => ({
      url: `https://blob.example/${pathname}`,
    }));
    files.reserve.mockResolvedValue({ resourceId: "r", versionId: "v" });
    files.activate.mockImplementation(
      async ({ key }: { key: { pathname: string } }) => ({
        resourceId: `file:${key.pathname.split("/").pop()}`,
      }),
    );
    files.updateFileMetadata.mockResolvedValue({ status: "applied" });
    site.robots.mockResolvedValue({ allows: () => true, sitemaps: [] });
    site.sitemap.mockResolvedValue(["https://acme.io/about"]);
  });

  it("filters out team headshots, avatars, and About-page photos when saving Pictures", async () => {
    site.imagesForUrl.fn = (url: string) => {
      if (url.includes("/about")) {
        return [
          {
            url: "https://acme.io/img/founder-photo.jpg",
            width: 800,
            height: 800,
            alt: "Jane Doe",
          },
        ];
      }
      if (new URL(url).hostname === "acme.io") {
        return [
          {
            url: "https://acme.io/img/team/patrick.jpg",
            width: 900,
            height: 900,
            alt: "Patrick, CEO",
          },
          {
            url: "https://acme.io/img/red-sneaker.jpg",
            width: 900,
            height: 600,
            alt: "Red sneaker on white",
          },
        ];
      }
      return [];
    };
    try {
      await captureCmoBrandMedia("bot-1");
    } finally {
      site.imagesForUrl.fn = null;
    }

    const savedPictures = files.put.mock.calls
      .map(([pathname]) => pathname)
      .filter((pathname) => pathname.includes("/Pictures/"));
    expect(savedPictures).toEqual([
      `${ORG}/Pictures/01-red-sneaker-on-white.jpg`,
    ]);
  });

  it("leaves out a site picture the owner had taken out", async () => {
    await captureCmoBrandMedia("bot-1");
    const pictures = () =>
      files.put.mock.calls
        .map(([pathname]) => pathname as string)
        .filter((pathname) => pathname.includes("/Pictures/"));
    const [removed] = pictures().filter((path) => /\/\d+-/.test(path));
    expect(removed).toBeDefined();
    files.put.mockClear();
    db.fileProjectLink.findMany.mockResolvedValue([
      { resource: { sourceId: removed } },
    ]);
    await captureCmoBrandMedia("bot-1");
    expect(pictures()).not.toContain(removed);
  });

  it.each([
    {
      why: "whose words leave no slug",
      alts: ["青い瓶", "赤い靴", "工房"],
      removed: "01-page.jpg",
      saved: ["01-page.jpg", "02-page.jpg", "03-page.jpg"],
    },
    {
      why: "that share one name",
      alts: ["Acme", "Acme", "Blue bottle"],
      removed: "01-acme.jpg",
      saved: ["01-acme.jpg", "02-acme.jpg", "03-blue-bottle.jpg"],
    },
    {
      why: "beside the one taken out",
      alts: ["Red sneaker", "Acme", "Blue bottle"],
      removed: "02-red-sneaker.jpg",
      saved: ["02-acme.jpg", "03-blue-bottle.jpg"],
    },
  ])("keeps the site's pictures $why", async ({ alts, removed, saved }) => {
    site.imagesForUrl.fn = (url) =>
      url === "https://acme.io/"
        ? alts.map((alt, index) => ({
            url: `https://acme.io/${index}.jpg`,
            width: 1200,
            height: 900,
            alt,
          }))
        : [];
    onTestFinished(() => {
      site.imagesForUrl.fn = null;
    });
    db.fileProjectLink.findMany.mockResolvedValue([
      { resource: { sourceId: `${ORG}/Pictures/${removed}` } },
    ]);
    await captureCmoBrandMedia("bot-1");
    expect(
      files.put.mock.calls
        .map(([pathname]) => pathname as string)
        .filter((pathname) => pathname.includes("/Pictures/"))
        .map((pathname) => pathname.split("/").at(-1)),
    ).toEqual(saved);
  });

  it("keeps no phone shot of a page that drew nothing", async () => {
    const { default: sharp } = await import("sharp");
    site.phoneShot.buffer = await sharp({
      create: { width: 39, height: 84, channels: 3, background: "#f5f5f5" },
    })
      .jpeg()
      .toBuffer();
    try {
      await captureCmoBrandMedia("bot-1");
    } finally {
      site.phoneShot.buffer = null;
    }
    const saved = files.put.mock.calls.map(([pathname]) => pathname);
    expect(saved).toContain(`${ORG}/home.jpg`);
    expect(
      saved.filter(
        (path) => path.includes("-mobile") || path.includes("/Phone scrolls/"),
      ),
    ).toEqual([]);
  });

  it("an eval lane's Cuso reaches no real site: no robots, browser, logo or file", async () => {
    lane.isEval.mockResolvedValueOnce(true);
    await captureCmoBrandMedia("bot-1");
    expect(lane.isEval).toHaveBeenCalledWith("project-1");
    expect(site.robots).not.toHaveBeenCalled();
    expect(logo.refresh).not.toHaveBeenCalled();
    expect(files.put).not.toHaveBeenCalled();
  });

  it("saves each page, its sections and the pictures as the Project's files under Brand research", async () => {
    await captureCmoBrandMedia("bot-1");

    const saved = files.put.mock.calls.map(([pathname]) => pathname);
    expect(saved.sort()).toEqual(
      [
        // The homepage, the page its header links and the one its sitemap lists.
        ...["home", "pricing", "about"].flatMap((page) => [
          `${ORG}/${page}.jpg`,
          `${ORG}/${page}-mobile.jpg`,
          `${ORG}/Full pages/${page}.jpg`,
          // The page on a phone, three screens tall, for a video to scroll.
          `${ORG}/Phone scrolls/${page}.jpg`,
          `${ORG}/Sections/${page}-01-pricing-plans-starter-pro.jpg`,
        ]),
        `${ORG}/Competitors/rival-co.jpg`,
        `${ORG}/Pictures/01-red-sneaker-on-white.jpg`,
        `${ORG}/index.json`,
      ].sort(),
    );
    const index = files.put.mock.calls.find(([pathname]) =>
      pathname.endsWith("/index.json"),
    );
    expect(JSON.parse(String(index?.[1]))).toMatchObject({
      pages: [
        { name: "home", url: "https://acme.io/", title: "Acme" },
        { name: "pricing", url: "https://acme.io/pricing" },
        { name: "about", url: "https://acme.io/about" },
      ],
      sections: expect.arrayContaining([
        {
          name: "pricing-01-pricing-plans-starter-pro",
          title: "Plans: Starter & Pro",
          pageUrl: "https://acme.io/pricing",
        },
      ]),
    });
    // Each file is linked to Cuso's Project, so every member sees it there.
    const linked = files.updateFileMetadata.mock.calls.map(([input]) => input);
    expect(linked).toContainEqual(
      expect.objectContaining({
        workspaceId: "ws-1",
        resourceId: "file:01-red-sneaker-on-white.jpg",
        request: {
          expectedMetadataRevision: 3,
          confirmProjectIds: ["project-1"],
        },
      }),
    );
    expect(linked).toHaveLength(files.put.mock.calls.length);
  });

  describe("the site's videos", () => {
    const MP4 = Buffer.concat([
      Buffer.from([0, 0, 0, 32]),
      Buffer.from("ftypisom-the-rest", "latin1"),
    ]);
    const MOV = Buffer.concat([
      Buffer.from([0, 0, 0, 20]),
      Buffer.from("ftypqt  -the-rest", "latin1"),
    ]);
    const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    const video = (url: string, extra: Partial<SiteVideo> = {}): SiteVideo => ({
      url,
      pageUrl: "https://acme.io/",
      ...extra,
    });
    const typed = (body: Uint8Array, contentType: string, status = 200) =>
      new Response(status === 200 ? new Uint8Array(body) : null, {
        status,
        headers: { "content-type": contentType },
      });
    const savedVideos = () =>
      files.put.mock.calls
        .map(([pathname]) => pathname as string)
        .filter((pathname) => pathname.includes("/Videos/"))
        .sort();
    const savedIndex = () =>
      JSON.parse(
        String(
          files.put.mock.calls.find(([pathname]) =>
            pathname.endsWith("/index.json"),
          )?.[1],
        ),
      );

    beforeEach(() => {
      probe.run.mockResolvedValue({
        width: 1280,
        height: 720,
        durationSeconds: 12.5,
        hasAudio: true,
        poster: Buffer.from("poster"),
        frame: Buffer.from("frame"),
      });
      onTestFinished(() => {
        site.videosForUrl.fn = null;
        net.respond.fn = null;
      });
    });

    it("saves each video once with its two stills under Videos and names it in the index", async () => {
      site.videosForUrl.fn = (url) =>
        url === "https://acme.io/"
          ? [
              video("https://cdn.acme.io/demo.mp4?token=a", {
                title: "Product demo",
              }),
              // The same file under another token.
              video("https://cdn.acme.io/demo.mp4?token=b"),
            ]
          : url.endsWith("/pricing")
            ? [video("https://cdn.acme.io/loop", { pageUrl: url })]
            : [];
      const caps: number[] = [];
      net.respond.fn = (url, init) => {
        if (url.startsWith("https://cdn.acme.io/demo.mp4")) {
          caps.push(init.maxResponseBytes);
          return typed(MP4, "video/mp4; codecs=avc1");
        }
        // A CDN that does not name the type: the bytes say WebM.
        if (url === "https://cdn.acme.io/loop")
          return typed(WEBM, "application/octet-stream");
        return typed(new Uint8Array([1, 2, 3]), "image/jpeg");
      };

      await captureCmoBrandMedia("bot-1");

      expect(savedVideos()).toEqual([
        `${ORG}/Videos/01-product-demo-frame2.jpg`,
        `${ORG}/Videos/01-product-demo-poster.jpg`,
        `${ORG}/Videos/01-product-demo.mp4`,
        `${ORG}/Videos/video-02-frame2.jpg`,
        `${ORG}/Videos/video-02-poster.jpg`,
        `${ORG}/Videos/video-02.webm`,
      ]);
      expect(caps).toEqual([50 * 1024 * 1024]);
      const stored = (name: string) =>
        files.put.mock.calls.find(([pathname]) => pathname.endsWith(name));
      expect(stored("01-product-demo.mp4")?.[2]).toMatchObject({
        contentType: "video/mp4",
      });
      expect(stored("video-02.webm")?.[2]).toMatchObject({
        contentType: "video/webm",
      });
      expect(probe.run).toHaveBeenCalledWith(WEBM, "webm");
      expect(savedIndex().videos).toEqual([
        {
          name: "01-product-demo.mp4",
          title: "Product demo",
          pageUrl: "https://acme.io/",
          contentType: "video/mp4",
          durationSec: 12.5,
          width: 1280,
          height: 720,
          hasAudio: true,
        },
        {
          name: "video-02.webm",
          title: "",
          pageUrl: "https://acme.io/pricing",
          contentType: "video/webm",
          durationSec: 12.5,
          width: 1280,
          height: 720,
          hasAudio: true,
        },
      ]);
    });

    it("keeps at most eight videos a capture", async () => {
      site.videosForUrl.fn = (url) =>
        url === "https://acme.io/"
          ? Array.from({ length: 11 }, (_, index) =>
              video(`https://cdn.acme.io/clip-${index}.mp4`),
            )
          : [];
      net.respond.fn = (url) =>
        url.endsWith(".mp4")
          ? typed(MP4, "video/mp4")
          : typed(new Uint8Array([1, 2, 3]), "image/jpeg");

      await captureCmoBrandMedia("bot-1");

      expect(savedIndex().videos).toHaveLength(8);
    });

    it("leaves out a video that is refused, too large, not a video or broken, and keeps the capture", async () => {
      const warnings = expectCoreLogWhys(
        "warn",
        "Some of the site's videos were not kept",
        [
          "A video did not download, was not a video file, passed the size cap or did not decode",
        ],
      );
      const urls = [
        "page.mp4",
        "forbidden.mp4",
        "huge.mp4",
        "down.mp4",
        "junk.mp4",
        "broken.mp4",
      ].map((name) => `https://cdn.acme.io/${name}`);
      site.videosForUrl.fn = (url) =>
        url === "https://acme.io/" ? urls.map((clip) => video(clip)) : [];
      net.respond.fn = (url) => {
        if (url.endsWith("/page.mp4"))
          return typed(Buffer.from("<html>"), "text/html");
        if (url.endsWith("/forbidden.mp4")) return typed(MP4, "video/mp4", 403);
        // What the SSRF-safe fetch throws for a Content-Length or a body
        // past the cap: nothing of it is buffered.
        if (url.endsWith("/huge.mp4"))
          throw new Error("Response body exceeds maxResponseBytes (52428800)");
        if (url.endsWith("/down.mp4")) throw new Error("connect ETIMEDOUT");
        if (url.endsWith("/junk.mp4"))
          return typed(
            Buffer.from("not a video at all"),
            "binary/octet-stream",
          );
        if (url.endsWith("/broken.mp4")) return typed(MP4, "video/mp4");
        return typed(new Uint8Array([1, 2, 3]), "image/jpeg");
      };
      probe.run.mockRejectedValue(new UnusableSiteVideoError("corrupt"));

      await captureCmoBrandMedia("bot-1");

      expect(savedVideos()).toEqual([]);
      const index = savedIndex();
      expect(index.videos).toEqual([]);
      expect(index.pages).toHaveLength(3);
      expect(
        files.put.mock.calls.some(([pathname]) =>
          pathname.includes("/Pictures/"),
        ),
      ).toBe(true);
      expect(warnings[0]?.event).toMatchObject({
        operation: "cmo_brand_media",
        brandMedia: {
          step: "videos",
          videosSaved: 0,
          videosRefused: 6,
          refusal: "content_type",
        },
      });
    });

    it("goes by the bytes, never by the type a server declares", async () => {
      const warnings = expectCoreLogWhys(
        "warn",
        "Some of the site's videos were not kept",
        [
          "A video did not download, was not a video file, passed the size cap or did not decode",
        ],
      );
      const HTML = Buffer.from("<!doctype html><script>alert(1)</script>");
      const PLAYLIST = Buffer.from("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n");
      site.videosForUrl.fn = (url) =>
        url === "https://acme.io/"
          ? ["page.mp4", "playlist.mp4", "mislabelled.mp4"].map((name) =>
              video(`https://cdn.acme.io/${name}`),
            )
          : [];
      net.respond.fn = (url) => {
        if (url.endsWith("/page.mp4")) return typed(HTML, "video/mp4");
        if (url.endsWith("/playlist.mp4"))
          return typed(PLAYLIST, "video/mp4; codecs=avc1");
        if (url.endsWith("/mislabelled.mp4")) return typed(WEBM, "video/mp4");
        return typed(new Uint8Array([1, 2, 3]), "image/jpeg");
      };
      probe.run.mockClear();

      await captureCmoBrandMedia("bot-1");

      expect(probe.run.mock.calls).toEqual([[WEBM, "webm"]]);
      expect(savedVideos()).toEqual([
        `${ORG}/Videos/video-01-frame2.jpg`,
        `${ORG}/Videos/video-01-poster.jpg`,
        `${ORG}/Videos/video-01.webm`,
      ]);
      expect(
        files.put.mock.calls.find(([pathname]) =>
          pathname.endsWith("video-01.webm"),
        )?.[2],
      ).toMatchObject({ contentType: "video/webm" });
      expect(warnings[0]?.event).toMatchObject({
        brandMedia: {
          videosSaved: 1,
          videosRefused: 2,
          refusal: "content_type",
        },
      });
    });

    it("keeps a video ffmpeg could not measure, with the page's own poster as its still", async () => {
      const { default: sharp } = await import("sharp");
      const png = await sharp({
        create: { width: 8, height: 8, channels: 3, background: "#c00" },
      })
        .png()
        .toBuffer();
      site.videosForUrl.fn = (url) =>
        url === "https://acme.io/"
          ? [
              video("https://cdn.acme.io/tour.mov", {
                title: "Tour",
                posterUrl: "https://cdn.acme.io/tour.png",
                durationSec: 8,
                width: 1920,
                height: 1080,
              }),
            ]
          : [];
      net.respond.fn = (url) =>
        url.endsWith("/tour.mov")
          ? typed(MOV, "video/quicktime")
          : url.endsWith("/tour.png")
            ? typed(png, "image/png")
            : typed(new Uint8Array([1, 2, 3]), "image/jpeg");
      probe.run.mockRejectedValue(new Error("Set FFMPEG_PATH"));

      await captureCmoBrandMedia("bot-1");

      expect(savedVideos()).toEqual([
        `${ORG}/Videos/01-tour-poster.jpg`,
        `${ORG}/Videos/01-tour.mov`,
      ]);
      const poster = files.put.mock.calls.find(([pathname]) =>
        pathname.endsWith("01-tour-poster.jpg"),
      )?.[1] as Buffer;
      expect((await sharp(poster).metadata()).format).toBe("jpeg");
      expect(savedIndex().videos).toEqual([
        {
          name: "01-tour.mov",
          title: "Tour",
          pageUrl: "https://acme.io/",
          contentType: "video/quicktime",
          durationSec: 8,
          width: 1920,
          height: 1080,
          hasAudio: null,
        },
      ]);
    });
  });

  it("leaves out a file that cannot be saved twice and keeps the rest", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Some of the brand's research files could not be saved",
      ["Saving a capture file to the Project's Files failed twice"],
    );
    const put = files.put.getMockImplementation();
    files.put.mockImplementation(
      async (pathname: string, ...rest: unknown[]) => {
        if (pathname.endsWith("/Full pages/pricing.jpg")) {
          throw new Error("Vercel Blob: request failed");
        }
        return put?.(pathname, ...rest);
      },
    );
    await captureCmoBrandMedia("bot-1");
    const saved = files.put.mock.calls.map(([pathname]) => pathname);
    // Tried twice, then left out; the pages after it and the index are kept.
    expect(
      saved.filter((path) => path.endsWith("/Full pages/pricing.jpg")),
    ).toHaveLength(2);
    expect(saved).toContain(`${ORG}/Full pages/about.jpg`);
    expect(saved).toContain(`${ORG}/about-mobile.jpg`);
    expect(saved).toContain(`${ORG}/index.json`);
    expect(warnings[0]?.event).toMatchObject({
      operation: "cmo_brand_media_save",
      brandMedia: { failed: 1, folder: "/Full pages", bytes: 4 },
    });
  });

  it("still writes the index when the capture throws partway, and says where it stopped", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "The brand capture stopped partway",
      ["A step of the capture threw; what it saved before is kept"],
    );
    site.dies.host = "rival.example";
    try {
      await captureCmoBrandMedia("bot-1");
    } finally {
      site.dies.host = "";
    }
    const index = files.put.mock.calls.find(([pathname]) =>
      pathname.endsWith("/index.json"),
    );
    // The pages read before the browser died are kept and named.
    expect(JSON.parse(String(index?.[1])).pages).toHaveLength(3);
    expect(warnings[0]?.event).toMatchObject({
      operation: "cmo_brand_media",
      brandMedia: { step: "competitors", pagesRead: 3, ownPagesMissed: 0 },
      failure: { errorName: "Error" },
    });
  });

  it("says the browser did not start when Chromium fails to launch", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "The brand capture stopped partway",
      ["A step of the capture threw; what it saved before is kept"],
    );
    site.noBrowser.on = true;
    try {
      await captureCmoBrandMedia("bot-1");
    } finally {
      site.noBrowser.on = false;
    }
    expect(warnings[0]?.event).toMatchObject({
      brandMedia: { step: "browser", pagesRead: 0 },
    });
    expect(files.put.mock.calls.map(([pathname]) => pathname)).toEqual([
      `${ORG}/index.json`,
    ]);
  });

  it("reads only what robots.txt allows", async () => {
    site.robots.mockImplementation(async (origin: string) => ({
      allows: (path: string) =>
        new URL(origin).hostname === "acme.io" && path !== "/pricing",
      sitemaps: [],
    }));
    await captureCmoBrandMedia("bot-1");
    const saved = files.put.mock.calls.map(([pathname]) => pathname);
    expect(saved).toContain(`${ORG}/home.jpg`);
    expect(saved).toContain(`${ORG}/about.jpg`);
    expect(saved.filter((path) => /pricing\.|rival/.test(path))).toEqual([]);

    files.put.mockClear();
    site.robots.mockResolvedValue({ allows: () => false, sitemaps: [] });
    await captureCmoBrandMedia("bot-1");
    await captureCmoHomepage({
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "ws-1",
      websiteUrl: "https://acme.io",
    });
    // Only the index, which marks the site as read so it is not tried again.
    expect(files.put.mock.calls.map(([pathname]) => pathname)).toEqual([
      `${ORG}/index.json`,
    ]);
  });

  it("keeps one copy of a page two addresses lead to", async () => {
    // The site sends visitors of its old company page to the homepage.
    site.sitemap.mockResolvedValue(["https://acme.io/company/moved-home"]);
    await captureCmoBrandMedia("bot-1");
    const saved = files.put.mock.calls.map(([pathname]) => pathname);
    expect(saved.filter((path) => path.includes("/Full pages/"))).toEqual([
      `${ORG}/Full pages/home.jpg`,
      `${ORG}/Full pages/pricing.jpg`,
    ]);
    expect(saved.filter((path) => path.includes("about"))).toEqual([]);
  });

  it("logs a failed background capture without the page's words", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Could not capture the brand's pages for Cuso",
      ["The brand media capture threw"],
    );
    cuso.findForBot.mockRejectedValue(
      new Error("Page SENTINEL-PAGE our founder's story failed"),
    );
    scheduleCmoBrandMedia("bot-1");
    await vi.mocked(waitUntil).mock.calls[0]?.[0];
    expect(warnings[0]?.event).toMatchObject({
      operation: "cmo_brand_media",
      sokoBot: { id: "bot-1" },
      failure: { errorName: "Error" },
    });
    expect(JSON.stringify(coreLogEvents())).not.toContain("SENTINEL-PAGE");
  });

  it("reads the site's logo again only for a Project without logo files", async () => {
    // First lookup: a recent capture (none); second: logo files (none).
    db.fileProjectLink.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    await captureCmoBrandMedia("bot-1");
    expect(logo.refresh).toHaveBeenCalledTimes(1);

    logo.refresh.mockClear();
    db.fileProjectLink.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "logo-link" });
    await captureCmoBrandMedia("bot-1");
    expect(logo.refresh).not.toHaveBeenCalled();
  });

  it("starts the index for one Cuso a sync, the first without a page read", async () => {
    db.fileProjectLink.findMany.mockResolvedValueOnce([
      { projectId: "project-1" },
    ]);
    const now = new Date("2026-11-19T12:00:00Z");
    await scheduleMissingCmoBrandIndex(
      [
        { projectId: "project-1", sokoBotId: "bot-1" },
        { projectId: "project-2", sokoBotId: "bot-2" },
        { projectId: "project-3", sokoBotId: "bot-3" },
      ],
      now,
    );
    // Indexed means a page from the top down; a recent try waits six hours.
    expect(db.fileProjectLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            {
              resource: {
                sourceId: { contains: "/Brand research/Full pages/" },
              },
            },
            {
              updatedAt: { gte: new Date("2026-11-19T06:00:00Z") },
              resource: {
                sourceId: { contains: "/Brand research/" },
                NOT: [
                  { sourceId: { contains: "/Brand research/Site/" } },
                  // What the owner gave says nothing about the site.
                  {
                    sourceId: { contains: "/Brand research/Pictures/owner-" },
                  },
                  { sourceId: { contains: "/Brand research/Logo/owner-" } },
                ],
              },
            },
          ],
        }),
      }),
    );
    expect(vi.mocked(waitUntil)).toHaveBeenCalledTimes(1);
    await vi.mocked(waitUntil).mock.calls[0]?.[0];
    expect(cuso.findForBot).toHaveBeenCalledWith("bot-2");
  });

  it("does not capture again within minutes of the last capture", async () => {
    db.fileProjectLink.findFirst.mockResolvedValue({ id: "link-1" });
    await captureCmoBrandMedia("bot-1");
    expect(files.put).not.toHaveBeenCalled();
  });

  it("does not count the homepage shots or the logo hiring took as a recent capture", async () => {
    await captureCmoBrandMedia("bot-1");
    expect(db.fileProjectLink.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          resource: expect.objectContaining({
            NOT: [
              { sourceId: { endsWith: "/Brand research/home.jpg" } },
              { sourceId: { endsWith: "/Brand research/home-mobile.jpg" } },
              // The logo is read at hire too: a test copy's research saved
              // its essentials 26 seconds later and read only the homepage.
              { sourceId: { contains: "/Brand research/Logo/" } },
              { sourceId: { contains: "/Brand research/Site/" } },
              {
                sourceId: { contains: "/Brand research/Pictures/owner-" },
              },
              { sourceId: { contains: "/Brand research/Logo/owner-" } },
            ],
          }),
        }),
      }),
    );
  });

  it("captures the homepage on a desktop and a phone at hire, without research", async () => {
    await captureCmoHomepage({
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "ws-1",
      websiteUrl: "https://acme.io/start",
    });
    expect(files.put.mock.calls.map(([pathname]) => pathname).sort()).toEqual([
      `${ORG}/home-mobile.jpg`,
      `${ORG}/home.jpg`,
    ]);
  });
});

describe("the Project's brand research", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.fileProjectLink.findMany.mockResolvedValue([
      researchFile("f-home", "home.jpg"),
      researchFile("f-phone", "home-mobile.jpg"),
      researchFile("f-pricing", "pricing.jpg"),
      researchFile("f-pricing-full", "Full pages/pricing.jpg"),
      researchFile("f-plain-part", "Sections/home-02-section-how-it-works.jpg"),
      researchFile(
        "f-plans",
        "Sections/pricing-01-pricing-plans-starter-pro.jpg",
      ),
      researchFile("f-index", "index.json"),
      researchFile("f-rival", "Competitors/rival-co.jpg"),
      researchFile("f-new", "Pictures/01-red-sneaker.jpg"),
      // An earlier capture's first picture: the newer one replaced it.
      researchFile("f-old", "Pictures/01-blue-shoe.jpg"),
      researchFile("f-plain", "Pictures/picture-02.jpg"),
    ]);
    files.list.mockResolvedValue({
      blobs: [
        "home.jpg",
        "home-mobile.jpg",
        "pricing.jpg",
        "Full pages/pricing.jpg",
        "Sections/home-02-section-how-it-works.jpg",
        "Sections/pricing-01-pricing-plans-starter-pro.jpg",
        "index.json",
        "Competitors/rival-co.jpg",
        "Pictures/01-red-sneaker.jpg",
        "Pictures/picture-02.jpg",
      ].map((path) => ({
        pathname: `${ORG}/${path}`,
        url: `https://blob.example/${path}`,
        uploadedAt: new Date("2026-10-27T10:00:00Z"),
      })),
      hasMore: false,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          pages: [
            { name: "home", url: "https://acme.io/", title: "Acme" },
            { name: "pricing", url: "https://acme.io/plans", title: "Plans" },
          ],
          sections: [
            {
              name: "pricing-01-pricing-plans-starter-pro",
              title: "Plans: Starter & Pro",
              pageUrl: "https://acme.io/plans",
            },
          ],
        }),
      ),
    );
  });

  it("gives Cuso the page screenshots, the sections with the plain ones last, then the pictures", async () => {
    expect(await listCmoBrandPictures("project-1")).toEqual([
      {
        fileId: "f-home",
        alt: "Home page screenshot",
        kind: "page",
        phoneFileId: "f-phone",
        wideFileIds: ["f-home"],
      },
      {
        fileId: "f-pricing",
        alt: "Pricing page screenshot",
        kind: "page",
        wideFileIds: ["f-pricing", "f-plans"],
      },
      {
        fileId: "f-plans",
        alt: "Pricing cards, Pricing page: plans starter pro",
        kind: "section",
      },
      {
        fileId: "f-plain-part",
        alt: "Section, Home page: how it works",
        kind: "section",
      },
      { fileId: "f-new", alt: "red sneaker", kind: "photo" },
      { fileId: "f-plain", alt: "", kind: "photo" },
    ]);
    expect(db.fileProjectLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "project-1",
          state: "CONFIRMED",
        }),
      }),
    );
  });

  it("keeps every picture the owner gave beside the site's, whatever a capture saves", async () => {
    db.fileProjectLink.findMany.mockResolvedValue([
      researchFile("f-site", "Pictures/01-red-sneaker.jpg"),
      researchFile(
        "f-owner-1",
        "Pictures/owner-01ab.jpg",
        "Grüne Flasche 01.jpg",
      ),
      researchFile("f-owner-2", "Pictures/owner-01cd.jpg", "Blue bottle.jpg"),
    ]);
    const pictures = await listCmoBrandPictures("project-1");
    expect(pictures).toEqual([
      {
        fileId: "f-owner-1",
        alt: "Grüne Flasche 01",
        kind: "photo",
        fromOwner: true,
      },
      {
        fileId: "f-owner-2",
        alt: "Blue bottle",
        kind: "photo",
        fromOwner: true,
      },
      { fileId: "f-site", alt: "red sneaker", kind: "photo" },
    ]);
    // Taking one out never touches another whose name shares a number.
    expect(await cmoBrandPictureFileIds("project-1", "f-owner-1")).toEqual([
      "f-owner-1",
    ]);
    expect(await cmoBrandPictureFileIds("project-1", "f-site")).toEqual([
      "f-site",
    ]);
  });

  it("takes out every file of a site picture's slot, and no page or logo", async () => {
    expect(await cmoBrandPictureFileIds("project-1", "f-new")).toEqual([
      "f-new",
      "f-old",
    ]);
    expect(await cmoBrandPictureFileIds("project-1", "f-home")).toEqual([]);
  });

  it("uses the owner's logo alone while there is one", async () => {
    const site = [
      researchFile("s-logo", "Logo/logo.png"),
      researchFile("s-dark", "Logo/logo-dark.png"),
      researchFile("s-mark", "Logo/mark.png"),
    ];
    db.fileProjectLink.findMany.mockResolvedValue(site);
    expect(await readCmoBrandLogoMetadata("project-1")).toMatchObject({
      fileId: "s-logo",
      darkFileId: "s-dark",
    });
    db.fileProjectLink.findMany.mockResolvedValue([
      ...site,
      researchFile("o-logo", "Logo/owner-logo-main-ab12.png"),
    ]);
    expect(await readCmoBrandLogoMetadata("project-1")).toMatchObject({
      fileId: "o-logo",
      darkFileId: null,
    });
    expect(await cmoOwnerLogoFileIds("project-1")).toEqual(["o-logo"]);
    expect(
      await cmoOwnerLogoFileIds("project-1", CMO_OWNER_LOGO_FILES.srcDark),
    ).toEqual([]);
    expect(await listCmoChangeablePictures("project-1")).toMatchObject({
      logo: { fileId: "o-logo", fromOwner: true },
      logoOnDark: null,
    });
    db.fileProjectLink.findMany.mockResolvedValue([
      researchFile("o-logo", "Logo/owner-logo-main-ab12.png"),
      researchFile("o-white", "Logo/owner-logo-dark-cd34.png"),
    ]);
    expect(await listCmoChangeablePictures("project-1")).toMatchObject({
      logo: { fileId: "o-logo", fromOwner: true },
      logoOnDark: { fileId: "o-white", fromOwner: true },
    });
  });

  it("shows the owner's pictures first in a video, portraits included", () => {
    expect(
      videoFallbackPictureIds(
        [
          { fileId: "page", alt: "Home page screenshot", kind: "page" },
          { fileId: "team", alt: "Team headshot", kind: "photo" },
          {
            fileId: "mine",
            alt: "Founder headshot",
            kind: "photo",
            fromOwner: true,
          },
        ],
        { tall: false, limit: 3 },
      ),
    ).toEqual(["mine", "page"]);
  });

  it("offers a page with only its phone shot as that shot", async () => {
    db.fileProjectLink.findMany.mockResolvedValue([
      researchFile("f-phone", "home-mobile.jpg"),
    ]);
    expect(await listCmoBrandPictures("project-1")).toEqual([
      {
        fileId: "f-phone",
        alt: "Home on a phone page screenshot",
        kind: "page",
      },
    ]);
  });

  it("prioritizes real photos ahead of website screenshots for non-software brands", async () => {
    const restaurantBrain = brain({
      summary: "Haus Hiltl is Zurich's vegetarian restaurant and buffet.",
      products: ["Vegetarian buffet", "Catering"],
    });
    const coffeeBrain = brain({
      summary:
        "Blue Bottle Coffee roasts specialty whole-bean coffee for cafes and home brewers.",
      products: ["Whole-bean coffee", "Cafe espresso"],
    });
    const saasBrain = brain({
      summary:
        "Cal.com is open-source scheduling software and booking API for teams.",
      products: ["Scheduling API", "Team routing"],
    });

    expect(isNonSoftwareBrand(restaurantBrain)).toBe(true);
    expect(isNonSoftwareBrand(coffeeBrain)).toBe(true);
    expect(isNonSoftwareBrand(saasBrain)).toBe(false);

    const forRestaurant = await listCmoBrandPictures("project-1", {
      brain: restaurantBrain,
    });
    expect(
      forRestaurant.map((picture) => [picture.fileId, picture.kind]),
    ).toEqual([
      ["f-new", "photo"],
      ["f-plain", "photo"],
      ["f-home", "page"],
      ["f-pricing", "page"],
      ["f-plans", "section"],
      ["f-plain-part", "section"],
    ]);

    const forSaas = await listCmoBrandPictures("project-1", {
      brain: saasBrain,
    });
    expect(forSaas.map((picture) => [picture.fileId, picture.kind])).toEqual([
      ["f-home", "page"],
      ["f-pricing", "page"],
      ["f-plans", "section"],
      ["f-plain-part", "section"],
      ["f-new", "photo"],
      ["f-plain", "photo"],
    ]);

    // Physical products sold to a software audience still rank photos first.
    const workwearForDevs = brain({
      summary: "We sew workwear for software developers.",
      products: ["Handmade apparel", "Cotton jackets"],
    });
    expect(isNonSoftwareBrand(workwearForDevs)).toBe(true);
    const workwearImages = await listCmoBrandPictures("project-1", {
      brain: workwearForDevs,
    });
    expect(workwearImages[0]?.kind).toBe("photo");

    // Vertical SaaS serving physical/local buyers still ranks screenshots first.
    expect(
      isNonSoftwareBrand(
        brain({
          summary: "Booking platform for dental clinics.",
          products: ["Online scheduling dashboard", "SMS reminders"],
        }),
      ),
    ).toBe(false);
    expect(
      isNonSoftwareBrand(
        brain({
          summary: "POS app for restaurants and bakeries.",
          products: ["Table POS system"],
        }),
      ),
    ).toBe(false);
  });

  it("shows CMO the pages read, their sections, competitors and pictures from the Project's files", async () => {
    const stamp = new Date("2026-10-27T10:00:00Z").getTime();
    const media = await cmoBrandMedia({
      projectId: "project-1",
      websiteUrl: "https://acme.io",
      brain: brain({
        competitors: [{ name: "Rival Co", url: "https://rival.example/x" }],
      }),
    });
    expect(media).toEqual({
      capturedAt: "2026-10-27T10:00:00.000Z",
      pages: [
        {
          url: `https://blob.example/home.jpg?v=${stamp}`,
          fileId: "f-home",
          label: "Home",
          pageUrl: "https://acme.io/",
          device: "desktop",
          fullUrl: null,
        },
        {
          url: `https://blob.example/home-mobile.jpg?v=${stamp}`,
          fileId: "f-phone",
          label: "Home",
          pageUrl: "https://acme.io/",
          device: "mobile",
          fullUrl: null,
        },
        {
          url: `https://blob.example/pricing.jpg?v=${stamp}`,
          fileId: "f-pricing",
          label: "Pricing",
          // The address the capture read, from its index.
          pageUrl: "https://acme.io/plans",
          device: "desktop",
          fullUrl: `https://blob.example/Full pages/pricing.jpg?v=${stamp}`,
        },
      ],
      sections: [
        {
          url: `https://blob.example/Sections/home-02-section-how-it-works.jpg?v=${stamp}`,
          fileId: "f-plain-part",
          kind: "section",
          title: "how it works",
          pageLabel: "Home",
          pageUrl: "https://acme.io/",
        },
        {
          url: `https://blob.example/Sections/pricing-01-pricing-plans-starter-pro.jpg?v=${stamp}`,
          fileId: "f-plans",
          kind: "pricing",
          title: "Plans: Starter & Pro",
          pageLabel: "Pricing",
          pageUrl: "https://acme.io/plans",
        },
      ],
      competitors: [
        {
          url: `https://blob.example/Competitors/rival-co.jpg?v=${stamp}`,
          fileId: "f-rival",
          name: "Rival Co",
          pageUrl: "https://rival.example/",
        },
      ],
      pictures: [
        {
          url: `https://blob.example/Pictures/01-red-sneaker.jpg?v=${stamp}`,
          fileId: "f-new",
          alt: "red sneaker",
        },
        {
          url: `https://blob.example/Pictures/picture-02.jpg?v=${stamp}`,
          fileId: "f-plain",
          alt: "",
        },
      ],
      logos: { logo: null, dark: null, mark: null },
    });
  });

  it("is null before research saved anything", async () => {
    db.fileProjectLink.findMany.mockResolvedValue([]);
    expect(
      await cmoBrandMedia({
        projectId: "project-1",
        websiteUrl: "https://acme.io",
        brain: null,
      }),
    ).toBeNull();
    expect(files.list).not.toHaveBeenCalled();
  });

  it("shares the Blob listing until a linked research file is rewritten", async () => {
    const target = {
      projectId: "cache-project",
      websiteUrl: "https://acme.io",
      brain: null,
    };
    const home = researchFile("cache-home", "home.jpg");
    db.fileProjectLink.findMany.mockResolvedValue([
      { resource: { ...home.resource, contentRevision: 1 } },
    ]);

    const [first, concurrent] = await Promise.all([
      cmoBrandMedia(target),
      cmoBrandMedia(target),
    ]);
    expect(first?.pages).toHaveLength(1);
    expect(concurrent).toEqual(first);
    expect(await cmoBrandMedia(target)).toEqual(first);
    expect(files.list).toHaveBeenCalledTimes(1);

    db.fileProjectLink.findMany.mockResolvedValue([
      { resource: { ...home.resource, contentRevision: 2 } },
    ]);
    await cmoBrandMedia(target);
    expect(files.list).toHaveBeenCalledTimes(2);
  });

  it("uses a shared Blob listing with its original expiry across instances", async () => {
    const target = {
      projectId: "shared-cache-project",
      websiteUrl: "https://acme.io",
      brain: null,
    };
    const home = researchFile("shared-home", "home.jpg");
    const uploadedAt = "2026-10-27T10:00:00.000Z";
    const expiresAt = Date.now() + 10_000;
    db.fileProjectLink.findMany.mockResolvedValue([home]);
    redis.client.mockReturnValue({ get: redis.get, set: redis.set });
    onTestFinished(() => {
      redis.client.mockReset();
    });
    redis.get.mockResolvedValueOnce(
      JSON.stringify({
        expiresAt,
        blobs: [
          [
            home.resource.sourceId,
            { url: "https://blob.example/home.jpg", uploadedAt },
          ],
        ],
      }),
    );
    const first = await cmoBrandMedia(target);
    expect(first?.capturedAt).toBe(uploadedAt);
    expect(first?.pages[0]?.url).toBe(
      `https://blob.example/home.jpg?v=${Date.parse(uploadedAt)}`,
    );
    expect(files.list).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();

    const now = vi.spyOn(Date, "now").mockReturnValue(expiresAt);
    onTestFinished(() => {
      now.mockRestore();
    });
    redis.get.mockResolvedValueOnce(null);
    redis.set.mockResolvedValueOnce("OK");
    expect(await cmoBrandMedia(target)).toEqual(first);
    expect(files.list).toHaveBeenCalledOnce();
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringContaining(target.projectId),
      expect.any(String),
      "PX",
      30_000,
      "NX",
    );
  });

  it("returns the dark logo's fileId when research saved only logo-dark.png", async () => {
    db.fileProjectLink.findMany.mockResolvedValue([
      researchFile("f-dark-logo", "Logo/logo-dark.png"),
    ]);
    files.head.mockResolvedValue({ url: "https://blob.example/logo-dark.png" });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(new Uint8Array([9, 8, 7])));
    try {
      const result = await readCmoBrandLogo("project-1");
      expect(result.logo).toBeNull();
      expect(result.dark).toEqual(new Uint8Array([9, 8, 7]));
      expect(result.fileId).toBe("f-dark-logo");
      expect(result.darkFileId).toBe("f-dark-logo");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  describe("the site's videos", () => {
    const demo = {
      name: "01-product-demo.mp4",
      title: "Product demo",
      pageUrl: "https://acme.io/",
      contentType: "video/mp4",
      durationSec: 12.5,
      width: 1280,
      height: 720,
      hasAudio: true,
    };
    /** A capture whose index.json holds `index`, uploaded at its own time. */
    function withIndex(index: unknown, uploadedAt: string) {
      const paths = [
        "index.json",
        "home.jpg",
        "Videos/01-product-demo.mp4",
        "Videos/01-product-demo-poster.jpg",
        "Videos/01-product-demo-frame2.jpg",
        "Videos/video-02.webm",
        // An earlier capture's video the index no longer names.
        "Videos/01-old-teaser.mp4",
      ];
      db.fileProjectLink.findMany.mockImplementation(
        async ({
          where,
        }: {
          where: { resource: { sourceId: { contains: string } } };
        }) =>
          paths
            .map((path) => researchFile(`f:${path}`, path))
            .filter(({ resource }) =>
              resource.sourceId.includes(where.resource.sourceId.contains),
            ),
      );
      const blob = (path: string) => ({
        pathname: `${ORG}/${path}`,
        url: `https://blob.example/${uploadedAt}/${path}`,
        uploadedAt: new Date(uploadedAt),
      });
      files.list.mockResolvedValue({ blobs: paths.map(blob), hasMore: false });
      files.head.mockImplementation(async (pathname: string) =>
        blob(pathname.slice(ORG.length + 1)),
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(index)),
      );
    }

    it("lists each indexed video with its stills, and none the index does not name", async () => {
      withIndex(
        {
          pages: [],
          sections: [],
          videos: [
            demo,
            { ...demo, name: "video-02.webm", title: "", durationSec: null },
            // Named, but its file never saved.
            { ...demo, name: "03-missing.mp4" },
          ],
        },
        "2026-12-01T10:00:00Z",
      );

      expect(await listCmoBrandVideos("project-videos")).toEqual([
        {
          fileId: "f:Videos/01-product-demo.mp4",
          name: "01-product-demo.mp4",
          title: "Product demo",
          pageUrl: "https://acme.io/",
          contentType: "video/mp4",
          durationSec: 12.5,
          width: 1280,
          height: 720,
          posterFileId: "f:Videos/01-product-demo-poster.jpg",
          frameFileId: "f:Videos/01-product-demo-frame2.jpg",
        },
        {
          fileId: "f:Videos/video-02.webm",
          name: "video-02.webm",
          title: "",
          pageUrl: "https://acme.io/",
          contentType: "video/mp4",
          durationSec: null,
          width: 1280,
          height: 720,
          posterFileId: null,
          frameFileId: null,
        },
      ]);
    });

    it("shows CMO the videos with their stills", async () => {
      withIndex(
        { pages: [], sections: [], videos: [demo] },
        "2026-12-02T10:00:00Z",
      );
      const stamp = new Date("2026-12-02T10:00:00Z").getTime();
      const at = (path: string) =>
        `https://blob.example/2026-12-02T10:00:00Z/${path}?v=${stamp}`;

      const media = await cmoBrandMedia({
        projectId: "project-videos-shown",
        websiteUrl: "https://acme.io",
        brain: null,
      });

      expect(media?.videos).toEqual([
        {
          url: at("Videos/01-product-demo.mp4"),
          fileId: "f:Videos/01-product-demo.mp4",
          title: "Product demo",
          pageUrl: "https://acme.io/",
          contentType: "video/mp4",
          durationSec: 12.5,
          poster: {
            url: at("Videos/01-product-demo-poster.jpg"),
            fileId: "f:Videos/01-product-demo-poster.jpg",
          },
        },
      ]);
    });

    it("reads an index written before videos were kept: no videos, the pages as before", async () => {
      withIndex(
        {
          pages: [{ name: "home", url: "https://acme.io/", title: "Acme" }],
          sections: [],
        },
        "2026-12-03T10:00:00Z",
      );

      expect(await listCmoBrandVideos("project-old-index")).toEqual([]);
      const media = await cmoBrandMedia({
        projectId: "project-old-index",
        websiteUrl: "https://acme.io",
        brain: null,
      });
      expect(media).not.toHaveProperty("videos");
      expect(media?.pages.map((page) => page.label)).toEqual(["Home"]);
    });

    it("lists no videos when the index cannot be read", async () => {
      withIndex("not an index", "2026-12-04T10:00:00Z");
      expect(await listCmoBrandVideos("project-bad-index")).toEqual([]);
    });
  });
});
