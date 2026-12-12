import { beforeEach, describe, expect, it, vi } from "vitest";

import { expectCoreLog } from "@/test/core-log";

import {
  readCusoEmailAsks,
  sendCusoEmailAsks,
  setCusoEmailAsks,
} from "./cuso-email-asks.service";

const INBOX_ID = "1d6d290f-2aca-4de9-86ea-e9e83c8e4964";
const THREAD_ID = "019b0a6e-1d2c-7f00-8000-0000000000a1";
const NOW = new Date("2026-12-10T12:00:00Z");
/** Made an hour before the sweep: Cuso is done making them. */
const SETTLED = new Date("2026-12-10T11:00:00Z");

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  draftCreate: vi.fn(),
  draftSend: vi.fn(),
  optInFindMany: vi.fn(),
  optInFindUnique: vi.fn(),
  optInUpsert: vi.fn(),
  optInDeleteMany: vi.fn(),
  botFind: vi.fn(),
  postFindMany: vi.fn(),
  projectFind: vi.fn(),
  announcedReady: vi.fn(),
  mayApproveMarketingStrategy: vi.fn(),
  threadFind: vi.fn(),
  threadCreate: vi.fn(),
  threadUpdate: vi.fn(),
  listCusosForUser: vi.fn(),
  requireCuso: vi.fn(),
  newestMarketingStrategy: vi.fn(),
  claims: 0,
  redisDown: false,
}));

vi.mock("resend", () => ({
  Resend: function Resend() {
    return {
      inboxes: { drafts: { create: m.draftCreate, send: m.draftSend } },
    };
  },
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...m.env }) };
});
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: vi.fn(async () => {
    if (m.redisDown) return undefined;
    m.claims += 1;
    return m.claims;
  }),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    cusoEmailAskOptIn: {
      findMany: m.optInFindMany,
      findUnique: m.optInFindUnique,
      upsert: m.optInUpsert,
      deleteMany: m.optInDeleteMany,
    },
    sokoBot: { findUnique: m.botFind },
    socialPost: { findMany: m.postFindMany },
    project: { findUnique: m.projectFind },
    cusoEmailThread: {
      findUnique: m.threadFind,
      create: m.threadCreate,
      update: m.threadUpdate,
    },
  },
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  listCusosForUser: m.listCusosForUser,
  requireCuso: m.requireCuso,
}));
vi.mock("@/services/cmo-drafts.service", () => ({
  cmoDraftsWhere: (projectId: string) => ({ projectId, waits: true }),
}));
vi.mock("@/services/marketing-strategy.service", () => ({
  newestMarketingStrategy: m.newestMarketingStrategy,
  mayApproveMarketingStrategy: m.mayApproveMarketingStrategy,
}));
vi.mock("@/services/cmo-strategy.service", () => ({
  cmoStrategyAnnouncedReady: m.announcedReady,
}));

const harbor = {
  sokoBotId: "bot-harbor",
  projectId: "project-harbor",
  businessName: "Harbor Bikes",
  organizationId: "org-harbor",
};

function optIn(userId = "user-ada", verified = true) {
  return {
    userId,
    sokoBotId: harbor.sokoBotId,
    user: { email: `${userId}@acme.com`, emailVerified: verified },
  };
}

function sent(index = 0) {
  const [payload, options] = m.draftCreate.mock.calls[index] ?? [];
  const [sendPayload, sendOptions] = m.draftSend.mock.calls[index] ?? [];
  return { payload, options, sendPayload, sendOptions };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.claims = 0;
  m.redisDown = false;
  m.env = {
    RESEND_API_KEY: "re_test_key",
    RESEND_INBOUND_WEBHOOK_SECRET: "whsec_test",
    CUSO_EMAIL_FROM: "cuso@sandbox.cmo.xyz",
    CUSO_EMAIL_INBOX_ID: INBOX_ID,
    CMO_APP_BASE_URL: "https://app.cmo.example",
  };
  m.draftCreate.mockResolvedValue({
    data: { object: "inbox_draft", id: "draft-1" },
    error: null,
  });
  m.draftSend.mockResolvedValue({ data: { id: "re_out_1" }, error: null });
  m.optInFindMany.mockResolvedValue([optIn()]);
  m.listCusosForUser.mockResolvedValue([harbor]);
  m.botFind.mockResolvedValue({ sharedRoomId: "room-harbor" });
  m.newestMarketingStrategy.mockResolvedValue({
    id: "strategy-1",
    approvedAt: null,
  });
  m.announcedReady.mockResolvedValue(true);
  m.postFindMany.mockResolvedValue([]);
  m.projectFind.mockResolvedValue({
    testCopyOfProjectId: null,
    workspace: { id: "ws-harbor", userId: null, organizationId: "org-harbor" },
  });
  m.mayApproveMarketingStrategy.mockResolvedValue(true);
  m.threadFind.mockResolvedValue(null);
  m.threadCreate.mockResolvedValue({ id: THREAD_ID });
  m.threadUpdate.mockResolvedValue({});
});

