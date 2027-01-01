import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { url: URL; body: Record<string, string> | undefined };
const m = vi.hoisted(() => ({
  fetch: vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(),
}));
vi.mock("@sokosumi/net", () => ({ ssrfSafeFetch: m.fetch }));

import { expectCoreLog } from "@/test/core-log";
import {
  countedPages,
  readWebAnalytics,
  umamiSecret,
  WEB_ANALYTICS_ADAPTERS,
} from ".";
import { funnelStaysOn, pathVariants } from "./shared";

const KEY = "key-of-the-owner";
const period = { from: "2026-01-01", to: "2026-01-28" };
const respond = (reply: (call: Call) => { status?: number; data: unknown }) =>
  m.fetch.mockImplementation(async (url, init) => {
    const { status = 200, data } = reply({
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json(data, { status });
  });
const answer = (data: unknown, status = 200) =>
  respond(() => ({ status, data }));
beforeEach(() => {
  m.fetch.mockReset();
});

describe("Vercel", () => {
  const site = { id: "team_a1/prj_b2", name: "shop", hosts: ["shop.test"] };

  it("does not show Vercel's rest group as a page or a referrer", async () => {
    respond(({ url }) => {
      if (url.pathname.endsWith("/count"))
        return { status: 200, data: { data: { pageviews: 90, visitors: 40 } } };
      if (url.pathname.endsWith("/events/aggregate"))
        return {
          status: 200,
          data: {
            data: [
              { eventName: "signup", count: 4, visitors: 3 },
              { eventName: "Others", count: 9, visitors: 8 },
            ],
          },
        };
      const by = url.searchParams.get("by")!;
      return {
        status: 200,
        data: {
          data: [
            {
              [by]: by === "requestPath" ? "/a" : "",
              pageviews: 5,
              visitors: 3,
            },
            { [by]: "Others", pageviews: 85, visitors: 37 },
          ],
        },
      };
    });
    const report = await WEB_ANALYTICS_ADAPTERS.vercel_analytics.read(KEY, {
      site,
      ...period,
    });
    expect(report).toEqual({
      totals: { visitors: 40, visits: null, pageviews: 90 },
      pages: [
        { host: null, path: "/a", visitors: 3, visits: null, pageviews: 5 },
      ],
      sources: [{ source: null, visitors: 3, visits: null, pageviews: 5 }],
      events: [{ name: "signup", visitors: 3, count: 4 }],
      funnels: null,
      sampled: false,
      limited: true,
    });
  });

  it("keeps the traffic when the plan has no custom events", async () => {
    expectCoreLog("warn", "Events or a funnel could not be read.");
    respond(({ url }) =>
      url.pathname.endsWith("/events/aggregate")
        ? { status: 402, data: {} }
        : {
            data: url.pathname.endsWith("/count")
              ? { data: { pageviews: 2, visitors: 1 } }
              : { data: [] },
          },
    );
    const report = await WEB_ANALYTICS_ADAPTERS.vercel_analytics.read(KEY, {
      site,
      ...period,
    });
    expect(report).toMatchObject({ totals: { pageviews: 2 }, events: null });
  });

  it("escapes a quote in a page path", async () => {
    answer({ data: [] });
    await WEB_ANALYTICS_ADAPTERS.vercel_analytics.read(KEY, {
      site,
      ...period,
      pages: [new URL("https://shop.test/it's")],
    });
    expect(m.fetch.mock.calls[0]![0].searchParams.get("filter")).toBe(
      "requestPath in ('/it''s','/it''s/')",
    );
  });

  it("lists the projects a one-team token can read", async () => {
    respond(({ url }) => {
      if (url.pathname.endsWith("/teams"))
        return { status: 200, data: { teams: [{ id: "team_a1" }] } };
      if (!url.searchParams.has("teamId")) return { status: 403, data: {} };
      return {
        status: 200,
        data: {
          projects: [
            { id: "prj_b2", name: "shop", webAnalytics: { enabledAt: 1 } },
            {
              id: "prj_c3",
              name: "off",
              webAnalytics: { enabledAt: 1, disabledAt: 2 },
            },
          ],
        },
      };
    });
    expect(await WEB_ANALYTICS_ADAPTERS.vercel_analytics.sites(KEY)).toEqual([
      { id: "team_a1/prj_b2", name: "shop", hosts: [] },
    ]);
  });
});

describe("Cloudflare", () => {
  const id = "a".repeat(32);
  const site = { id: `${id}/${id}`, name: "shop.test", hosts: ["shop.test"] };
  const read = (pages?: URL[]) =>
    WEB_ANALYTICS_ADAPTERS.cloudflare_analytics.read(KEY, {
      site,
      ...period,
      pages,
    });

  it("reports an error that arrives with HTTP 200, and a hidden account, as refused", async () => {
    answer({ data: null, errors: [{ message: "not authorized" }] });
    await expect(read()).rejects.toMatchObject({ reason: "refused" });
    answer({ data: { viewer: { accounts: [] } }, errors: null });
    await expect(read()).rejects.toMatchObject({ reason: "refused" });
  });

  it("asks for each host with its own paths only, and never invents visitors", async () => {
    answer({
      data: {
        viewer: {
          accounts: [
            {
              totals: [],
              pages: [
                {
                  count: 20,
                  sum: { visits: 10 },
                  avg: { sampleInterval: 10 },
                  dimensions: { requestHost: "shop.test", requestPath: "/a" },
                },
              ],
              sources: [],
            },
          ],
        },
      },
    });
    const report = await read([
      new URL("https://shop.test/a"),
      new URL("https://blog.shop.test/b"),
    ]);
    const { query } = JSON.parse(String(m.fetch.mock.calls[0]![1].body));
    expect(query).toContain(
      'OR: [{requestHost_in: ["shop.test","www.shop.test"], requestPath_in: ["/a","/a/"]},{requestHost_in: ["blog.shop.test","www.blog.shop.test"], requestPath_in: ["/b","/b/"]}]',
    );
    expect(report).toMatchObject({
      totals: null,
      sampled: true,
      pages: [{ host: "shop.test", visitors: null, visits: 10, pageviews: 20 }],
    });
    // The whole site without a totals group is unmeasured, not zero traffic.
    expect((await read()).totals).toBeNull();
  });
});

const A = new URL("https://shop.test/a");
const FUNNEL = [
  { type: "page" as const, url: A.href },
  { type: "event" as const, name: "signup" },
];

describe("Plausible", () => {
  const site = { id: "shop.test", name: "shop.test", hosts: ["shop.test"] };

  it("reads goals, and counts each funnel step together with the steps before it", async () => {
    const filters: unknown[] = [];
    respond(({ body }) => {
      const query = body as unknown as Record<string, unknown[]>;
      if (query.metrics!.length === 1) {
        filters.push(query.filters);
        return {
          data: {
            results: [
              {
                metrics: [query.filters!.length === 1 ? 50 : 5],
                dimensions: [],
              },
            ],
          },
        };
      }
      return query.dimensions![0] === "event:goal"
        ? { data: { results: [{ metrics: [5, 7], dimensions: ["signup"] }] } }
        : { data: { results: [] } };
    });
    const report = await WEB_ANALYTICS_ADAPTERS.plausible.read(KEY, {
      site,
      ...period,
      pages: [A],
      funnelSteps: FUNNEL,
    });
    const page = ["has_done", ["is", "event:page", ["/a", "/a/"]]];
    expect(filters).toEqual([
      [page],
      [page, ["has_done", ["is", "event:goal", ["signup"]]]],
    ]);
    expect(report.events).toEqual([{ name: "signup", visitors: 5, count: 7 }]);
    expect(report.funnels).toEqual([
      {
        name: null,
        ordered: false,
        steps: [
          { type: "page", value: A.href, visitors: 50 },
          { type: "event", value: "signup", visitors: 5 },
        ],
      },
    ]);
  });
});

describe("Umami", () => {
  const id = "0b6c8a5e-1111-4222-8333-444455556666";
  const other = "0b6c8a5e-1111-4222-8333-444455557777";
  const site = { id, name: "shop", hosts: ["shop.test"] };
  const secret = umamiSecret("https://stats.test/umami/websites", KEY)!;
  const steps = [
    { type: "path", value: "/a/" },
    { type: "event", value: "signup" },
  ];
  const counted = (visitors: number[]) =>
    steps.map((step, index) => ({ ...step, visitors: visitors[index] }));

  it("finds the API behind a pasted address, and takes no plain http or sign-in address", () => {
    const api = (address: string) => {
      const value = umamiSecret(address, KEY);
      return value && JSON.parse(value).api;
    };
    expect(api("stats.test")).toBe("https://stats.test/api");
    expect(api("https://stats.test/umami/websites/x/events")).toBe(
      "https://stats.test/umami/api",
    );
    expect(api("https://cloud.umami.is/dashboard")).toBe(
      "https://api.umami.is/v1",
    );
    for (const bad of [
      "http://stats.test",
      "https://a:b@stats.test",
      "",
      "ftp://x",
    ])
      expect(api(bad)).toBeNull();
  });

  it("reads events, the saved funnels of the audit pages and one asked funnel", async () => {
    respond(({ url }) => {
      const path = url.pathname.slice(
        "/umami/api/websites/".length + id.length,
      );
      if (path === "/metrics/expanded") {
        const type = url.searchParams.get("type");
        expect(url.searchParams.get("path")).toBe("eq./a,/a/");
        const row = { visits: "2", visitors: "3" };
        return {
          data:
            type === "path"
              ? [
                  { name: "/a", pageviews: "1", ...row },
                  { name: "/a/", pageviews: "9", ...row },
                ]
              : type === "event"
                ? [{ name: "signup", pageviews: "4", ...row }]
                : [],
        };
      }
      if (path === "/funnels")
        return {
          data: {
            data: [
              { id, name: "Signup", parameters: { steps } },
              {
                id: other,
                name: "Private page",
                parameters: { steps: [{ type: "path", value: "/private" }] },
              },
              {
                id: other,
                name: "Events only",
                parameters: { steps: [{ type: "event", value: "x" }] },
              },
            ],
          },
        };
      if (path === `/funnels/${id}/stats`) return { data: counted([20, 2]) };
      if (path === "/funnels/stats") {
        // The spelling Umami counted more often.
        expect(JSON.parse(url.searchParams.get("steps")!)).toEqual(steps);
        return { data: counted([10, 1]) };
      }
      throw new Error(`Unexpected ${url.pathname}`);
    });
    const report = await WEB_ANALYTICS_ADAPTERS.umami.read(secret, {
      site,
      ...period,
      pages: [A],
      funnelSteps: FUNNEL,
    });
    expect(report.totals).toBeNull();
    expect(report.events).toEqual([{ name: "signup", visitors: 3, count: 4 }]);
    expect(report.funnels).toEqual([
      {
        name: null,
        ordered: true,
        steps: [
          { type: "page", value: A.href, visitors: 10 },
          { type: "event", value: "signup", visitors: 1 },
        ],
      },
      {
        name: "Signup",
        ordered: true,
        steps: [
          { type: "page", value: "/a/", visitors: 20 },
          { type: "event", value: "signup", visitors: 2 },
        ],
      },
    ]);
    for (const [url, init] of m.fetch.mock.calls) {
      expect(url.origin).toBe("https://stats.test");
      expect(url.href).not.toContain(KEY);
      expect(init).toMatchObject({
        redirect: "manual",
        headers: { Authorization: `Bearer ${KEY}` },
      });
    }
  });

  /** Answers every Umami read; `saved` and `stats` are the funnels. */
  const umamiReplies = (
    saved: { type: string; value: string }[][],
    stats: unknown,
    event: Record<string, unknown> = {},
  ) =>
    respond(({ url }) => {
      const { pathname } = url;
      if (pathname.endsWith("/funnels"))
        return {
          data: {
            data: saved.map((list) => ({
              id,
              name: "Saved",
              parameters: { steps: list },
            })),
          },
        };
      if (pathname.endsWith("/stats") && pathname.includes("/funnels/"))
        return { data: stats };
      const row = { visits: 2, visitors: 3, pageviews: 4 };
      if (pathname.endsWith("/stats")) return { data: row };
      return {
        data:
          url.searchParams.get("type") === "event"
            ? [
                { name: "signup", ...row },
                { name: "x", ...row, ...event },
              ]
            : [],
      };
    });
  const readPages = (...pages: URL[]) =>
    readWebAnalytics("umami", secret, { site, ...period, pages });

  it("leaves out a saved funnel that starts with an event or can match another page", async () => {
    const event = { type: "event", value: "signup" };
    const wild = { type: "path", value: "/w*" };
    const query = { type: "path", value: "/q" };
    umamiReplies(
      [
        [event, steps[0]!],
        [wild, event],
        [query, event],
      ],
      [],
    );
    const report = await readPages(
      A,
      new URL("https://shop.test/w*"),
      new URL("https://shop.test/q?id=1"),
    );
    expect(report.funnels).toEqual([]);
  });

  it("leaves out a saved funnel the owner changed between the two requests", async () => {
    expectCoreLog("warn", "Events or a funnel could not be read.");
    umamiReplies(
      [steps],
      [{ type: "path", value: "/private", visitors: 9 }, counted([9, 1])[1]],
    );
    expect((await readPages(A)).funnels).toEqual([]);
  });

  it.each(["x".repeat(501), "buy\u0000now", "\ud800"])(
    "leaves out an event that does not fit, and keeps the others and the traffic (%#)",
    async (name) => {
      umamiReplies([], [], { name });
      expect(await readPages(A)).toMatchObject({
        events: [{ name: "signup", visitors: 3, count: 4 }],
        limited: true,
      });
    },
  );

  it.each(["/\u0000", `/${"x".repeat(4096)}`])(
    "leaves out a page and a source that do not fit (%#)",
    async (name) => {
      const row = { visits: 2, visitors: 3, pageviews: 4 };
      respond(({ url }) => ({
        data: url.pathname.endsWith("/expanded")
          ? [
              { name: "/a", ...row },
              { name, ...row },
            ]
          : {},
      }));
      expectCoreLog("warn", "Events or a funnel could not be read.");
      const report = await readPages(A);
      expect(report.pages.map(({ path }) => path)).toEqual(["/a"]);
      expect(report.sources.map(({ source }) => source)).toEqual(["/a"]);
      expect(report.limited).toBe(true);
    },
  );

  it("drops an asked funnel when the server counted other steps", async () => {
    expectCoreLog("warn", "Events or a funnel could not be read.");
    umamiReplies(
      [],
      [
        { type: "path", value: "/other", visitors: 9 },
        { type: "event", value: "purchase", visitors: 1 },
      ],
    );
    const report = await readWebAnalytics("umami", secret, {
      site,
      ...period,
      pages: [A],
      funnelSteps: FUNNEL,
    });
    expect(report.funnels).toEqual([]);
  });

  it("drops a host that spells out the key only after it is decoded", async () => {
    const hidden = `%${KEY.charCodeAt(0).toString(16)}${KEY.slice(1)}.example`;
    answer({
      data: [
        { id, name: "Shop", domain: hidden },
        { id: other, name: "Blog", domain: "blog.test" },
      ],
    });
    const sites = await WEB_ANALYTICS_ADAPTERS.umami.sites(secret);
    expect(sites.map(({ hosts }) => hosts)).toEqual([[], ["blog.test"]]);
  });

  it.each([null, "", true])(
    "does not read the count %j as zero",
    async (bad) => {
      expectCoreLog("warn", "Events or a funnel could not be read.");
      umamiReplies([], [], { visitors: bad });
      expect((await readPages(A)).events).toBeNull();
    },
  );

  it("reports an address without an Umami API as refused, but keeps a rate limit", async () => {
    const sites = () => WEB_ANALYTICS_ADAPTERS.umami.sites(secret);
    m.fetch.mockRejectedValue(new Error("getaddrinfo ENOTFOUND"));
    await expect(sites()).rejects.toMatchObject({ reason: "refused" });
    answer({}, 404);
    await expect(sites()).rejects.toMatchObject({ reason: "refused" });
    answer({}, 429);
    await expect(sites()).rejects.toMatchObject({ reason: "rate_limited" });
  });
});

describe("provider requests", () => {
  it("sends the key to the provider's own address and follows no redirect", async () => {
    for (const [provider, host] of [
      ["plausible", "plausible.io"],
      ["vercel_analytics", "api.vercel.com"],
      ["cloudflare_analytics", "api.cloudflare.com"],
    ] as const) {
      m.fetch.mockReset();
      answer({});
      await WEB_ANALYTICS_ADAPTERS[provider].sites(KEY).catch(() => undefined);
      expect(m.fetch).toHaveBeenCalled();
      for (const [url, init] of m.fetch.mock.calls) {
        expect(url.origin).toBe(`https://${host}`);
        expect(url.href).not.toContain(KEY);
        expect(init).toMatchObject({
          redirect: "manual",
          headers: { Authorization: `Bearer ${KEY}` },
        });
      }
    }
  });

  it("keeps the key and the provider's text out of its errors", async () => {
    answer({ error: `bad ${KEY}` }, 401);
    const error = await WEB_ANALYTICS_ADAPTERS.plausible
      .sites(KEY)
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(`${error} ${(error as Error).stack}`).not.toContain(KEY);
  });

  it("drops an answer that holds the key, also in a name", async () => {
    const quotedKey = 'key"of\\owner';
    for (const key of [KEY, quotedKey]) {
      answer({ sites: [{ domain: `x ${key}` }] });
      await expect(
        WEB_ANALYTICS_ADAPTERS.plausible.sites(key),
      ).rejects.toMatchObject({ reason: "failed" });
    }
    answer({ data: [], [KEY]: 1 });
    await expect(
      WEB_ANALYTICS_ADAPTERS.umami.sites(umamiSecret("stats.test", KEY)!),
    ).rejects.toMatchObject({ reason: "refused" });
  });

  it("does not take a redirect for an answer", async () => {
    m.fetch.mockImplementation(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://evil.test" },
        }),
    );
    await expect(
      WEB_ANALYTICS_ADAPTERS.plausible.sites(KEY),
    ).rejects.toMatchObject({ reason: "failed" });
  });

  it.each([
    [401, "refused"],
    [402, "refused"],
    [429, "rate_limited"],
    [500, "failed"],
  ])("maps HTTP %i to %s", async (status, reason) => {
    answer({}, status);
    await expect(
      WEB_ANALYTICS_ADAPTERS.plausible.sites(KEY),
    ).rejects.toMatchObject({ reason });
  });
});

