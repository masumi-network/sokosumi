import { describe, expect, it } from "vitest";

import { X402_JOB_REPLAY_BUDGET_MS } from "@/services/x402-job.terminal";
import {
  X402_JOB_RESULT_MARGIN_MS,
  X402_JOB_TERMINAL_WRITE_BOUND_MS,
} from "@/services/x402-job.terminal-bounds";

// `x402-job-guards.postgres.test.ts` mocks these with shorter values; this
// pins the production ones.
describe("x402 terminal bounds", () => {
  it("keeps a 30 s result margin, a 10 s write bound and a 260 s replay budget", () => {
    expect(X402_JOB_RESULT_MARGIN_MS).toBe(30_000);
    expect(X402_JOB_TERMINAL_WRITE_BOUND_MS).toBe(10_000);
    expect(X402_JOB_REPLAY_BUDGET_MS).toBe(260_000);
  });
});
