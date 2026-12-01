import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

const { findManyMock } = vi.hoisted(() => ({ findManyMock: vi.fn() }));

// These doubles describe the shared layout's Prisma relation loads.
vi.mock("@/lib/db/network-scope", async (load) => ({
  ...(await load<typeof import("@/lib/db/network-scope")>()),
  networkUsesSharedSchema: () => true,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: { taskEvent: { findMany: findManyMock } },
}));

import { roundCredits, taskCreditsCharged } from "./task-charges";

describe("taskCreditsCharged", () => {
  beforeEach(() => findManyMock.mockReset());

  it("sums each Task's debits and reads only debits", async () => {
    findManyMock.mockResolvedValue([
      { taskId: "a", charge: { transaction: { amount: -1_000_000_000_000n } } },
      { taskId: "a", charge: { transaction: { amount: -500_000_000_000n } } },
      { taskId: "b", charge: { transaction: { amount: -20_000_000_000n } } },
      // A charge from before the link: its column alone is no charge.
      { taskId: "c", transactionId: "txn_old", charge: null },
    ]);
    const charged = await taskCreditsCharged(["a", "b", "c"]);
    expect(charged.get("a")).toBe(150);
    expect(charged.get("b")).toBe(2);
    expect(charged.has("c")).toBe(false);
    expectTypeOf(taskCreditsCharged).parameters.toEqualTypeOf<
      [readonly string[]]
    >();
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          taskId: { in: ["a", "b", "c"] },
          charge: { transaction: { amount: { lt: 0 } } },
        },
      }),
    );
  });

  it("asks nothing for no Tasks", async () => {
    expect((await taskCreditsCharged([])).size).toBe(0);
    expect(findManyMock).not.toHaveBeenCalled();
  });

  it("rounds to cents a person reads", () => {
    expect(roundCredits(421.30999999)).toBe(421.31);
    expect(roundCredits(1.125)).toBe(1.13);
    expect(roundCredits(-1.125)).toBe(-1.12);
  });
});
