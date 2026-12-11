import { describe, expect, it } from "vitest";
import type { ProjectSeoWorkspace } from "@/schemas/project-seo.schema";
import {
  enrichCompetitorKeywords,
  mergeCompetitorKeywords,
  mergeCompetitorScopePages,
} from "./project-seo-competitor-keywords";

const makeCompetitor = (
  url: string,
  overrides: Partial<ProjectSeoWorkspace["competitors"][number]> = {},
): ProjectSeoWorkspace["competitors"][number] => ({
  id: `comp:${url}`,
  url,
  role: "competitor",
  confirmed: false,
  source: "search",
  rank: 2,
  backlinks: null,
  referringDomains: 1,
  observedAt: "2026-12-06T12:00:00.000Z",
  observationId: "01a24bc0-8c77-71c6-86d5-347b2912c68f",
  version: 0,
  canConfirm: true,
  exclusionReason: null,
  ...overrides,
});

describe("mergeCompetitorKeywords", () => {
  it("dedupes case-insensitively, keeps the best organic position, and sorts by position then keyword", () => {
    expect(
      mergeCompetitorKeywords(
        [
          { keyword: "macbook battery health", position: 5 },
          { keyword: "charge limit mac", position: 2 },
        ],
        [
          { keyword: "MacBook Battery Health", position: 1 },
          { keyword: "   ", position: 1 },
          { keyword: "battery cycle count", position: null },
        ],
      ),
    ).toEqual([
      { keyword: "macbook battery health", position: 1 },
      { keyword: "charge limit mac", position: 2 },
      { keyword: "battery cycle count", position: null },
    ]);
  });
});

describe("mergeCompetitorScopePages", () => {
  it("merges unique scope pages without duplicates", () => {
    expect(
      mergeCompetitorScopePages(
        ["https://battery-sensei.app/"],
        [
          "https://battery-sensei.app/",
          "https://battery-sensei.app/features/charge-limit",
        ],
      ),
    ).toEqual([
      "https://battery-sensei.app/",
      "https://battery-sensei.app/features/charge-limit",
    ]);
  });
});

describe("enrichCompetitorKeywords", () => {
  it("merges non-suspect SERP reads and strategy rivalKeywords while skipping suspect reads and owned pages", () => {
    const competitors = [
      makeCompetitor("https://www.turtlebar.app/guides/macbook-battery"),
      makeCompetitor("https://battery-sensei.app/", { role: "page" }),
    ];
    const enriched = enrichCompetitorKeywords(
      competitors,
      [
        {
          keyword: "macbook battery capacity",
          suspect: false,
          top: [{ rank: 3, domain: "turtlebar.app" }],
        },
        {
          keyword: "suspect keyword",
          suspect: true,
          top: [{ rank: 1, domain: "turtlebar.app" }],
        },
      ],
      [
        {
          host: "turtlebar.app",
          total: 2,
          topicWords: ["battery"],
          rows: [
            {
              keyword: "mac battery health",
              volume: 400,
              position: 2,
              url: "https://www.turtlebar.app/",
              topic: true,
            },
          ],
        },
      ],
    );
    expect(enriched[0]?.keywords).toEqual([
      { keyword: "mac battery health", position: 2 },
      { keyword: "macbook battery capacity", position: 3 },
    ]);
    expect(enriched[1]?.keywords).toBeUndefined();
  });
});
