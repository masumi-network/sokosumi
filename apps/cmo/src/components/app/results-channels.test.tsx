import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { cmoOverview, cmoStrategyVersion } from "../../test-fixtures/cmo";
import { ChannelsPage } from "./channels-page";
import { ResultsPage } from "./pages";

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const linkedin = {
  id: "c1",
  provider: "linkedin",
  handle: "acme",
  displayName: "Acme",
  status: "ACTIVE",
  personalProfile: false,
};

function results(patch: Parameters<typeof cmoOverview>[0]) {
  const overview = cmoOverview({
    ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
    updates: [],
    ...patch,
  });
  return text(
    renderToStaticMarkup(
      <ResultsPage
        overview={overview}
        compose={() => {}}
        openUpdate={() => {}}
        openView={() => {}}
        connectMeasurement={async () => ({ url: null, error: null })}
        ads={{
          loadAdCampaigns: async () => [],
          setAdCampaignStatus: async () => ({ overview: null, error: null }),
        }}
        onChange={() => {}}
      />,
    ),
  );
}

function withCalendar(
  entries: {
    channel: string;
    status: "draft" | "scheduled";
    date: string;
    notSent?: string;
  }[],
) {
  const base = cmoOverview().strategy;
  if (!base) throw new Error("The fixture has a strategy");
  const strategy = {
    ...base,
    calendar: entries.map((entry, index) => ({
      id: `p${index}`,
      // An approved month's social piece is a Social post.
      socialPostId: `p${index}`,
      title: `Post ${index + 1}`,
      format: "post",
      time: "09:00",
      draft: "Words.",
      ...entry,
    })),
  };
  return { strategy, approvedStrategy: strategy };
}

it("shows what goes out this week and when the first numbers arrive, before any number exists", () => {
  const html = results({
    channels: [linkedin],
    ...withCalendar([
      { channel: "linkedin", status: "scheduled", date: inDays(1) },
      { channel: "linkedin", status: "scheduled", date: inDays(3) },
      { channel: "linkedin", status: "scheduled", date: inDays(20) },
    ]),
    routines: [
      {
        key: "cmo-weekly-review",
        name: "Weekly review",
        when: "Mondays at 09:00",
        description: "",
        nextRunAt: new Date("2026-11-23T08:00:00Z"),
        timezone: "Europe/Berlin",
      },
    ],
  });
  expect(html).toContain("Going out in the next seven days: 2 posts");
  expect(html).toContain("Post 1");
  expect(html).not.toContain("Post 3");
  expect(html).toContain(
    "The first ones arrive with the weekly report on Monday 23 November at 09:00",
  );
  expect(html).not.toContain("nothing to chart");
});

it("says once that written posts wait for a network, with no tile row repeating the month", () => {
  const html = results({
    channels: [],
    posts: { draft: 2, scheduled: 0, published: 0, failed: 0 },
    ...withCalendar([
      { channel: "linkedin", status: "draft", date: inDays(1) },
      { channel: "linkedin", status: "draft", date: inDays(2) },
    ]),
  });
  expect(html).toContain("2 posts wait for LinkedIn.");
  expect(html).not.toContain("Waiting");
  expect(html).not.toContain("Drafts");
});

it("counts a post that did not go out apart from the written ones", () => {
  const month = withCalendar([
    { channel: "linkedin", status: "draft", date: inDays(-1) },
    { channel: "linkedin", status: "draft", date: inDays(1) },
  ]);
  const [failed, written] = month.strategy.calendar;
  if (!failed || !written) throw new Error("two entries");
  const calendar = [{ ...failed, notSent: "LinkedIn refused it." }, written];
  const strategy = { ...month.strategy, calendar };
  const html = results({
    channels: [linkedin],
    strategy,
    approvedStrategy: strategy,
  });
  expect(html).toContain("Written 1 ");
  expect(html).toContain("Didn&#x27;t go out 1");
});

it("counts as drafts only the written posts the plan makes", () => {
  const month = withCalendar([
    { channel: "linkedin", status: "draft", date: inDays(1) },
    { channel: "linkedin", status: "draft", date: inDays(2) },
    { channel: "linkedin", status: "draft", date: inDays(3) },
  ]);
  const unwritten = month.strategy.calendar.map((entry, index) =>
    index === 0
      ? { ...entry, status: "idea" as const, draft: undefined }
      : entry,
  );
  const calendar = { strategy: { ...month.strategy, calendar: unwritten } };
  const html = results({
    channels: [linkedin],
    // Core counts every Social post row: placeholders and posts beyond the plan.
    posts: { draft: 149, scheduled: 0, published: 0, failed: 0 },
    ...calendar,
    approvedStrategy: calendar.strategy,
    production: {
      ...cmoOverview().production,
      beyondPlan: ["p2"],
      parkedForChannel: [],
    },
  });
  expect(html).toContain("Written 1 ");
  expect(html).not.toContain("149");
});

