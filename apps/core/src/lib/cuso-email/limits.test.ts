import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetCmoMcpRateLimitForTests } from "@/lib/cmo-mcp/rate-limit";

import {
  CUSO_EMAIL_ASKS_PER_DAY,
  claimAskEmail,
  claimFixedReply,
  inboundRateLimitScope,
} from "./limits";

const m = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  redisDown: false,
}));

vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: vi.fn(async (key: string) => {
    if (m.redisDown) return undefined;
    const count = (m.counts.get(key) ?? 0) + 1;
    m.counts.set(key, count);
    return count;
  }),
}));

beforeEach(() => {
  m.counts.clear();
  m.redisDown = false;
  resetCmoMcpRateLimitForTests();
});

describe("fixed reply cap", () => {
  it("allows one fixed reply per kind and address a day", async () => {
    await expect(
      claimFixedReply("unknown_sender", "Ada@Acme.com"),
    ).resolves.toBe(true);
    await expect(
      claimFixedReply("unknown_sender", "ada@acme.com"),
    ).resolves.toBe(false);
    await expect(
      claimFixedReply("unverified_mail", "ada@acme.com"),
    ).resolves.toBe(true);
    expect([...m.counts.keys()]).toEqual([
      "cuso-email-fixed-reply:unknown_sender:ada@acme.com",
      "cuso-email-fixed-reply:unverified_mail:ada@acme.com",
    ]);
  });

  it("sends nothing when Redis is down", async () => {
    m.redisDown = true;

    await expect(
      claimFixedReply("unknown_sender", "ada@acme.com"),
    ).resolves.toBe(false);
  });
});

describe("inbound rate limits", () => {
  it("limits each sender, then each company domain, then each Cuso", async () => {
    const input = { sender: "ada@acme.com", sokoBotId: "bot-1" };
    for (let index = 0; index < 20; index += 1) {
      await expect(inboundRateLimitScope(input)).resolves.toBeNull();
    }
    await expect(inboundRateLimitScope(input)).resolves.toBe("sender");

    m.counts.set("cuso-email-inbound:domain:acme.com", 100);
    await expect(
      inboundRateLimitScope({ sender: "bob@acme.com", sokoBotId: "bot-2" }),
    ).resolves.toBe("domain");

    m.counts.set("cuso-email-inbound:cuso:bot-3", 100);
    await expect(
      inboundRateLimitScope({ sender: "cy@gmail.com", sokoBotId: "bot-3" }),
    ).resolves.toBe("cuso");
  });

  it("gives freemail senders no shared domain budget", async () => {
    m.counts.set("cuso-email-inbound:domain:gmail.com", 1_000);

    await expect(
      inboundRateLimitScope({ sender: "cy@gmail.com", sokoBotId: null }),
    ).resolves.toBeNull();
    expect(m.counts.get("cuso-email-inbound:domain:gmail.com")).toBe(1_000);
  });

  it("refuses when the limiter cannot count", async () => {
    m.redisDown = true;

    await expect(
      inboundRateLimitScope({ sender: "ada@acme.com", sokoBotId: null }),
    ).resolves.toBe("unavailable");
  });
});

describe("ask email cap", () => {
  it("lets a member get a few asks a day, then none", async () => {
    for (let ask = 0; ask < CUSO_EMAIL_ASKS_PER_DAY; ask += 1)
      await expect(claimAskEmail("user-1")).resolves.toBe(true);
    await expect(claimAskEmail("user-1")).resolves.toBe(false);
    await expect(claimAskEmail("user-2")).resolves.toBe(true);
    expect([...m.counts.keys()]).toEqual([
      "cuso-email-ask:user-1",
      "cuso-email-ask:user-2",
    ]);
  });

  it("sends no ask when Redis is down", async () => {
    m.redisDown = true;
    await expect(claimAskEmail("user-1")).resolves.toBe(false);
  });
});
