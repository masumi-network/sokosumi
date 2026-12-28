import type { MarketingStrategyPlan } from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";

import {
  type CmoPiece,
  cmoPartitionProductionPieces,
  cmoPostingByHand,
  withPostsByHand,
} from "@/services/cmo-production.service";
import {
  cmoPostingMode,
  cmoPostUrlOnNetwork,
} from "./cmo-posting-mode.service";

const piece = (id: string, channel: string, date: string): CmoPiece =>
  ({
    id,
    channel,
    date,
    time: "09:00",
    title: id,
    format: "post",
    status: "idea",
    media: [],
  }) as CmoPiece;

const plan = (extra: Partial<MarketingStrategyPlan> = {}) =>
  ({
    channels: [
      { channel: "instagram", cadence: "3 a week" },
      { channel: "x", cadence: "daily" },
      { channel: "blog", cadence: "weekly" },
    ],
    calendar: [{ channel: "tiktok" }],
    ...extra,
  }) as unknown as MarketingStrategyPlan;

describe("cmoPostUrlOnNetwork", () => {
  it("takes a link on the post's network and its subdomains", () => {
    expect(cmoPostUrlOnNetwork("x", "https://x.com/acme/status/1")).toBe(
      "https://x.com/acme/status/1",
    );
    expect(
      cmoPostUrlOnNetwork("x", " http://mobile.twitter.com/acme/status/1 "),
    ).toBe("https://mobile.twitter.com/acme/status/1");
    expect(
      cmoPostUrlOnNetwork("instagram", "https://www.instagram.com/p/abc/"),
    ).toBe("https://www.instagram.com/p/abc/");
  });

  it("refuses another site, a look-alike host or no URL", () => {
    expect(cmoPostUrlOnNetwork("x", "https://instagram.com/p/abc")).toBeNull();
    expect(cmoPostUrlOnNetwork("x", "https://notx.com/a")).toBeNull();
    expect(cmoPostUrlOnNetwork("linkedin", "javascript:alert(1)")).toBeNull();
    expect(cmoPostUrlOnNetwork("tiktok", "not a link")).toBeNull();
    expect(cmoPostUrlOnNetwork("blog", "https://acme.com/post")).toBeNull();
  });
});

describe("posting by hand", () => {
  const since = new Date("2026-12-20T10:00:00Z");

  it("is the owner's choice alone", async () => {
    expect(cmoPostingMode(since)).toBe("self");
    expect(cmoPostingMode(null)).toBe("cuso");
    const now = new Date("2026-12-22T10:00:00Z");
    expect(
      await cmoPostingByHand({ projectId: "p", postsByHandSince: since }, now),
    ).toBe(true);
    expect(
      await cmoPostingByHand({ projectId: "p", postsByHandSince: null }, now),
    ).toBe(false);
  });

  it("makes every unconnected social network of the plan manual, except one turned off", () => {
    const manual = withPostsByHand(
      plan({ dismissedChannels: ["x"] }),
      true,
    ).manualChannels;
    expect(manual?.sort()).toEqual(["instagram", "tiktok"]);
    expect(
      withPostsByHand(plan(), true, new Set(["instagram"])).manualChannels,
    ).not.toContain("instagram");
    expect(withPostsByHand(plan(), false).manualChannels).toBeUndefined();
  });

  it("makes the next seven days on unconnected networks instead of parking them", () => {
    const pieces = [
      piece("ig-1", "instagram", "2026-12-22"),
      piece("ig-9", "instagram", "2026-12-31"),
      piece("x-1", "x", "2026-12-23"),
    ];
    const byHand = withPostsByHand(plan({ dismissedChannels: ["x"] }), true);
    const queue = cmoPartitionProductionPieces(pieces, new Set(), {
      manualChannels: byHand.manualChannels,
      dismissedChannels: byHand.dismissedChannels,
      horizonUntil: "2026-12-29",
    });
    expect(queue.active.map((item) => item.id)).toEqual(["ig-1"]);
    expect(queue.upcoming.map((item) => item.id)).toEqual(["ig-9"]);
    expect(queue.parked).toEqual([]);
  });
});