describe("sendCusoEmailAsks", () => {
  it("emails a ready strategy to an owner who opted in, as a new inbox thread", async () => {
    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toEqual({
      sent: 1,
      capped: 0,
      failed: 0,
    });

    expect(m.announcedReady).toHaveBeenCalledWith("room-harbor", "strategy-1");
    expect(m.mayApproveMarketingStrategy).toHaveBeenCalledWith(
      "user-ada",
      { id: "ws-harbor", userId: null, organizationId: "org-harbor" },
      expect.anything(),
      undefined,
    );
    expect(m.threadCreate).toHaveBeenCalledWith({
      data: {
        resendInboxId: INBOX_ID,
        userId: "user-ada",
        sokoBotId: "bot-harbor",
        state: "ROUTED",
        askKey: "strategy:strategy-1",
      },
      select: { id: true },
    });
    const { payload, options, sendPayload, sendOptions } = sent();
    expect(payload).toMatchObject({
      inboxId: INBOX_ID,
      to: "user-ada@acme.com",
      subject: "Your strategy for Harbor Bikes is ready",
    });
    expect(payload.html).toContain(
      'href="https://app.cmo.example/strategy?project=project-harbor"',
    );
    expect(options).toEqual({ idempotencyKey: `cuso-ask:${THREAD_ID}:draft` });
    expect(sendPayload).toEqual({
      inboxId: INBOX_ID,
      draftId: "draft-1",
      headers: {
        "Auto-Submitted": "auto-generated",
        "X-Auto-Response-Suppress": "OOF, AutoReply",
      },
    });
    expect(sendOptions).toEqual({
      idempotencyKey: `cuso-ask:${THREAD_ID}:send`,
    });
    // The send result names no thread: the member's reply tells Core.
    expect(m.threadUpdate).toHaveBeenCalledWith({
      where: { id: THREAD_ID },
      data: { askEmailId: "re_out_1" },
    });
  });

  it("asks about a strategy only once Cuso said it is ready", async () => {
    m.announcedReady.mockResolvedValue(false);

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 0,
    });
    expect(m.draftSend).not.toHaveBeenCalled();
  });

  it("asks only owners and admins to approve a strategy", async () => {
    m.mayApproveMarketingStrategy.mockResolvedValue(false);
    m.postFindMany.mockResolvedValue([
      { id: "post-8", createdAt: SETTLED },
      { id: "post-9", createdAt: SETTLED },
    ]);

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 1,
    });
    expect(m.threadCreate).toHaveBeenCalledOnce();
    expect(m.threadCreate.mock.calls[0]?.[0].data).toMatchObject({
      askKey: "drafts:post-8",
    });
    expect(sent().payload.subject).toBe(
      "2 posts for Harbor Bikes wait for your OK",
    );
    expect(sent().payload.html).toContain(
      'href="https://app.cmo.example/calendar?project=project-harbor"',
    );
  });

  it("sends an ask once", async () => {
    m.threadFind.mockResolvedValue({
      id: THREAD_ID,
      createdAt: SETTLED,
      askEmailId: "re_out_0",
    });

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 0,
    });
    expect(m.draftSend).not.toHaveBeenCalled();
    expect(m.claims).toBe(0);
  });

  it("waits while Cuso is still making posts", async () => {
    m.announcedReady.mockResolvedValue(false);
    m.postFindMany.mockResolvedValue([
      { id: "post-8", createdAt: SETTLED },
      { id: "post-9", createdAt: new Date("2026-12-10T11:55:00Z") },
    ]);

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 0,
    });
    expect(m.draftSend).not.toHaveBeenCalled();
  });

  it("stops retrying a send that kept failing for a day", async () => {
    m.threadFind.mockResolvedValue({
      id: THREAD_ID,
      createdAt: new Date("2026-12-09T11:00:00Z"),
      askEmailId: null,
    });

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 0,
    });
    expect(m.draftSend).not.toHaveBeenCalled();
  });

  it("retries an ask whose send failed without taking another of the day's", async () => {
    m.threadFind.mockResolvedValue({
      id: THREAD_ID,
      createdAt: SETTLED,
      askEmailId: null,
    });

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 1,
    });
    expect(m.threadCreate).not.toHaveBeenCalled();
    expect(m.claims).toBe(0);
    expect(sent().sendOptions).toEqual({
      idempotencyKey: `cuso-ask:${THREAD_ID}:send`,
    });
  });

  it("stops at the daily cap and when Redis cannot count", async () => {
    m.postFindMany.mockResolvedValue([{ id: "post-9", createdAt: SETTLED }]);
    m.claims = 2;

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toEqual({
      sent: 1,
      capped: 1,
      failed: 0,
    });

    m.redisDown = true;
    m.draftSend.mockClear();
    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 0,
      capped: 2,
    });
    expect(m.draftSend).not.toHaveBeenCalled();
  });

  it("skips a member who left the business or has no confirmed email", async () => {
    m.optInFindMany.mockResolvedValue([
      optIn("user-gone"),
      optIn("user-unverified", false),
    ]);
    m.listCusosForUser.mockResolvedValue([]);

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 0,
    });
    expect(m.listCusosForUser).toHaveBeenCalledOnce();
    expect(m.draftSend).not.toHaveBeenCalled();
  });

  it("counts a refused send and goes on to the next member", async () => {
    expectCoreLog("warn", "Could not email one of Cuso's asks");
    m.optInFindMany.mockResolvedValue([optIn("user-ada"), optIn("user-bo")]);
    m.draftSend
      .mockResolvedValueOnce({ data: null, error: { message: "down" } })
      .mockResolvedValueOnce({ data: { id: "re_out_2" }, error: null });

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toEqual({
      sent: 1,
      capped: 0,
      failed: 1,
    });
    expect(m.threadUpdate).toHaveBeenCalledOnce();
  });

  it("does nothing while the email channel is off", async () => {
    m.env.CUSO_EMAIL_FROM = undefined;

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toEqual({
      sent: 0,
      capped: 0,
      failed: 0,
    });
    expect(m.optInFindMany).not.toHaveBeenCalled();
  });
});