it("links directly to Newsletter from Channels, and lists TikTok once, only where it can be connected", () => {
  const html = renderToStaticMarkup(
    <ChannelsPage
      overview={cmoOverview()}
      compose={() => {}}
      connect={async () => ({ url: null, error: null })}
      connectAds={async () => ({ url: null, error: null })}
      onChange={() => {}}
      openSeo={() => {}}
      openNewsletter={() => {}}
      connectMeasurement={async () => ({ url: null, error: null })}
    />,
  );
  expect(html).not.toContain("<b>TikTok</b>");
  expect(text(html)).toContain("Send from here");
  expect(text(html)).toContain("Open Newsletter");
  // Where Core lets TikTok connect, the row is the real one, once.
  const enabled = renderToStaticMarkup(
    <ChannelsPage
      overview={cmoOverview({ tiktokEnabled: true })}
      compose={() => {}}
      connect={async () => ({ url: null, error: null })}
      connectAds={async () => ({ url: null, error: null })}
      openNewsletter={() => {}}
      onChange={() => {}}
      openSeo={() => {}}
      connectMeasurement={async () => ({ url: null, error: null })}
    />,
  );
  expect(enabled.match(/<b>TikTok<\/b>/g)).toHaveLength(1);
  expect(text(enabled)).toContain("You confirm each video before it goes out.");
  expect(text(html)).not.toMatch(/coming soon/i);
});

it("draws the month by network: what is out of each network's posts", () => {
  const base = cmoOverview().strategy;
  if (!base) throw new Error("The fixture has a strategy");
  const entry = (
    id: string,
    channel: string,
    status: "published" | "scheduled",
  ) => ({ id, date: "2026-11-02", channel, title: id, format: "post", status });
  const html = renderToStaticMarkup(
    <ResultsPage
      overview={cmoOverview({
        ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
        updates: [],
        strategy: {
          ...base,
          calendar: [
            entry("a", "linkedin", "published"),
            entry("b", "linkedin", "scheduled"),
            entry("c", "linkedin", "scheduled"),
            entry("d", "x", "published"),
          ],
        },
      })}
      compose={() => {}}
      openUpdate={() => {}}
      openView={() => {}}
      connectMeasurement={async () => ({ url: null, error: null })}
      ads={{
        loadAdCampaigns: async () => [],
        setAdCampaignStatus: async () => ({ overview: null, error: null }),
      }}
      onChange={() => {}}
    />,
  );
  expect(html).toContain('aria-label="LinkedIn: 1 of 3 out"');
  expect(html).toContain('aria-label="X: 1 of 1 out"');
  expect(html).toContain(
    'aria-label="Out 2, Scheduled 2, Written 0, To make 0"',
  );
  // The longest bar is the network with the most posts.
  expect(html.indexOf("LinkedIn: 1 of 3")).toBeLessThan(
    html.indexOf("X: 1 of 1"),
  );
});

it("shows the month credit spend summary and breakdown link on Results", () => {
  const base = cmoOverview().strategy;
  if (!base) throw new Error("The fixture has a strategy");
  const overview = cmoOverview({
    ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
    strategy: {
      ...base,
      calendar: [
        {
          id: "a",
          date: "2026-11-02",
          channel: "linkedin",
          title: "Launch post",
          format: "post",
          status: "scheduled",
        },
      ],
    },
  });
  const html = renderToStaticMarkup(
    <ResultsPage
      overview={{
        ...overview,
        billing: {
          ...overview.billing,
          tier: "starter",
          interval: "month",
          status: "active",
          usage: {
            since: new Date("2026-11-01T00:00:00Z"),
            period: "billing_period",
            allowanceCredits: 10_000,
            usedCredits: 482,
            writingCredits: 120,
            picturesCredits: 222,
            picturesCount: 28,
            shortVideosCredits: 140,
            shortVideosCount: 10,
            talkingVideosCredits: 0,
            talkingVideosCount: 0,
            seoCredits: 0,
            seoCount: 0,
            otherCredits: 0,
          },
        },
      }}
      compose={() => {}}
      openUpdate={() => {}}
      openView={() => {}}
      connectMeasurement={async () => ({ url: null, error: null })}
      ads={{
        loadAdCampaigns: async () => [],
        setAdCampaignStatus: async () => ({ overview: null, error: null }),
      }}
      onChange={() => {}}
    />,
  );
  const plain = text(html);
  expect(plain).toContain("482 of 10,000 credits used this month");
  expect(plain).toContain("28 pictures, 10 short videos");
  expect(plain).toContain("See breakdown");
});

it("only promises active schedules that can go out", () => {
  const html = results({
    channels: [linkedin],
    ...withCalendar([
      { channel: "linkedin", status: "scheduled", date: inDays(1) },
      { channel: "x", status: "scheduled", date: inDays(1) },
      {
        channel: "linkedin",
        status: "scheduled",
        date: inDays(1),
        notSent: "Paused",
      },
    ]),
  });
  expect(html).toContain("Going out in the next seven days: 1 post");
  expect(html).toContain("Post 1");
  expect(html).not.toMatch(/Post [23]/);
});
