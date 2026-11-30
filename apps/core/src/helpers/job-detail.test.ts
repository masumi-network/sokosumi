import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { NetworkScope } from "@/lib/db/network-scope";

import {
  CORE_REQUEST_LIMIT_MS,
  renameJobReturningDetailsOnSplit,
} from "./job-detail";

function vercelMaxDurationMs() {
  const vercel = JSON.parse(
    readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"),
  ) as { functions: Record<string, { maxDuration: number }> };
  return (vercel.functions["dist/index.js"]?.maxDuration ?? 0) * 1000;
}

describe("CORE_REQUEST_LIMIT_MS", () => {
  it("is the maxDuration apps/core/vercel.json gives Core's function", () => {
    expect(CORE_REQUEST_LIMIT_MS).toBe(vercelMaxDurationMs());
  });
});

describe("renameJobReturningDetailsOnSplit", () => {
  it("gives its batch both deadlines of Core's request limit", async () => {
    const batches: unknown[][] = [];
    const db = { job: { update: () => "update" }, $queryRaw: () => "read" };
    const scope = {
      network: "mainnet",
      networkTable: (table: string) => table,
      netBatch: async (...args: unknown[]) => {
        batches.push(args);
        return [{ id: "job" }, []];
      },
    } as unknown as NetworkScope;

    await expect(
      renameJobReturningDetailsOnSplit(scope, "job", "name"),
    ).rejects.toThrow("Job job was renamed but not read");

    expect(batches).toEqual([
      [
        expect.any(Function),
        undefined,
        { maxWait: vercelMaxDurationMs(), timeout: vercelMaxDurationMs() },
      ],
    ]);
    expect((batches[0]?.[0] as (d: typeof db) => unknown[])(db)).toEqual([
      "update",
      "read",
    ]);
  });
});
