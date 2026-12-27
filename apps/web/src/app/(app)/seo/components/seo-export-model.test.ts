import type { ProjectSeoAction } from "@sokosumi/core-client";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import messages from "../../../../../messages/en.json";
import {
  seoActionsExport,
  seoKeywordsExport,
  seoKeywordsTableExport,
  seoTablePlan,
  seoTopPagesExport,
} from "./seo-export-model";
import { keywordGroups } from "./seo-keyword-rows-model";
import { seoTestKeyword } from "./seo-test-fixture";
import { seoKeyEvents } from "./seo-traffic-model";

// The test translator has the same keys; only its value types are wider than the hook's.
const t = createTranslator({
  locale: "en",
  messages,
  namespace: "App.Seo",
}) as unknown as IntlTranslation<"App.Seo">;
const page = (pageUrl: string) => ({
  pageUrl,
  clicks: 4,
  impressions: 40,
  ctr: 0.1,
  averagePosition: 3,
  queries: 2,
  topQuery: "example",
});

describe("seoTopPagesExport", () => {
  it("adds the key events column with its own period when Google Analytics has a read", () => {
    const keyEvents = seoKeyEvents({
      channel: "organic",
      observationId: "0b6f6a3e-1c55-4b1a-9a43-1f3d2c4b5a69",
      propertyId: "properties/123",
      from: "2026-01-01",
      to: "2026-01-02",
      observedAt: new Date("2026-01-03T00:00:00Z"),
      // One page under two spellings: the rows add up.
      rows: [
        { pageUrl: "https://example.com/shop", keyEvents: 2, sessions: 6 },
        { pageUrl: "https://www.example.com/shop/", keyEvents: 1, sessions: 3 },
      ],
      skippedUrls: ["https://example.com/"],
      pageUrls: [
        "https://example.com/shop",
        "https://example.com/",
        "https://example.com/pricing",
      ],
    });
    const rows = [
      page("https://example.com/shop"),
      page("https://example.com/"),
      page("https://example.com/pricing"),
      page("https://example.com/blog"),
    ];
    const table = seoTopPagesExport(rows, t, keyEvents);
    expect(table.header.at(-2)).toBe(
      "Key events (organic) 2026-01-01/2026-01-02",
    );
    expect(table.rows.map((row) => row.at(-2))).toEqual([
      3,
      "Unavailable because two selected pages share the same path",
      // In the read, no row: a measured zero. Not in the read: no number.
      0,
      "Not included in this sync",
    ]);
    expect(seoTopPagesExport(rows, t).header).not.toContain(
      "Key events (organic)",
    );
    expect(seoTopPagesExport(rows, t).header).toHaveLength(7);
  });
});

describe("seoTablePlan", () => {
  const source = {
    title: "Keywords · example.com · 2026-11-17",
    description: "Copied from SEO",
    projectId: null,
  };
  const groups = keywordGroups([
    seoTestKeyword({ volume: 1200, difficulty: 35 }),
    // Tracked by hand, never read: no volume, no position, no date. Its text looks like a date.
    seoTestKeyword({
      id: "keyword-2",
      keyword: "2026-13-01",
      source: "saved",
      version: 1,
      position: null,
      positionStatus: "unavailable",
      observedAt: null,
      observationId: null,
      device: null,
    }),
    // An idea a check only listed, as a competitor gap.
    seoTestKeyword({
      id: "keyword-3",
      keyword: "battery saver",
      source: "gap",
      saved: false,
      volume: 300,
      difficulty: 42,
      position: null,
      positionStatus: "unavailable",
      observedAt: null,
      observationId: null,
      device: null,
    }),
  ]);
  const exported = seoKeywordsTableExport(
    [...groups.checked, ...groups.ideas],
    t,
  );

  it("types each column by what it holds, keeps keyword text text, and a blank blank", () => {
    const plan = seoTablePlan(exported, source, "key-1");
    const type = (name: string) =>
      plan.table.columns.find((column) => column.name === name)?.type;
    expect(type("Keyword")).toBe("text");
    expect(type("Page")).toBe("url");
    expect(type("Est. searches a month")).toBe("number");
    expect(type("Difficulty")).toBe("number");
    expect(type("Position")).toBe("number");
    expect(type("Last checked")).toBe("date");
    const id = (name: string) =>
      plan.table.columns.find((column) => column.name === name)?.id ?? "";
    const rows = plan.batches.flatMap((batch) => batch.insert);
    // The rows keep the order they are given in.
    expect(rows.map((row) => row.values[id("Keyword")])).toEqual([
      "2026-13-01",
      "battery app",
      "battery saver",
    ]);
    const [tracked, read, idea] = rows;
    expect(read.values[id("Difficulty")]).toBe(35);
    expect(idea.values[id("Difficulty")]).toBe(42);
    expect(idea.values[id("Est. searches a month")]).toBe(300);
    expect(read.values[id("Est. searches a month")]).toBe(1200);
    expect(read.values[id("Last checked")]).toBe("2026-10-08");
    expect(id("Position") in tracked.values).toBe(false);
    expect(id("Est. searches a month") in tracked.values).toBe(false);
  });

  it("puts every row in batches of at most 100 under the same key, never cutting any", () => {
    const many = {
      header: ["Keyword"],
      rows: Array.from({ length: 250 }, (_, i) => [`keyword ${i}`]),
    };
    const plan = seoTablePlan(many, source, "key-2");
    expect(plan.table.key).toBe("key-2");
    expect(plan.table.rows).toEqual([]);
    expect(plan.batches.map((batch) => batch.insert.length)).toEqual([
      100, 100, 50,
    ]);
    expect(plan.batches.map((batch) => batch.key)).toEqual([
      "key-2:0",
      "key-2:100",
      "key-2:200",
    ]);
  });

  it("keeps a page that is not a web address as text", () => {
    const plan = seoTablePlan(
      {
        header: ["Page"],
        types: ["url"],
        rows: [["https://example.com/"], ["/pricing"]],
      },
      source,
      "key-3",
    );
    expect(plan.table.columns[0].type).toBe("text");
  });
});

