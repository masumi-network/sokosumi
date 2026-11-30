import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CORE_REQUEST_LIMIT_MS } from "./job-detail";

describe("CORE_REQUEST_LIMIT_MS", () => {
  it("is the maxDuration apps/core/vercel.json gives Core's function", () => {
    const vercel = JSON.parse(
      readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"),
    ) as { functions: Record<string, { maxDuration: number }> };

    expect(CORE_REQUEST_LIMIT_MS).toBe(
      vercel.functions["dist/index.js"]?.maxDuration * 1000,
    );
  });
});