describe("page limits", () => {
  const event = { type: "event" as const, name: "signup" };
  const page = (url: string) => ({ type: "page" as const, url });
  const pages = [A.href, "https://shop.test/p?id=1"];

  it("keeps a page-limited funnel on people who saw an audit page", () => {
    expect(funnelStaysOn([page(A.href), event], pages)).toBe(true);
    expect(funnelStaysOn([event, page(A.href)], pages)).toBe(false);
    expect(funnelStaysOn([event, page(A.href)], pages, true)).toBe(true);
    // Providers count `/p` with every query.
    expect(funnelStaysOn([page(pages[1]!), event], pages)).toBe(false);
    expect(funnelStaysOn([page(A.href), page(pages[1]!)], pages)).toBe(false);
    expect(
      funnelStaysOn([event, page("https://shop.test/x")], pages, true),
    ).toBe(false);
  });

  it("takes one trailing slash as the same page, and two as another", () => {
    const variants = (path: string) =>
      pathVariants([new URL(path, "https://shop.test")]);
    expect(variants("/a/")).toEqual(["/a", "/a/"]);
    expect(variants("/a//")).toEqual(["/a//"]);
    expect(variants("/")).toEqual(["/"]);
  });
});

describe("countedPages", () => {
  const site = (hosts: string[]) => ({ id: "x", name: "x", hosts });
  const count = (...args: Parameters<typeof countedPages>) =>
    countedPages(...args).map(String);

  it("keeps a page on another host out of a site that names paths only", () => {
    const urls = ["https://www.shop.test/a", "https://blog.shop.test/a"];
    expect(count("plausible", site(["shop.test"]), urls)).toEqual([urls[0]]);
    expect(count("cloudflare_analytics", site(["shop.test"]), urls)).toEqual(
      urls,
    );
    // Unknown hosts: even one page host can be another site with the same paths.
    expect(count("vercel_analytics", site([]), [urls[0]!])).toEqual([]);
    expect(count("cloudflare_analytics", site([]), urls)).toEqual(urls);
  });
});