describe("seoKeywordsExport", () => {
  it("keeps the Keywords CSV columns and values as they were; Difficulty goes to the Table only", () => {
    const { checked } = keywordGroups([
      seoTestKeyword({ volume: 1200, difficulty: 35 }),
    ]);
    const csv = seoKeywordsExport(checked, t);
    expect(csv.header).toEqual([
      "Keyword",
      "Page",
      "Country code",
      "Language code",
      "Est. searches a month",
      "Position",
      "Last checked",
      "Priority",
    ]);
    expect(csv.rows[0]).not.toContain(35);
    expect(csv.rows[0]).toHaveLength(8);
    expect(csv.rows[0][4]).toBe(1200);
  });
});

it("exports public strategy alternatives and evidence without transferring unrelated private query rows", () => {
  const suggestion = {
    id: "sample",
    observationId: "962a86bb-5702-4d64-a6c4-15be5bf8ed80",
    pageUrl: "https://shop.example/guide",
    title: "Update the guide",
    why: "The guide describes old offers.",
    effort: "unknown",
    expectedEffect: "Check availability",
    edit: null,
    kind: "opportunity",
    status: "recommended",
    taskId: null,
  } as const;
  const decision = {
    kind: "offer_availability",
    alternative: "Link another stocked offer.",
    nextCheck: "Check availability.",
  } as const;
  const exported = seoActionsExport(
    [
      {
        ...suggestion,
        findingIds: [],
        decision,
        evidence: ["Public catalog capture"],
      },
      {
        ...suggestion,
        id: "private",
        findingIds: [],
        evidence: ["Private query row"],
      },
    ],
    t,
  );
  expect(exported.rows[0]?.slice(-3)).toEqual([
    decision.alternative,
    decision.nextCheck,
    "Public catalog capture",
  ]);
  expect(exported.rows[1]?.at(-1)).toBeNull();
});

it("adds the opening draft columns only when an action has a checked draft", () => {
  const action: ProjectSeoAction = {
    id: "o11",
    observationId: "962a86bb-5702-4d64-a6c4-15be5bf8ed80",
    pageUrl: "https://shop.example/widget",
    findingIds: [],
    title: "Say what the page offers first",
    why: "The opening does not name the product.",
    effort: "low",
    expectedEffect: "Visitors see the offer first.",
    edit: null,
    kind: "fix",
    status: "recommended",
    taskId: null,
    evidence: [],
  };
  const devices = ["mobile" as const, "desktop" as const];
  const heldBack = {
    ...action,
    bodyDraft: { target: "opening" as const, devices, heldBack: "Names Acme." },
  };
  const plain = seoActionsExport([action, heldBack], t);
  expect(plain.header).not.toContain("Suggested opening");
  const drafted = seoActionsExport(
    [
      {
        ...action,
        bodyDraft: {
          target: "opening",
          devices: ["mobile"],
          before: "Widgets.",
          after: "Example Corp makes widgets.",
        },
      },
      heldBack,
    ],
    t,
  );
  const at = drafted.header.indexOf("Current opening");
  expect(drafted.header.slice(at, at + 3)).toEqual([
    "Current opening",
    "Suggested opening",
    "Devices",
  ]);
  expect(drafted.rows[0]?.slice(at, at + 3)).toEqual([
    "Widgets.",
    "Example Corp makes widgets.",
    "mobile",
  ]);
  expect(drafted.rows[1]?.slice(at, at + 3)).toEqual([null, null, null]);
});
