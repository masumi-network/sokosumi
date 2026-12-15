import { beforeEach, describe, expect, it, vi } from "vitest";

import { CusoEmailRetryLater } from "./failure";
import {
  CUSO_EMAIL_ASKS_PER_DAY,
  CUSO_EMAIL_CHOICE_QUESTIONS,
  CUSO_EMAIL_REPLIES_PER_HOUR,
  claimAskEmail,
  claimChoiceQuestion,
  claimEmailReply,
  claimFixedReply,
  inboundRateLimitScope,
} from "./limits";

const m = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  seen: new Map<string, number>(),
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

vi.mock("@/lib/cuso-email/redis", async () => {
  const { CusoEmailRetryLater } = await import("./failure");
  return {
    countOnce: vi.fn(async (input: { key: string; once: string }) => {
      if (m.redisDown) throw new CusoEmailRetryLater("Redis did not answer");
      const onceKey = `${input.key}:once:${input.once}`;
      const seen = m.seen.get(onceKey);
      if (seen !== undefined) return seen;
      const count = (m.counts.get(input.key) ?? 0) + 1;
      m.counts.set(input.key, count);
      m.seen.set(onceKey, count);
      return count;
    }),
  };
});

beforeEach(() => {
  m.counts.clear();
  m.seen.clear();
  m.redisDown = false;
});

describe("fixed reply cap", () => {
  it("allows one fixed reply per kind and address a day", async () => {
    await expect(
      claimFixedReply("unknown_sender", "Ada@Acme.com", "email-1"),
    ).resolves.toBe(true);
    await expect(
      claimFixedReply("unknown_sender", "ada@acme.com", "email-2"),
    ).resolves.toBe(false);
    await expect(
      claimFixedReply("unverified_mail", "ada@acme.com", "email-2"),
    ).resolves.toBe(true);
    expect([...m.counts.keys()]).toEqual([
      "cuso-email-fixed-reply:unknown_sender:ada@acme.com",
      "cuso-email-fixed-reply:unverified_mail:ada@acme.com",
    ]);
  });

  it("gives a retry of the email that took today's reply the reply again", async () => {
    await claimFixedReply("unknown_sender", "ada@acme.com", "email-1");
    await expect(
      claimFixedReply("unknown_sender", "ada@acme.com", "email-1"),
    ).resolves.toBe(true);
  });

  it("asks for a retry when Redis is down", async () => {
    m.redisDown = true;
    await expect(
      claimFixedReply("unknown_sender", "ada@acme.com", "email-1"),
    ).rejects.toBeInstanceOf(CusoEmailRetryLater);
  });
});

describe("business question cap", () => {
  it("asks a thread at most three times, once per email", async () => {
    for (let email = 0; email < CUSO_EMAIL_CHOICE_QUESTIONS; email += 1) {
      await expect(claimChoiceQuestion("thread-1", `e${email}`)).resolves.toBe(
        true,
      );
      await expect(claimChoiceQuestion("thread-1", `e${email}`)).resolves.toBe(
        true,
      );
    }
    await expect(claimChoiceQuestion("thread-1", "e9")).resolves.toBe(false);
    await expect(claimChoiceQuestion("thread-2", "e9")).resolves.toBe(true);
  });
});

describe("reply cap", () => {
  it("counts each delivery once", async () => {
    for (let reply = 0; reply < CUSO_EMAIL_REPLIES_PER_HOUR; reply += 1)
      await expect(claimEmailReply("thread-1", `d${reply}`)).resolves.toBe(
        true,
      );
    await expect(claimEmailReply("thread-1", "d0")).resolves.toBe(true);
    await expect(claimEmailReply("thread-1", "d-new")).resolves.toBe(false);
  });
});

describe("inbound rate limits", () => {
  it("limits each sender, then each company domain, then each Cuso", async () => {
    const input = { sender: "ada@acme.com", sokoBotId: "bot-1" };
    for (let index = 0; index < 20; index += 1) {
      await expect(
        inboundRateLimitScope({ ...input, emailId: `e${index}` }),
      ).resolves.toBeNull();
    }
    await expect(
      inboundRateLimitScope({ ...input, emailId: "e20" }),
    ).resolves.toBe("sender");

    m.counts.set("cuso-email-inbound:domain:acme.com", 100);
    await expect(
      inboundRateLimitScope({
        sender: "bob@acme.com",
        sokoBotId: "bot-2",
        emailId: "e21",
      }),
    ).resolves.toBe("domain");

    m.counts.set("cuso-email-inbound:cuso:bot-3", 100);
    await expect(
      inboundRateLimitScope({
        sender: "cy@gmail.com",
        sokoBotId: "bot-3",
        emailId: "e22",
      }),
    ).resolves.toBe("cuso");
  });

  it("gives a retry of an email its first answer", async () => {
    const input = { sender: "ada@acme.com", sokoBotId: null };
    for (let index = 0; index < 20; index += 1)
      await inboundRateLimitScope({ ...input, emailId: `e${index}` });
    await expect(
      inboundRateLimitScope({ ...input, emailId: "e0" }),
    ).resolves.toBeNull();
    expect(m.counts.get("cuso-email-inbound:sender:ada@acme.com")).toBe(20);
  });

  it("gives freemail senders no shared domain budget", async () => {
    m.counts.set("cuso-email-inbound:domain:gmail.com", 1_000);

    await expect(
      inboundRateLimitScope({
        sender: "cy@gmail.com",
        sokoBotId: null,
        emailId: "e1",
      }),
    ).resolves.toBeNull();
    expect(m.counts.get("cuso-email-inbound:domain:gmail.com")).toBe(1_000);
  });

  it("asks for a retry when the limiter cannot count", async () => {
    m.redisDown = true;

    await expect(
      inboundRateLimitScope({
        sender: "ada@acme.com",
        sokoBotId: null,
        emailId: "e1",
      }),
    ).rejects.toBeInstanceOf(CusoEmailRetryLater);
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
