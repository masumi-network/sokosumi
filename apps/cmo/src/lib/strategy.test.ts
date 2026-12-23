import { expect, it } from "vitest";

import {
  describeStageMeasure,
  isUnmeasuredText,
  postsGoingOut,
} from "./strategy";

const entry = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    date: "2026-11-20",
    channel: "x",
    format: "post",
    title: id,
    status: "idea",
    ...extra,
  }) as Parameters<typeof postsGoingOut>[0][number];

it("counts the same month the same before and after approval", () => {
  const video = entry("v1", {
    format: "talking_video",
    alsoOn: ["facebook", "instagram"],
  });
  const draft = [entry("a"), entry("b", { status: "skipped" }), video];
  const approved = [
    entry("a"),
    entry("b", { status: "skipped" }),
    video,
    entry("v1-facebook", { channel: "facebook", videoOf: "v1" }),
    entry("v1-instagram", { channel: "instagram", videoOf: "v1" }),
  ];
  expect(postsGoingOut(draft, new Set(["a", "v1"]))).toBe(4);
  expect(
    postsGoingOut(
      approved,
      new Set(["a", "v1", "v1-facebook", "v1-instagram"]),
    ),
  ).toBe(4);
});

it("counts search ads as ads, not posts", () => {
  const month = [
    entry("a"),
    entry("b", { channel: "linkedin" }),
    entry("ad1", { channel: "google_ads", format: "search ad" }),
    entry("ad2", { channel: "google_ads", format: "search ad" }),
  ];
  expect(postsGoingOut(month, new Set(month.map(({ id }) => id)))).toBe(2);
});

it("counts a shared short video once on each network, and newsletter issues", () => {
  const calendar = [
    entry("x1"),
    entry("t1", {
      channel: "tiktok",
      format: "video",
      alsoOn: ["instagram", "youtube"],
    }),
    entry("n1", { channel: "newsletter", format: "issue" }),
    entry("skip", { status: "skipped" }),
  ];
  const made = new Set(["x1", "t1", "n1"]);
  expect(postsGoingOut(calendar, made)).toBe(5);
});

it("explains what to connect when a stage measure is unknown, and keeps measured values", () => {
  expect(isUnmeasuredText("No site analytics supplied.")).toBe(true);
  expect(
    isUnmeasuredText("X follower estimate does not measure post views."),
  ).toBe(true);
  expect(isUnmeasuredText("1,200 visits/mo")).toBe(false);

  expect(
    describeStageMeasure(
      {
        stage: "awareness",
        metric: "People who saw posts",
        channels: ["x", "linkedin", "youtube"],
        measure: {
          basis: "unknown",
          source: "X follower estimate does not measure post views.",
        },
      },
      { approved: false },
    ),
  ).toEqual({
    value: "Connect your social accounts on Launch",
    needsConnection: true,
  });

  expect(
    describeStageMeasure(
      {
        stage: "interest",
        metric: "Google search clicks",
        channels: ["seo"],
        measure: { basis: "unknown", source: "No site analytics supplied." },
      },
      { approved: false },
    ),
  ).toEqual({
    value: "Connect Google Search Console on Launch",
    needsConnection: true,
  });

  expect(
    describeStageMeasure(
      {
        stage: "action",
        metric: "Completed orders",
        channels: ["instagram"],
        measure: { basis: "unknown", source: "No connected account data." },
      },
      { hasShopify: true, approved: true },
    ),
  ).toEqual({
    value: "Connect Shopify on Results",
    needsConnection: true,
  });

  expect(
    describeStageMeasure(
      {
        stage: "action",
        metric: "New Studio accounts",
        channels: ["x"],
        measure: {
          basis: "measured",
          value: "42/mo",
          source: "Google Analytics",
        },
      },
      { approved: true },
    ),
  ).toEqual({
    value: "42/mo, from Google Analytics",
    needsConnection: false,
  });
});
