import type { BrandBrain, MarketingStrategyPlan } from "@sokosumi/soko-bot";
import { cmoMonthFloor } from "@sokosumi/utils";
import { expect, it } from "vitest";
import {
  cmoEditorialContext,
  cmoStrategyCadence,
} from "./cmo-editorial-context";
import { cmoSitePageSchema } from "./cmo-site-index";

const home = "https://brand.example";
const page = (path: string, purpose?: string, summary = "Product guide") =>
  cmoSitePageSchema.parse({
    url: home + path,
    title: path,
    name: path,
    readAt: "today",
    facts: [],
    summary,
    purpose,
  });
const fact = (point: string) => ({
  point,
  evidence: "fact",
  confidence: "high",
  sourceUrl: home + "/guide",
});
const brain = {
  offers: [{ name: "Studio", url: home + "/plans" }],
  profile: {
    technology: {
      findings: [
        fact("Exports are built in."),
        { ...fact("Requires an integration."), evidence: "inference" },
      ],
    },
    customers: {
      findings: [fact("A school shipped a course."), fact("Unapproved story")],
    },
  },
} as unknown as BrandBrain;

it("keeps sourced capabilities separate from approved customer stories", () => {
  const result = cmoEditorialContext(brain, [], home, [
    "A school shipped a course.",
  ]);
  expect(result.capabilities).toEqual([
    { fact: "Exports are built in.", source: home + "/guide" },
  ]);
  expect(result.customerStories.map((item) => item.fact)).toEqual([
    "A school shipped a course.",
  ]);
  expect(cmoEditorialContext(brain, [], home, []).customerStories).toEqual([]);
});

it("uses observed actions even on opaque paths and never upgrades pricing or docs into signup", () => {
  const pages = [
    page("/plans", "pricing"),
    page("/start", "docs"),
    page("/42", "signup"),
    page("/user", "app", "A user's page: profile"),
    page("/old"),
  ];
  const { destinations } = cmoEditorialContext(brain, pages, home);
  expect(destinations.map(({ kind, url }) => [kind, url])).toEqual(
    expect.arrayContaining([
      ["pricing", home + "/plans"],
      ["signup", home + "/42"],
      ["docs", home + "/start"],
      ["homepage", home],
      ["other", home + "/old"],
    ]),
  );
  expect(destinations.filter((d) => d.url === home + "/plans")).toHaveLength(1);
  expect(destinations.some((d) => d.kind === "app")).toBe(false);
  expect(cmoEditorialContext(null, [], home).destinations).toEqual([
    { kind: "homepage", url: home },
  ]);
});

it.each(["steady", "active", "all_in"] as const)(
  "shows the %s floor including shared videos and preserves owner caps",
  (level) => {
    const plan = {
      channels: [
        { channel: "instagram", cadence: "1 a month" },
        { channel: "x", cadence: "1 a week", setByOwner: true },
        { channel: "youtube", cadence: "3 a day" },
        { channel: "seo", cadence: "weekly" },
      ],
    } as MarketingStrategyPlan;
    const result = cmoStrategyCadence(plan, level)!;
    for (const row of cmoMonthFloor(plan.channels, level).byNetwork) {
      const shown = result.channels.find((ch) => ch.channel === row.network)!;
      const [number, , unit] = shown.cadence.split(" ");
      expect(Number(number) * (unit === "day" ? 28 : 4)).toBe(row.posts);
    }
    expect(result.channels[1]).toBe(plan.channels[1]);
    expect(result.channels[3]).toBe(plan.channels[3]);
    expect(plan.channels[0]?.cadence).toBe("1 a month");
  },
);