describe("setCusoEmailAsks", () => {
  const target = { userId: "user-ada", projectId: "project-harbor" };

  it("turns the member's asks by email on and off for that Cuso", async () => {
    m.requireCuso.mockResolvedValue({ sokoBotId: "bot-harbor" });

    await expect(setCusoEmailAsks(target, true)).resolves.toEqual({
      enabled: true,
    });
    expect(m.optInUpsert).toHaveBeenCalledWith({
      where: {
        userId_sokoBotId: { userId: "user-ada", sokoBotId: "bot-harbor" },
      },
      create: { userId: "user-ada", sokoBotId: "bot-harbor" },
      update: {},
    });

    await expect(setCusoEmailAsks(target, false)).resolves.toEqual({
      enabled: false,
    });
    expect(m.optInDeleteMany).toHaveBeenCalledWith({
      where: { userId: "user-ada", sokoBotId: "bot-harbor" },
    });
  });
});

describe("readCusoEmailAsks", () => {
  it("is off by default and offered only while the channel is on", async () => {
    m.optInFindUnique.mockResolvedValue(null);
    await expect(readCusoEmailAsks("user-ada", "bot-harbor")).resolves.toEqual({
      available: true,
      enabled: false,
    });

    m.optInFindUnique.mockResolvedValue({ userId: "user-ada" });
    m.env.CUSO_EMAIL_FROM = undefined;
    await expect(readCusoEmailAsks("user-ada", "bot-harbor")).resolves.toEqual({
      available: false,
      enabled: true,
    });
  });
});
