import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  BETTER_AUTH_SECRET: "test-secret-with-plenty-of-entropy-0123456789",
  CMO_APP_BASE_URL: "https://app.cmo.xyz/",
}));

vi.mock("@/config/env", () => ({
  getEnv: () => env,
}));

import {
  cmoStrategyShareUrl,
  signCmoStrategyShareToken,
  verifyCmoStrategyShareToken,
} from "./cmo-strategy-share.js";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const STRATEGY_ID = "22222222-2222-4222-8222-222222222222";

describe("cmo-strategy-share", () => {
  beforeEach(() => {
    env.BETTER_AUTH_SECRET = "test-secret-with-plenty-of-entropy-0123456789";
    env.CMO_APP_BASE_URL = "https://app.cmo.xyz/";
  });

  it("signs and verifies a deterministic strategy share token", () => {
    const token = signCmoStrategyShareToken({
      projectId: PROJECT_ID,
      strategyId: STRATEGY_ID,
    });
    const second = signCmoStrategyShareToken({
      projectId: PROJECT_ID,
      strategyId: STRATEGY_ID,
    });
    expect(token).toBe(second);
    expect(verifyCmoStrategyShareToken(token)).toEqual({
      projectId: PROJECT_ID,
      strategyId: STRATEGY_ID,
    });
  });

  it("rejects tampered, malformed, or wrong-secret tokens", () => {
    const token = signCmoStrategyShareToken({
      projectId: PROJECT_ID,
      strategyId: STRATEGY_ID,
    });
    const flipped = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
    expect(verifyCmoStrategyShareToken(flipped)).toBeNull();
    expect(verifyCmoStrategyShareToken("not-a-token")).toBeNull();
    expect(verifyCmoStrategyShareToken("a.b.c")).toBeNull();
    expect(verifyCmoStrategyShareToken("")).toBeNull();

    env.BETTER_AUTH_SECRET = "a-different-secret-0123456789-abcdefghijkl";
    expect(verifyCmoStrategyShareToken(token)).toBeNull();
  });

  it("builds a clean public app.cmo.xyz strategy share URL", () => {
    expect(cmoStrategyShareUrl("abc.def")).toBe(
      "https://app.cmo.xyz/share/strategy/abc.def",
    );
  });
});
