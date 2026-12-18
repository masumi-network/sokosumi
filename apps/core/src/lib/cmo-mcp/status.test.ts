import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));

import type { CmoOverview } from "@/services/cmo-overview.service";

import { nextActionForStage } from "./status";

function overview(production: Partial<CmoOverview["production"]>) {
  return { production } as CmoOverview;
}

describe("nextActionForStage", () => {
  it("says when Core tries again while a month's planning waits between tries", () => {
    const next = nextActionForStage(
      "producing",
      overview({ state: "planning", retryAt: "2026-12-18T22:34:02.000Z" }),
    );
    expect(next).toContain("tries the rest again at 2026-12-18T22:34:02.000Z");
    expect(next).toContain("Nothing is needed from the owner");
  });

  it("reads as work under way while a write runs or the month is being made", () => {
    for (const production of [
      { state: "planning", retryAt: null },
      { state: "running", retryAt: null },
    ] as const)
      expect(nextActionForStage("producing", overview(production))).toMatch(
        /^Cuso is writing posts/,
      );
  });
});
