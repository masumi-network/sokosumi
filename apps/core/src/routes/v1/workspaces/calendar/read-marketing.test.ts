import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryRaw } = vi.hoisted(() => ({ queryRaw: vi.fn() }));

vi.mock("@/lib/db/prisma", () => ({ default: { $queryRaw: queryRaw } }));
vi.mock("@/services/marketing-strategy.service", async (load) => ({
  ...(await load<object>()),
  parseMarketingPlan: (plan: unknown) => plan,
}));

import {
  clearMarketingPlanCache,
  PLAN_CACHE_SIZE,
  readPlans,
} from "./read-marketing";

const VERSION = new Date("2026-12-01T00:00:00.000Z");

function strategy(id: string) {
  return { id, updatedAt: VERSION };
}

/** Answers the plan read with a plan named after each id asked for. */
function answerPlans() {
  queryRaw.mockImplementation(
    async (_sql: TemplateStringsArray, ...values: unknown[]) =>
      (values.find(Array.isArray) as string[]).map((id) => ({
        id,
        updatedAt: VERSION,
        plan: { month: id },
      })),
  );
}

describe("readPlans", () => {
  beforeEach(() => {
    clearMarketingPlanCache();
    queryRaw.mockReset();
    answerPlans();
  });

  it("answers a cached plan that caching a new one evicts", async () => {
    // A is the oldest entry of a full cache.
    await readPlans([strategy("a")]);
    await readPlans(
      Array.from({ length: PLAN_CACHE_SIZE - 1 }, (_, index) =>
        strategy(`filler-${index}`),
      ),
    );
    queryRaw.mockClear();

    const plans = await readPlans([strategy("a"), strategy("b")]);

    expect(plans.get("a")).toEqual({ month: "a" });
    expect(plans.get("b")).toEqual({ month: "b" });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("answers every plan of a request larger than the cache", async () => {
    const rows = Array.from({ length: PLAN_CACHE_SIZE + 5 }, (_, index) =>
      strategy(`many-${index}`),
    );
    const plans = await readPlans(rows);
    expect(plans.size).toBe(rows.length);
  });
});
