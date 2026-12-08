import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/redis", () => ({
  getRedisRateLimitClient: () => null,
}));

vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: vi.fn().mockResolvedValue(1),
}));

import { admitHire } from "./x402-job.admission";

describe("admitHire third-party coworker serialization", () => {
  it("allows only 1 in-flight x402 hire per restricted third-party coworker in a workspace", async () => {
    const billed = { userId: "user_x402_serial", organizationId: null };
    const options = { coworkerConcurrencyKey: "cow_tp:ws_1" };

    const releaseFirst = await admitHire(billed, options);
    try {
      await expect(admitHire(billed, options)).rejects.toMatchObject({
        status: 429,
      });
    } finally {
      releaseFirst();
    }

    const releaseSecond = await admitHire(billed, options);
    releaseSecond();
  });
});
