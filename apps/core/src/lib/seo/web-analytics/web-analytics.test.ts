import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ proxy: vi.fn() }));
vi.mock("@/clients/composio.client", () => ({
  projectComposioFetch: m.proxy,
  projectComposioResponse: async (value: unknown) => value,
}));

import { countedPages, WEB_ANALYTICS_ADAPTERS } from ".";

const account = { composioAccountId: "ca-1", entityId: "owner" };
const period = { from: "2026-01-01", to: "2026-01-28" };
const answer = (data: unknown, status = 200) =>
  m.proxy.mockResolvedValue({ status, data });
beforeEach(() => {
  m.proxy.mockReset();
});

describe("Vercel", () => {
  const site = { id: "team_a1/prj_b2", name: "shop", hosts: ["shop.test"] };

  it("does not show Vercel's rest group as a page or a referrer", async () => {
    m.proxy.mockImplementation(async (_path, { jsonBody }) => {
      if (jsonBody.endpoint.endsWith("/count"))
        return { status: 200, data: { data: { pageviews: 90, visitors: 40 } } };
      const by = jsonBody.parameters.find(
        (p: { name: string }) => p.name === "by",
      ).value;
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
    const report = await WEB_ANALYTICS_ADAPTERS.vercel_analytics.read(account, {
      site,
      ...period,
    });
    expect(report).toEqual({
      totals: { visitors: 40, visits: null, pageviews: 90 },
      pages: [
        { host: null, path: "/a", visitors: 3, visits: null, pageviews: 5 },
      ],
      sources: [{ source: null, visitors: 3, visits: null, pageviews: 5 }],
      sampled: false,
      limited: true,
    });
  });

  it("escapes a quote in a page path", async () => {
    answer({ data: [] });
    await WEB_ANALYTICS_ADAPTERS.vercel_analytics.read(account, {
      site,
      ...period,
      pages: [new URL("https://shop.test/it's")],
    });
    const { parameters } = m.proxy.mock.calls[0]![1].jsonBody;
    expect(parameters).toContainEqual({
      name: "filter",
      value: "requestPath in ('/it''s','/it''s/')",
      type: "query",
    });
  });

  it("lists the projects a one-team token can read", async () => {
    m.proxy.mockImplementation(async (_path, { jsonBody }) => {
      if (jsonBody.endpoint.endsWith("/teams"))
        return { status: 200, data: { teams: [{ id: "team_a1" }] } };
      if (
        !jsonBody.parameters.some((p: { name: string }) => p.name === "teamId")
      )
        return { status: 403, data: {} };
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
    expect(
      await WEB_ANALYTICS_ADAPTERS.vercel_analytics.sites(account),
    ).toEqual([{ id: "team_a1/prj_b2", name: "shop", hosts: [] }]);
  });
});

describe("Cloudflare", () => {
  const id = "a".repeat(32);
  const site = { id: `${id}/${id}`, name: "shop.test", hosts: ["shop.test"] };
  const read = (pages?: URL[]) =>
    WEB_ANALYTICS_ADAPTERS.cloudflare_analytics.read(account, {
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
    const { query } = m.proxy.mock.calls[0]![1].jsonBody.body;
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

describe("provider failures", () => {
  it.each([
    [401, "refused"],
    [402, "refused"],
    [429, "rate_limited"],
    [500, "failed"],
  ])("maps HTTP %i to %s", async (status, reason) => {
    answer({}, status);
    await expect(
      WEB_ANALYTICS_ADAPTERS.plausible.sites(account),
    ).rejects.toMatchObject({ reason });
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
