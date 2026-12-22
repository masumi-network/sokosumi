import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { cmoOverview } from "../test-fixtures/cmo";
import { feedScreens, PhoneFeeds, proposalScreens } from "./phone-feeds";

// Meta ads are off (META_ADS_OFFERED); these cover the screens for when it is on.
vi.mock("@sokosumi/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/utils")>()),
  META_ADS_OFFERED: true,
}));

const piece = (id: string, patch: object = {}) => ({
  id,
  date: "2026-11-06",
  channel: "linkedin",
  format: "image",
  title: "Inside the test stand",
  status: "scheduled" as const,
  ...patch,
});

function feeds(
  calendar: ReturnType<typeof piece>[],
  patch: Parameters<typeof cmoOverview>[0] = {},
) {
  const overview = cmoOverview(patch);
  const strategy = overview.strategy;
  if (!strategy) throw new Error("The fixture has a strategy");
  return renderToStaticMarkup(
    <PhoneFeeds overview={overview} strategy={{ ...strategy, calendar }} />,
  );
}

it("shows a made post's own words and picture, and a placeholder only for one still to come", () => {
  const html = feeds(
    [
      piece("made", { draft: "Every engine runs on the test stand first." }),
      piece("coming", { status: "idea" as const }),
    ],
    {
      media: [
        { entryId: "made", kind: "image", url: "https://blob.example/a.jpg" },
      ],
    },
  );
  expect(html).toContain("Every engine runs on the test stand first.");
  expect(html).toContain('src="https://blob.example/a.jpg"');
  // The piece without words keeps its grey bars.
  expect(html).toContain("mw-line");
});

it("says a planned ad needs its account, once, instead of calling it optional", () => {
  const ad = piece("ad", {
    channel: "google_ads",
    format: "search_ad",
    status: "draft" as const,
  });
  const missing = feeds([ad], { adProviders: [] });
  expect(missing).toContain("Planned. Set up Google Ads in Channels");
  expect(missing).not.toContain("if you add");
  expect(missing).not.toContain("Optional");
  expect(feeds([ad], { adProviders: ["google_ads"] })).not.toContain(
    "Set up Google Ads",
  );
});

it("shows every network a month goes out on, a talking video on each of its networks, in their own words", () => {
  const html = feeds([
    piece("x1", { channel: "x", format: "post" }),
    piece("li1"),
    piece("ig1", { channel: "instagram", format: "carousel" }),
    piece("fb1", { channel: "facebook", format: "image" }),
    piece("v1", {
      channel: "instagram",
      format: "talking_video",
      alsoOn: ["youtube", "tiktok"],
    }),
    piece("nl", { channel: "newsletter", format: "issue" }),
  ]);
  for (const name of [
    "X",
    "LinkedIn",
    "Instagram",
    "Facebook",
    "YouTube",
    "TikTok",
    "Inbox",
  ]) {
    expect(html).toContain(`<b>${name}</b>`);
  }
  // Named, never counted (owner, 2026-11-23).
  expect(html).toContain("<figcaption>Reels");
  expect(html).toContain("<figcaption>YouTube Shorts");
  expect(html).toContain("<figcaption>TikToks");
  expect(html).not.toContain('class="num"');
});

it("shows a video's other shapes on their own networks before approval", () => {
  const screens = feedScreens([
    piece("sv", {
      channel: "tiktok",
      format: "video",
      alsoOn: ["instagram_feed", "youtube_video"],
    }),
  ]);
  expect(
    screens.flatMap((screen) =>
      screen.entries.map((entry) => `${entry.channel}/${entry.format}`),
    ),
  ).toEqual(
    expect.arrayContaining([
      "tiktok/video",
      "instagram/feed_video",
      "youtube/video",
    ]),
  );
});

it("shows one short video on TikTok, Reels and Shorts, each named in its own words", () => {
  const html = feeds([
    piece("sv", {
      channel: "tiktok",
      format: "video",
      alsoOn: ["instagram", "youtube"],
    }),
  ]);
  expect(html).toContain("<figcaption>TikToks");
  expect(html).toContain("<figcaption>Reels");
  expect(html).toContain("<figcaption>YouTube Shorts");
});

it("never renders a duplicate phone when a proposal repeats a planned channel", () => {
  const overview = cmoOverview();
  const strategy = overview.strategy;
  if (!strategy) throw new Error("The fixture has a strategy");
  const html = renderToStaticMarkup(
    <PhoneFeeds
      overview={overview}
      strategy={{
        ...strategy,
        calendar: [
          piece("ig-1", { channel: "instagram", format: "carousel" }),
          piece("gads-1", { channel: "google_ads", format: "search_ad" }),
        ],
        proposals: [
          {
            channel: "instagram",
            what: "Reels",
            perMonth: 8,
            why: "Duplicate proposal",
          },
          {
            channel: "google_ads",
            what: "Search ads",
            perMonth: 4,
            why: "Duplicate ad proposal",
          },
          {
            channel: "meta_ads",
            what: "Feed ads",
            perMonth: 4,
            why: "Distinct ad platform",
          },
          {
            channel: "tiktok",
            what: "Short videos",
            perMonth: 8,
            why: "Optional social",
          },
          {
            channel: "tiktok",
            what: "Short videos",
            perMonth: 4,
            why: "Duplicate optional social",
          },
        ],
      }}
    />,
  );
  expect(html.match(/<b>Instagram<\/b>/g)).toHaveLength(1);
  expect(html.match(/<b>Google Ads<\/b>/g)).toHaveLength(1);
  expect(html.match(/<b>Meta ads<\/b>/g)).toHaveLength(1);
  expect(html.match(/<b>TikTok<\/b>/g)).toHaveLength(1);
});

it("never re-offers meta_ads when both google_ads and meta_ads are already in the calendar", () => {
  const overview = cmoOverview();
  const strategy = overview.strategy;
  if (!strategy) throw new Error("The fixture has a strategy");
  const dualAdStrategy = {
    ...strategy,
    calendar: [
      piece("gads-1", { channel: "google_ads", format: "search_ad" }),
      piece("mads-1", { channel: "meta_ads", format: "feed_ad" }),
    ],
    proposals: [
      {
        channel: "google_ads",
        what: "Search ads",
        perMonth: 4,
        why: "Already in calendar",
      },
      {
        channel: "meta_ads",
        what: "Feed ads",
        perMonth: 4,
        why: "Secondary ad platform already in calendar",
      },
      {
        channel: "tiktok",
        what: "Short videos",
        perMonth: 6,
        why: "Genuinely new platform",
      },
    ],
  };

  expect(proposalScreens(dualAdStrategy).map((screen) => screen.key)).toEqual([
    "optional-tiktok",
  ]);

  const html = renderToStaticMarkup(
    <PhoneFeeds overview={overview} strategy={dualAdStrategy} />,
  );
  expect(html).not.toContain("if you add Meta ads");
  expect(html).not.toContain("if you add Google Ads");
  expect(html.match(/<b>TikTok<\/b>/g)).toHaveLength(1);
});
