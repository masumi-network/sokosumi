import { beforeEach, describe, expect, it, vi } from "vitest";

import { CMO_RECOVERY_LAUNCH_AT } from "@/lib/cuso-email/recovery";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";

import {
  cmoRecoveryTurn,
  logUnwrittenRecoveryEmail,
  readCusoEmailAsks,
  sendCmoSignupRecoveryEmails,
  sendCusoEmailAsks,
  sendCusoRecoveryEmails,
  sendOwnerEmail,
  setCmoRecoveryEmailsByToken,
  setCusoEmailAsks,
} from "./cuso-email-asks.service";

const INBOX_ID = "1d6d290f-2aca-4de9-86ea-e9e83c8e4964";
const THREAD_ID = "019b0a6e-1d2c-7f00-8000-0000000000a1";
const DAY_MS = 24 * 60 * 60_000;
const NOW = new Date("2027-01-14T12:00:00Z");
/** Made an hour before the sweep: Cuso is done making them. */
const SETTLED = new Date("2027-01-14T11:00:00Z");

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
  approvedMarketingStrategy: vi.fn(),
  userFind: vi.fn(),
  userUpdate: vi.fn(),
  userUpdateMany: vi.fn(),
  botFindMany: vi.fn(),
  threadFindMany: vi.fn(),
  threadDelete: vi.fn(),
  eventFind: vi.fn(),
  toolCallCount: vi.fn(),
  toolCallFindMany: vi.fn(),
  turnFindMany: vi.fn(),
  connectionCount: vi.fn(),
  brainFind: vi.fn(),
  emailSend: vi.fn(),
  signUpFindMany: vi.fn(),
  botCount: vi.fn(),
  mayHireCuso: vi.fn(),
  subscriptionFind: vi.fn(),
  billing: vi.fn(),
  isEvalCusoProject: vi.fn(),
  startTurn: vi.fn(),
  tokenFind: vi.fn(),
  refreshFind: vi.fn(),
  agentKeyFind: vi.fn(),
  postCount: vi.fn(),
  results: vi.fn(),
  claims: 0,
  redisDown: false,
  redis: new Map<string, string>(),
}));

vi.mock("resend", () => ({
  Resend: function Resend() {
    return {
      inboxes: { drafts: { create: m.draftCreate, send: m.draftSend } },
      emails: { send: m.emailSend },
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
  decrementRedisRateLimit: vi.fn(async () => {
    if (m.redisDown) return undefined;
    m.claims = Math.max(0, m.claims - 1);
    return m.claims;
  }),
}));
vi.mock("@/lib/redis", () => ({
  getRedisClient: () => ({
    get: async (key: string) => m.redis.get(key) ?? null,
    set: async (key: string, value: string) => m.redis.set(key, value),
    del: async (key: string) => m.redis.delete(key),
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
    sokoBot: {
      findUnique: m.botFind,
      findMany: m.botFindMany,
      count: m.botCount,
    },
    signUpContext: { findMany: m.signUpFindMany },
    socialPost: { findMany: m.postFindMany, count: m.postCount },
    oauthAccessToken: { findFirst: m.tokenFind },
    oauthRefreshToken: { findFirst: m.refreshFind },
    apikey: { findFirst: m.agentKeyFind },
    project: { findUnique: m.projectFind },
    user: {
      findUnique: m.userFind,
      update: m.userUpdate,
      updateMany: m.userUpdateMany,
    },
    cusoEmailThread: {
      findUnique: m.threadFind,
      findMany: m.threadFindMany,
      create: m.threadCreate,
      update: m.threadUpdate,
      delete: m.threadDelete,
    },
    sokoBotRuntimeEvent: { findFirst: m.eventFind },
    sokoBotToolCall: { count: m.toolCallCount, findMany: m.toolCallFindMany },
    sokoBotTurn: { findMany: m.turnFindMany },
    projectSocialConnection: { count: m.connectionCount },
    brandBrain: { findUnique: m.brainFind },
  },
}));
vi.mock("@/lib/db/network-scope", () => ({
  createNetworkScope: () => ({
    sharedDb: { polarSubscription: { findFirst: m.subscriptionFind } },
  }),
}));
vi.mock("@/lib/evals/eval-guard", () => ({
  isEvalCusoProject: m.isEvalCusoProject,
}));
vi.mock("@/services/cmo-billing.service", () => ({
  readCmoBillingAndPaid: m.billing,
}));
vi.mock("@/services/soko-bot-control-plane.service", () => ({
  sokoBotControlPlane: { startTurn: m.startTurn },
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  CUSO_BOT_WHERE: { userId: null },
  cmoBusinessNameFromUrl: (url: string) =>
    url.replace(/^https?:\/\//, "").split(".")[0] ?? url,
  listCusosForUser: m.listCusosForUser,
  requireCuso: m.requireCuso,
}));
vi.mock("@/services/cmo-drafts.service", () => ({
  cmoDraftsWhere: (projectId: string) => ({ projectId, waits: true }),
}));
vi.mock("@/services/marketing-strategy.service", () => ({
  newestMarketingStrategy: m.newestMarketingStrategy,
  approvedMarketingStrategy: m.approvedMarketingStrategy,
  mayApproveMarketingStrategy: m.mayApproveMarketingStrategy,
  parseMarketingPlan: (plan: unknown) => plan,
}));
vi.mock("@/services/cmo-results.service", () => ({
  getCmoResults: m.results,
}));
vi.mock("@/services/cmo-hiring.service", () => ({
  mayHireCuso: m.mayHireCuso,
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
  m.redis.clear();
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
      { id: "post-9", createdAt: new Date("2027-01-14T11:55:00Z") },
    ]);

    await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
      sent: 0,
    });
    expect(m.draftSend).not.toHaveBeenCalled();
  });

  it("stops retrying a send that kept failing for a day", async () => {
    m.threadFind.mockResolvedValue({
      id: THREAD_ID,
      createdAt: new Date("2027-01-13T11:00:00Z"),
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

    m.optInFindUnique.mockResolvedValue({ userId: "user-ada" });
    m.userFind.mockResolvedValue({ cmoRecoveryEmailsOptIn: true });
    await expect(setCusoEmailAsks(target, { enabled: true })).resolves.toEqual({
      enabled: true,
      recoveryEmails: true,
    });
    expect(m.optInUpsert).toHaveBeenCalledWith({
      where: {
        userId_sokoBotId: { userId: "user-ada", sokoBotId: "bot-harbor" },
      },
      create: { userId: "user-ada", sokoBotId: "bot-harbor" },
      update: {},
    });

    m.optInFindUnique.mockResolvedValue(null);
    await expect(setCusoEmailAsks(target, { enabled: false })).resolves.toEqual(
      { enabled: false, recoveryEmails: true },
    );
    expect(m.optInDeleteMany).toHaveBeenCalledWith({
      where: { userId: "user-ada", sokoBotId: "bot-harbor" },
    });
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it("turns the person's recovery emails off without touching the asks", async () => {
    m.requireCuso.mockResolvedValue({ sokoBotId: "bot-harbor" });
    m.optInFindUnique.mockResolvedValue(null);
    m.userFind.mockResolvedValue({ cmoRecoveryEmailsOptIn: false });

    await expect(
      setCusoEmailAsks(target, { recoveryEmails: false }),
    ).resolves.toEqual({ enabled: false, recoveryEmails: false });
    expect(m.userUpdate).toHaveBeenCalledWith({
      where: { id: "user-ada" },
      data: { cmoRecoveryEmailsOptIn: false },
      select: { id: true },
    });
    expect(m.optInUpsert).not.toHaveBeenCalled();
    expect(m.optInDeleteMany).not.toHaveBeenCalled();
  });
});

describe("readCusoEmailAsks", () => {
  it("is off by default and offered only while the channel is on", async () => {
    m.optInFindUnique.mockResolvedValue(null);
    m.userFind.mockResolvedValue({ cmoRecoveryEmailsOptIn: true });
    await expect(readCusoEmailAsks("user-ada", "bot-harbor")).resolves.toEqual({
      available: true,
      enabled: false,
      recoveryEmails: true,
    });

    m.optInFindUnique.mockResolvedValue({ userId: "user-ada" });
    m.userFind.mockResolvedValue({ cmoRecoveryEmailsOptIn: false });
    m.env.CUSO_EMAIL_FROM = undefined;
    await expect(readCusoEmailAsks("user-ada", "bot-harbor")).resolves.toEqual({
      available: false,
      enabled: true,
      recoveryEmails: false,
    });
  });
});

describe("recovery emails", () => {
  /** Approved three hours before the sweep (13:00 in Berlin): D's 1st is due. */
  const APPROVED = new Date("2027-01-14T09:00:00Z");
  const plan = {
    summary: "Show riders how Harbor Bikes fixes a flat in ten minutes.",
    goals: ["More bookings"],
    channels: [{ channel: "linkedin", cadence: "3 posts a week" }],
    calendar: [
      {
        id: "b",
        date: "2027-01-20",
        channel: "linkedin",
        title: "Second post",
        status: "planned",
      },
      {
        id: "a",
        date: "2027-01-19",
        channel: "linkedin",
        title: "First post",
        status: "planned",
      },
    ],
  };
  const approved = {
    id: "strategy-1",
    approvedAt: APPROVED,
    createdAt: APPROVED,
    plan,
  };
  const botRow = {
    id: "bot-harbor",
    versionId: "cmo-v40",
    sharedRoomId: "room-harbor",
    ingestTimezone: "Europe/Berlin",
    archivedAt: null,
    project: {
      id: "project-harbor",
      workspaceId: "ws-harbor",
      websiteUrl: "https://harbor.example",
      testCopyOfProjectId: null,
      brandBrain: {
        id: "brain-harbor",
        updatedAt: new Date("2027-01-04T00:00:00Z"),
        confirmedAt: new Date("2027-01-05T00:00:00Z"),
      },
    },
  };
  const brief = {
    threadId: THREAD_ID,
    userId: "user-ada",
    stage: "d",
    number: 1,
    stepStartId: "strategy-1",
    facts: {
      business: "harbor",
      networks: ["LinkedIn"],
      firstPieces: ["First post", "Second post"],
      postsPerWeek: 3,
    },
  };
  const draft = {
    subject: "Your first month for harbor is ready",
    body: "Hi,\n\nI planned 3 posts a week for LinkedIn. Pick a plan and I start.\n\nCuso",
  };

  beforeEach(() => {
    m.env.BETTER_AUTH_SECRET = "test-secret-that-is-long-enough";
    m.botFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
      args.distinct ? [{ createdByUserId: "user-ada" }] : [botRow],
    );
    m.userFind.mockResolvedValue({
      email: "ada@acme.com",
      emailVerified: true,
      cmoRecoveryEmailsOptIn: true,
    });
    m.approvedMarketingStrategy.mockResolvedValue(approved);
    m.newestMarketingStrategy.mockResolvedValue(approved);
    m.billing.mockResolvedValue({
      billing: { status: null, hasTesterCredits: false },
      paid: { subscribed: false, testerCreditsLeft: false },
    });
    m.connectionCount.mockResolvedValue(0);
    m.isEvalCusoProject.mockResolvedValue(false);
    m.threadFindMany.mockResolvedValue([]);
    m.startTurn.mockResolvedValue({ turnId: "turn-1" });
    m.threadDelete.mockResolvedValue({});
  });

  it("starts one Cuso turn for a hirer at checkout, and nothing on the next sweep", async () => {
    const run = { shouldContinue: () => true, now: NOW };
    await expect(sendCusoRecoveryEmails(run)).resolves.toEqual({
      started: 1,
      capped: 0,
      failed: 0,
    });
    expect(m.threadCreate).toHaveBeenCalledWith({
      data: {
        resendInboxId: INBOX_ID,
        userId: "user-ada",
        sokoBotId: "bot-harbor",
        state: "ROUTED",
        askKey: "recovery:d:1:strategy-1",
      },
      select: { id: true },
    });
    const [turn] = m.startTurn.mock.calls[0] ?? [];
    expect(turn).toMatchObject({
      network: "mainnet",
      userId: "user-ada",
      workspaceId: "ws-harbor",
      sokoBotId: "bot-harbor",
      clientTurnId: `cmo:recovery:${THREAD_ID}`,
      source: "EVENT",
      cmoRecoveryEmail: true,
      presetRoute: { capabilities: ["write_owner_email"], sandbox: false },
      initialRuntimeEvents: [
        {
          type: "cmo.recovery_email.brief",
          data: {
            threadId: THREAD_ID,
            stage: "d",
            number: 1,
            stepStartId: "strategy-1",
            facts: {
              business: "harbor",
              networks: ["LinkedIn"],
              firstPieces: ["First post", "Second post"],
            },
          },
        },
      ],
    });
    expect(turn.message).toContain("recovery email 1 of 3");
    expect(turn.message).toContain("This is the first email for this step.");

    // The row is written: the next sweep finds it and starts nothing.
    m.threadFindMany.mockResolvedValue([
      { askKey: "recovery:d:1:strategy-1", createdAt: NOW },
    ]);
    m.startTurn.mockClear();
    await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
      started: 0,
    });
    expect(m.startTurn).not.toHaveBeenCalled();
  });

  describe("stage B, the Brand Brain waits", () => {
    /** Essentials saved a day before the sweep (13:00 in Berlin): B's 1st is due. */
    const SAVED = new Date("2027-01-13T12:00:00Z");
    const waiting = {
      ...botRow,
      project: {
        ...botRow.project,
        brandBrain: { id: "brain-harbor", updatedAt: SAVED, confirmedAt: null },
      },
    };
    const body = {
      summary: "Bike repairs while you wait, in Hamburg.",
      voice: { tone: "Plain.", do: [], dont: [], examples: [] },
      audience: ["Commuters who ride every day"],
      products: [],
      competitors: [{ name: "Spoke Shop" }, { name: "Rad Werk" }],
      channels: [],
      reveal: {
        positioning: "Your flat fixed in ten minutes",
        insights: [],
        buyers: [],
        map: {
          x: { low: "Slow", high: "Fast" },
          y: { low: "Cheap", high: "Premium" },
          players: [
            { name: "Harbor Bikes", x: 90, y: 40, you: true },
            { name: "Spoke Shop", x: 30, y: 60 },
          ],
        },
      },
      questions: [
        {
          id: "q-1",
          question: "Do you repair e-bikes too?",
          statement: "They repair e-bikes.",
          section: "offer",
        },
        {
          id: "q-2",
          question: "Do most customers walk in?",
          statement: "Most customers walk in.",
          section: "customers",
          answer: "yes",
        },
      ],
    };

    beforeEach(() => {
      m.botFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
        args.distinct ? [{ createdByUserId: "user-ada" }] : [waiting],
      );
      m.brainFind.mockResolvedValue({ body });
      m.approvedMarketingStrategy.mockResolvedValue(null);
      m.newestMarketingStrategy.mockResolvedValue(null);
    });

    it("starts one turn with what Cuso found on the site", async () => {
      const run = { shouldContinue: () => true, now: NOW };
      await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
        started: 1,
      });
      expect(m.threadCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            askKey: "recovery:b:1:brain-harbor",
          }),
        }),
      );
      const [turn] = m.startTurn.mock.calls[0] ?? [];
      expect(turn.initialRuntimeEvents[0].data).toMatchObject({
        stage: "b",
        number: 1,
        stepStartId: "brain-harbor",
        facts: {
          business: "harbor",
          promise: "Your flat fixed in ten minutes",
          buyer: "Commuters who ride every day",
          competitors: 2,
          openQuestions: ["Do you repair e-bikes too?"],
        },
      });
      expect(turn.message).toContain("recovery email 1 of 2");
      expect(turn.message).toContain("I read harbor. Is this you?");
      // The B eval failed when the brief left these to Cuso.
      expect(turn.message).toContain("how many competitors you found");
      expect(turn.message).toContain("at most one open question");
    });

    it("waits a full day after the essentials were saved", async () => {
      await expect(
        sendCusoRecoveryEmails({
          shouldContinue: () => true,
          now: new Date("2027-01-14T11:59:00Z"),
        }),
      ).resolves.toMatchObject({ started: 0 });
    });

    it("sends nothing while the research is still running", async () => {
      m.botFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
        args.distinct
          ? [{ createdByUserId: "user-ada" }]
          : [
              {
                ...waiting,
                project: {
                  ...waiting.project,
                  brandBrain: {
                    id: "brain-harbor",
                    updatedAt: null,
                    confirmedAt: null,
                  },
                },
              },
            ],
      );
      await expect(
        sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW }),
      ).resolves.toMatchObject({ started: 0 });
    });

    it("sends nothing for a Brand Brain last saved before launch", async () => {
      const early = new Date(CMO_RECOVERY_LAUNCH_AT.getTime() - DAY_MS);
      m.botFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
        args.distinct
          ? [{ createdByUserId: "user-ada" }]
          : [
              {
                ...waiting,
                project: {
                  ...waiting.project,
                  brandBrain: {
                    id: "brain-harbor",
                    updatedAt: early,
                    confirmedAt: null,
                  },
                },
              },
            ],
      );
      await expect(
        sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW }),
      ).resolves.toMatchObject({ started: 0 });
      expect(m.startTurn).not.toHaveBeenCalled();
    });
  });

  describe("the sync deadline", () => {
    beforeEach(() => {
      m.botFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
        args.distinct
          ? [{ createdByUserId: "user-ada" }, { createdByUserId: "user-bo" }]
          : [botRow],
      );
      m.userFind.mockResolvedValue({
        email: "x@acme.com",
        emailVerified: true,
        cmoRecoveryEmailsOptIn: false,
      });
    });

    const firstHirer = () => m.userFind.mock.calls[0]?.[0]?.where?.id;

    it("stops after the person where shouldContinue turns false", async () => {
      const shouldContinue = vi
        .fn()
        .mockReturnValueOnce(true)
        .mockReturnValue(false);
      await sendCusoRecoveryEmails({ shouldContinue, now: NOW });
      expect(m.userFind).toHaveBeenCalledOnce();
    });

    it("starts the next run with the first person a cut run did not reach", async () => {
      const once = () =>
        vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
      await sendCusoRecoveryEmails({ shouldContinue: once(), now: NOW });
      expect(firstHirer()).toBe("user-ada");
      m.userFind.mockClear();
      await sendCusoRecoveryEmails({ shouldContinue: once(), now: NOW });
      expect(firstHirer()).toBe("user-bo");

      // A run that reached everyone starts the next one from the top.
      await sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW });
      m.userFind.mockClear();
      await sendCusoRecoveryEmails({ shouldContinue: once(), now: NOW });
      expect(firstHirer()).toBe("user-ada");
    });

    it("looks only at hirers of Cusos on versions that write recovery emails", async () => {
      await sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW });
      const [hirerQuery] = m.botFindMany.mock.calls[0] ?? [];
      expect(hirerQuery.where.versionId.in).toContain("cmo-v40");
      expect(hirerQuery.where.versionId.in).not.toContain("cmo-v39");
    });
  });

  it("reads no step at night in every Cuso's time zone", async () => {
    await sendCusoRecoveryEmails({
      shouldContinue: () => true,
      now: new Date("2027-01-14T02:00:00Z"),
    });
    expect(m.approvedMarketingStrategy).not.toHaveBeenCalled();
    expect(m.threadCreate).not.toHaveBeenCalled();
  });

  it("emails about the plan for an approved strategy whose Brand Brain was never confirmed", async () => {
    m.botFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
      args.distinct
        ? [{ createdByUserId: "user-ada" }]
        : [{ ...botRow, project: { ...botRow.project, brandBrain: null } }],
    );
    await expect(
      sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toMatchObject({ started: 1 });
    expect(m.threadCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ askKey: "recovery:d:1:strategy-1" }),
      }),
    );
  });

  it("emails nothing about a waiting strategy while the Brand Brain is unconfirmed", async () => {
    m.botFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
      args.distinct
        ? [{ createdByUserId: "user-ada" }]
        : [{ ...botRow, project: { ...botRow.project, brandBrain: null } }],
    );
    m.approvedMarketingStrategy.mockResolvedValue(null);
    m.newestMarketingStrategy.mockResolvedValue({
      ...approved,
      approvedAt: null,
    });
    await sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW });
    expect(m.threadCreate).not.toHaveBeenCalled();
  });

  it.each([
    ["turned off", { cmoRecoveryEmailsOptIn: false }],
    ["unverified", { emailVerified: false }],
  ])("starts nothing for a person whose email is %s", async (_, person) => {
    m.userFind.mockResolvedValue({
      email: "ada@acme.com",
      emailVerified: true,
      cmoRecoveryEmailsOptIn: true,
      ...person,
    });
    await sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW });
    expect(m.threadCreate).not.toHaveBeenCalled();
    expect(m.billing).not.toHaveBeenCalled();
  });

  it("skips a Cuso on a version without recovery emails", async () => {
    m.botFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
      args.distinct
        ? [{ createdByUserId: "user-ada" }]
        : [{ ...botRow, versionId: "cmo-v39" }],
    );
    await sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW });
    expect(m.threadCreate).not.toHaveBeenCalled();
  });

  it("frees the claim when the turn cannot start, so a later sweep tries again", async () => {
    expectCoreLog("warn", "Could not start a recovery email");
    m.startTurn.mockRejectedValue(new Error("Cuso is busy"));
    await expect(
      sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toEqual({ started: 0, capped: 0, failed: 1 });
    expect(m.threadDelete).toHaveBeenCalledWith({ where: { id: THREAD_ID } });
    expect(m.claims).toBe(0);
  });

  it("never uses up the day's asks while the turn keeps failing to start", async () => {
    expectCoreLog("warn", "Could not start a recovery email", 4);
    m.startTurn.mockRejectedValue(new Error("Out of credits"));
    for (let sweep = 0; sweep < 4; sweep += 1)
      await sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW });
    expect(m.claims).toBe(0);

    m.startTurn.mockResolvedValue({ turnId: "turn-1" });
    await expect(
      sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toMatchObject({ started: 1, capped: 0 });
  });

  it.each([
    ["used up Tester credits", { status: null, hasTesterCredits: true }],
    ["a failed payment", { status: "past_due", hasTesterCredits: false }],
  ])(
    "reads no facts and claims nothing for a Cuso at accounts with %s",
    async (_, billing) => {
      m.billing.mockResolvedValue({
        billing,
        paid: { subscribed: false, testerCreditsLeft: false },
      });
      await expect(
        sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW }),
      ).resolves.toEqual({ started: 0, capped: 0, failed: 0 });
      expect(m.claims).toBe(0);
      expect(m.threadCreate).not.toHaveBeenCalled();
      expect(m.startTurn).not.toHaveBeenCalled();
    },
  );

  it("emails nothing about the plan once a subscription ended: Polar's emails cover that", async () => {
    m.subscriptionFind.mockResolvedValue({ id: "sub-ended", createdAt: NOW });
    await expect(
      sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toEqual({ started: 0, capped: 0, failed: 0 });
    expect(m.subscriptionFind).toHaveBeenCalledWith({
      where: { projectId: "project-harbor" },
      select: { id: true },
    });
    expect(m.threadCreate).not.toHaveBeenCalled();
  });

  it("holds a due email back once the day's asks are used", async () => {
    m.claims = 3;
    await expect(
      sendCusoRecoveryEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toEqual({ started: 0, capped: 1, failed: 0 });
    expect(m.threadCreate).not.toHaveBeenCalled();
  });

  describe("the hirer does not also get the opt-in strategy ask", () => {
    beforeEach(() => {
      m.optInFindMany.mockResolvedValue([
        {
          ...optIn(),
          user: { ...optIn().user, cmoRecoveryEmailsOptIn: true },
        },
      ]);
      m.approvedMarketingStrategy.mockResolvedValue(null);
      m.newestMarketingStrategy.mockResolvedValue({
        ...approved,
        approvedAt: null,
      });
    });

    it("skips it while recovery emails are on", async () => {
      await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
        sent: 0,
      });
      expect(m.draftCreate).not.toHaveBeenCalled();
    });

    it("sends it for a strategy announced before launch, which gets no recovery email", async () => {
      m.newestMarketingStrategy.mockResolvedValue({
        ...approved,
        approvedAt: null,
        createdAt: new Date("2026-12-10T09:00:00Z"),
      });
      await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
        sent: 1,
      });
    });

    it("sends it while the Brand Brain is unconfirmed, since no recovery email covers that step", async () => {
      m.botFindMany.mockResolvedValue([
        { ...botRow, project: { ...botRow.project, brandBrain: null } },
      ]);
      await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
        sent: 1,
      });
    });

    it("sends it to a member who did not hire this Cuso", async () => {
      m.botFindMany.mockResolvedValue([]);
      await expect(sendCusoEmailAsks({ now: NOW })).resolves.toMatchObject({
        sent: 1,
      });
    });
  });

  describe("F: a running Cuso the hirer stopped opening", () => {
    const DAY = 24 * 3_600_000;
    const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
    const run = { shouldContinue: () => true, now: NOW };
    const post = (title: string, days: number, views: number | null) => ({
      id: title,
      provider: "linkedin",
      title,
      publishedAt: daysAgo(days).toISOString(),
      views,
      reactions: 12,
      clicks: null,
    });

    beforeEach(() => {
      m.env.CMO_OAUTH_CLIENT_ID = "cmo-client";
      m.connectionCount.mockResolvedValue(1);
      m.billing.mockResolvedValue({
        billing: { status: "active", hasTesterCredits: false },
        paid: { subscribed: true, testerCreditsLeft: false },
        hasLiveSubscriptionRow: true,
      });
      m.subscriptionFind.mockResolvedValue({
        id: "sub-1",
        createdAt: daysAgo(60),
      });
      m.tokenFind.mockResolvedValue({ id: "token-1", createdAt: daysAgo(15) });
      m.postCount.mockImplementation(
        async (args: { where: { status?: unknown } }) =>
          args.where.status === "PUBLISHED"
            ? 9
            : args.where.status === "NEEDS_APPROVAL" || "waits" in args.where
              ? 3
              : 0,
      );
      // Ranked as Results ranks them: the best one is older than two weeks.
      m.results.mockResolvedValue({
        social: {
          topPosts: [
            post("Old winner", 20, 900),
            {
              ...post("Flat in 10 minutes", 5, 410),
              signups: 4,
              revenue: 120,
              currency: "EUR",
              orders: undefined,
            },
            post("Meet Jonas", 3, null),
          ],
        },
      });
    });

    it("emails the hirer from the facts of the last two weeks, 15 days after their last visit", async () => {
      await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
        started: 1,
      });
      expect(m.tokenFind).toHaveBeenCalledWith({
        where: { userId: "user-ada", clientId: "cmo-client" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, createdAt: true },
      });
      expect(m.threadCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ askKey: "recovery:f:1:token-1" }),
        }),
      );
      const [turn] = m.startTurn.mock.calls[0] ?? [];
      expect(turn.initialRuntimeEvents[0].data).toMatchObject({
        stage: "f",
        number: 1,
        stepStartId: "token-1",
        facts: {
          business: "harbor",
          postsOut: 9,
          needsYou: { postsToApprove: 3 },
        },
      });
      // The demand numbers Results ranks by, with the currency; no empty ones.
      expect(turn.initialRuntimeEvents[0].data.facts.bestPost).toEqual({
        title: "Flat in 10 minutes",
        network: "LinkedIn",
        revenue: 120,
        currency: "EUR",
        signups: 4,
        views: 410,
        reactions: 12,
      });
      expect(m.results).toHaveBeenCalledWith(
        { userId: "user-ada", projectId: "project-harbor" },
        NOW,
      );
      expect(turn.message).toContain("recovery email 1 of 2");
    });

    it("counts using Cuso through CMO MCP as a visit", async () => {
      // OAuth MCP clients rotate a cmo:mcp refresh token when they come back.
      m.refreshFind.mockResolvedValue({
        id: "refresh-1",
        createdAt: daysAgo(3),
      });
      await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
        started: 0,
      });
      expect(m.refreshFind).toHaveBeenCalledWith({
        where: { userId: "user-ada", scopes: { has: "cmo:mcp" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, createdAt: true },
      });
      expect(m.postCount).not.toHaveBeenCalled();

      // An agent token used 16 days ago, after the last visit: the idle
      // stretch starts there, and the email carries it.
      m.refreshFind.mockResolvedValue(null);
      m.agentKeyFind.mockResolvedValue({
        id: "key-1",
        lastRequest: daysAgo(14.5),
      });
      await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
        started: 1,
      });
      const key = `key-1@${daysAgo(14.5).getTime()}`;
      expect(m.threadCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ askKey: `recovery:f:1:${key}` }),
        }),
      );
      const [turn] = m.startTurn.mock.calls[0] ?? [];
      expect(turn.initialRuntimeEvents[0].data.stepStartId).toBe(key);
    });

    it("sends no F without CMO's client id, as no visit can be read", async () => {
      m.env.CMO_OAUTH_CLIENT_ID = undefined;
      await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
        started: 0,
      });
      expect(m.tokenFind).not.toHaveBeenCalled();
    });

    it("sends nothing within 14 days of a visit, and counts no posts", async () => {
      m.tokenFind.mockResolvedValue({ id: "token-2", createdAt: daysAgo(13) });
      await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
        started: 0,
      });
      expect(m.postCount).not.toHaveBeenCalled();
    });

    it("sends nothing while no posts go out", async () => {
      m.postCount.mockResolvedValue(0);
      await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
        started: 0,
      });
      expect(m.startTurn).not.toHaveBeenCalled();
    });

    it("counts from the plan's start for a hirer who never opened CMO", async () => {
      m.tokenFind.mockResolvedValue(null);
      m.subscriptionFind.mockResolvedValue({
        id: "sub-1",
        createdAt: daysAgo(28),
      });
      await sendCusoRecoveryEmails(run);
      expect(m.threadCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ askKey: "recovery:f:2:sub-1" }),
        }),
      );
    });

    it("counts a hirer idle since before launch from launch", async () => {
      // NOW is 29 days after launch: the 2nd email, keyed to launch.
      m.tokenFind.mockResolvedValue(null);
      m.subscriptionFind.mockResolvedValue({
        id: "sub-1",
        createdAt: daysAgo(90),
      });
      await sendCusoRecoveryEmails(run);
      expect(m.threadCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            askKey: "recovery:f:2:sub-1@launch",
          }),
        }),
      );
    });

    it("counts from the plan's start when it came after the last visit", async () => {
      m.subscriptionFind.mockResolvedValue({
        id: "sub-2",
        createdAt: daysAgo(10),
      });
      await expect(sendCusoRecoveryEmails(run)).resolves.toMatchObject({
        started: 0,
      });
    });

    it.each([
      ["used up Tester credits", { status: null, hasTesterCredits: true }],
      ["a failed payment", { status: "past_due", hasTesterCredits: false }],
    ])(
      "reads nothing and claims nothing for a hired Cuso with %s",
      async (_, billing) => {
        m.billing.mockResolvedValue({
          billing,
          paid: { subscribed: false, testerCreditsLeft: false },
        });
        await expect(sendCusoRecoveryEmails(run)).resolves.toEqual({
          started: 0,
          capped: 0,
          failed: 0,
        });
        // No visit read and no Results every 10 minutes for a Cuso nothing pays.
        expect(m.tokenFind).not.toHaveBeenCalled();
        expect(m.results).not.toHaveBeenCalled();
        expect(m.claims).toBe(0);
        expect(m.threadCreate).not.toHaveBeenCalled();
        expect(m.startTurn).not.toHaveBeenCalled();
      },
    );

    it("drops the email when the hirer opened CMO before it went out", async () => {
      m.eventFind.mockResolvedValue({
        data: {
          ...brief,
          stage: "f",
          stepStartId: "token-1",
          facts: { business: "harbor", postsOut: 9 },
        },
      });
      m.threadFind.mockResolvedValue({
        askEmailId: null,
        sokoBotId: "bot-harbor",
      });
      m.toolCallFindMany.mockResolvedValue([{ status: "PENDING" }]);
      m.tokenFind.mockResolvedValue({ id: "token-2", createdAt: NOW });
      await expect(
        sendOwnerEmail({
          turnId: "turn-1",
          sokoBotId: "bot-harbor",
          draft: {
            subject: "Two weeks at harbor",
            body: "Hi,\n\n9 posts went out. The button below shows them.\n\nCuso",
          },
          now: NOW,
        }),
      ).resolves.toEqual({ kind: "dropped", reason: "step_moved" });
      expect(m.draftCreate).not.toHaveBeenCalled();
    });
  });

  describe("sendOwnerEmail", () => {
    beforeEach(() => {
      m.eventFind.mockResolvedValue({ data: brief });
      m.threadFind.mockResolvedValue({
        askEmailId: null,
        sokoBotId: "bot-harbor",
      });
      m.toolCallFindMany.mockResolvedValue([{ status: "PENDING" }]);
    });

    const send = () =>
      sendOwnerEmail({
        turnId: "turn-1",
        sokoBotId: "bot-harbor",
        draft,
        now: NOW,
      });

    it("sends the checked email from Cuso's inbox with one button and the unsubscribe headers", async () => {
      await expect(send()).resolves.toEqual({ kind: "sent" });
      const { payload, sendPayload, options } = sent();
      expect(payload).toMatchObject({
        inboxId: INBOX_ID,
        to: "ada@acme.com",
        subject: "Your first month for harbor is ready",
      });
      expect(payload.html).toContain(
        "https://app.cmo.example/?project=project-harbor&amp;utm_source=email&amp;utm_campaign=cmo-recovery&amp;utm_content=d-1",
      );
      expect(payload.html).toContain(
        "https://app.cmo.example/unsubscribe?token=",
      );
      expect(options).toEqual({
        idempotencyKey: `cuso-recovery:${THREAD_ID}:draft`,
      });
      expect(sendPayload.headers).toMatchObject({
        "List-Unsubscribe": expect.stringMatching(
          /^<https:\/\/.+\/v1\/public\/cmo-recovery-emails\/unsubscribe\?token=.+>$/,
        ),
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      });
      expect(m.threadUpdate).toHaveBeenCalledWith({
        where: { id: THREAD_ID },
        data: { askEmailId: "re_out_1" },
      });
    });

    it("refuses the first failed check with its reason, and drops the second", async () => {
      const long = { ...draft, body: "See https://harbor.example now." };
      await expect(
        sendOwnerEmail({
          turnId: "turn-1",
          sokoBotId: "bot-harbor",
          draft: long,
        }),
      ).resolves.toEqual({
        kind: "refused",
        reason: expect.stringContaining("link"),
      });
      m.toolCallFindMany.mockResolvedValue([
        { status: "FAILED" },
        { status: "PENDING" },
      ]);
      await expect(
        sendOwnerEmail({
          turnId: "turn-1",
          sokoBotId: "bot-harbor",
          draft: long,
        }),
      ).resolves.toMatchObject({ kind: "dropped" });
      expect(m.draftCreate).not.toHaveBeenCalled();
    });

    it("refuses every call after the email was dropped, so a third try never sends", async () => {
      m.toolCallFindMany.mockResolvedValue([
        { status: "FAILED" },
        { status: "COMPLETED" },
        { status: "PENDING" },
      ]);
      await expect(send()).resolves.toEqual({
        kind: "refused",
        reason: expect.stringContaining("email is done"),
      });
      expect(m.draftCreate).not.toHaveBeenCalled();
    });

    it("drops the email when the step moved before it went out", async () => {
      m.billing.mockResolvedValue({
        billing: { status: "active", hasTesterCredits: false },
        paid: { subscribed: true, testerCreditsLeft: false },
      });
      m.subscriptionFind.mockResolvedValue({
        id: "sub-1",
        createdAt: NOW,
      });
      await expect(send()).resolves.toEqual({
        kind: "dropped",
        reason: "step_moved",
      });
      expect(m.draftCreate).not.toHaveBeenCalled();
    });

    it("drops it when the person turned the emails off meanwhile", async () => {
      m.userFind.mockResolvedValue({
        email: "ada@acme.com",
        emailVerified: true,
        cmoRecoveryEmailsOptIn: false,
      });
      await expect(send()).resolves.toEqual({
        kind: "dropped",
        reason: "turned_off",
      });
    });

    it("refuses on any turn without Core's brief", async () => {
      m.eventFind.mockResolvedValue(null);
      await expect(send()).resolves.toMatchObject({ kind: "refused" });
      expect(m.threadFind).not.toHaveBeenCalled();
    });
  });

  it("asks what stopped them in the last checkout email only, never about another email", () => {
    const message = (number: number) =>
      String(cmoRecoveryTurn({ ...brief, stage: "d", number }, []).message);
    for (const number of [1, 2]) expect(message(number)).not.toMatch(/stopped/);
    expect(message(3)).toContain(
      "Must say: choosing a plan starts the month; ask plainly what stopped them",
    );
  });

  describe("logUnwrittenRecoveryEmail", () => {
    beforeEach(() => {
      m.eventFind.mockResolvedValue({ data: brief });
      m.botFind.mockResolvedValue({ projectId: "project-harbor" });
    });

    it("logs a turn that ended without writing its email as dropped", async () => {
      m.toolCallCount.mockResolvedValue(0);
      await logUnwrittenRecoveryEmail("turn-1", "bot-harbor");
      expect(m.toolCallCount).toHaveBeenCalledWith({
        where: {
          turnId: "turn-1",
          capability: "write_owner_email",
          status: "COMPLETED",
        },
      });
      expect(coreLogEvents()).toContainEqual(
        expect.objectContaining({
          operation: "cuso_email_recovery",
          cusoEmailRecovery: expect.objectContaining({
            stage: "d",
            projectId: "project-harbor",
            outcome: "dropped",
            reason: "not_written",
          }),
        }),
      );
    });

    it("logs nothing once the email was sent or dropped", async () => {
      m.toolCallCount.mockResolvedValue(1);
      await logUnwrittenRecoveryEmail("turn-1", "bot-harbor");
      expect(m.botFind).not.toHaveBeenCalled();
    });

    it("ignores a turn without a recovery brief", async () => {
      m.eventFind.mockResolvedValue(null);
      await logUnwrittenRecoveryEmail("turn-1", "bot-harbor");
      expect(m.toolCallCount).not.toHaveBeenCalled();
    });
  });

  it("turns the person's recovery emails off and back on from a signed token", async () => {
    const { signCmoRecoveryUnsubscribeToken } = await import(
      "@/lib/cuso-email/unsubscribe-token"
    );
    const token = signCmoRecoveryUnsubscribeToken(
      "user-ada",
      m.env.BETTER_AUTH_SECRET ?? "",
    );
    await expect(setCmoRecoveryEmailsByToken(token, false)).resolves.toEqual({
      enabled: false,
    });
    expect(m.userUpdateMany).toHaveBeenCalledWith({
      where: { id: "user-ada" },
      data: { cmoRecoveryEmailsOptIn: false },
    });
    await expect(
      setCmoRecoveryEmailsByToken(`${token}x`, true),
    ).resolves.toBeNull();
  });
});

describe("recovery email A: signed up through CMO, never hired", () => {
  /** Signed up at 10:00 UTC; the sweep runs at 12:00, when A's 1st is due. */
  const SIGNED_UP = new Date("2027-01-14T10:00:00Z");
  const run = { shouldContinue: () => true, now: NOW };

  beforeEach(() => {
    m.env.BETTER_AUTH_SECRET = "test-secret-that-is-long-enough";
    m.signUpFindMany.mockResolvedValue([
      { id: "signup-ada", userId: "user-ada", createdAt: SIGNED_UP },
    ]);
    m.userFind.mockResolvedValue({
      email: "ada@acme.com",
      emailVerified: true,
      cmoRecoveryEmailsOptIn: true,
    });
    m.mayHireCuso.mockResolvedValue(true);
    m.botCount.mockResolvedValue(0);
    m.listCusosForUser.mockResolvedValue([]);
    m.threadFindMany.mockResolvedValue([]);
    m.emailSend.mockResolvedValue({ data: { id: "re_a_1" }, error: null });
    m.threadDelete.mockResolvedValue({});
  });

  it("emails the fixed text from no-reply with the hire button, once", async () => {
    await expect(sendCmoSignupRecoveryEmails(run)).resolves.toEqual({
      sent: 1,
      capped: 0,
      failed: 0,
    });
    // Only CMO's own sign-ups of the last week are read.
    expect(m.signUpFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          origin: "cmo",
          createdAt: { gte: new Date("2027-01-07T12:00:00Z") },
        },
      }),
    );
    expect(m.threadCreate).toHaveBeenCalledWith({
      data: {
        userId: "user-ada",
        state: "NO_REPLY",
        askKey: "recovery:a:1:signup-ada",
      },
      select: { id: true },
    });
    const [payload, options] = m.emailSend.mock.calls[0] ?? [];
    expect(payload).toMatchObject({
      from: "CMO.XYZ <noreply@sandbox.cmo.xyz>",
      to: "ada@acme.com",
      subject: "Tell me your website and I'll get to work",
      headers: {
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
    expect(payload.reply_to ?? payload.replyTo).toBeUndefined();
    expect(payload.html.replaceAll("&amp;", "&")).toContain(
      "https://app.cmo.example/?hire=1&utm_source=email&utm_campaign=cmo-recovery&utm_content=a-1",
    );
    expect(payload.headers["List-Unsubscribe"]).toMatch(
      /cmo-recovery-emails\/unsubscribe\?token=/,
    );
    expect(options).toEqual({
      idempotencyKey: "cmo-recovery:user-ada:recovery:a:1:signup-ada",
    });
    // Hiring once is enough: archived and deleted Cusos count, so no
    // `deletedAt` filter. (`userId: null` is the mocked `CUSO_BOT_WHERE`.)
    expect(m.botCount).toHaveBeenCalledWith({
      where: { userId: null, createdByUserId: "user-ada" },
    });
    expect(m.threadUpdate).toHaveBeenCalledWith({
      where: { id: THREAD_ID },
      data: { askEmailId: "re_a_1" },
    });

    // The row is written: the next sweep sends nothing.
    m.threadFindMany.mockResolvedValue([
      { askKey: "recovery:a:1:signup-ada", createdAt: NOW },
    ]);
    m.emailSend.mockClear();
    await expect(sendCmoSignupRecoveryEmails(run)).resolves.toMatchObject({
      sent: 0,
    });
    expect(m.emailSend).not.toHaveBeenCalled();
  });

  it("sends the 2nd three days on", async () => {
    m.threadFindMany.mockResolvedValue([
      { askKey: "recovery:a:1:signup-ada", createdAt: NOW },
    ]);
    await sendCmoSignupRecoveryEmails({
      ...run,
      now: new Date("2027-01-17T10:00:00Z"),
    });
    expect(m.emailSend.mock.calls[0]?.[0]).toMatchObject({
      subject: "Still want a marketing strategy?",
    });
  });

  it.each([
    ["may not hire", () => m.mayHireCuso.mockResolvedValue(false)],
    ["hired a Cuso, archived included", () => m.botCount.mockResolvedValue(1)],
    [
      "works with someone else's Cuso",
      () => m.listCusosForUser.mockResolvedValue([harbor]),
    ],
    [
      "has not verified the email",
      () =>
        m.userFind.mockResolvedValue({
          email: "ada@acme.com",
          emailVerified: false,
          cmoRecoveryEmailsOptIn: true,
        }),
    ],
    [
      "turned the reminders off",
      () =>
        m.userFind.mockResolvedValue({
          email: "ada@acme.com",
          emailVerified: true,
          cmoRecoveryEmailsOptIn: false,
        }),
    ],
  ])("sends nothing to a person who %s", async (_why, arrange) => {
    arrange();
    await expect(sendCmoSignupRecoveryEmails(run)).resolves.toMatchObject({
      sent: 0,
    });
    expect(m.emailSend).not.toHaveBeenCalled();
    expect(m.threadCreate).not.toHaveBeenCalled();
  });

  it("reads no sign-up from before launch, even within the week", async () => {
    // Two and a half days after launch: 12:00 UTC on a launch at midnight.
    const now = new Date(CMO_RECOVERY_LAUNCH_AT.getTime() + 2.5 * DAY_MS);
    m.signUpFindMany.mockResolvedValue([
      // Only a query that ignored launch would return it.
      {
        id: "signup-early",
        userId: "user-ada",
        createdAt: new Date(CMO_RECOVERY_LAUNCH_AT.getTime() - DAY_MS),
      },
    ]);
    await expect(
      sendCmoSignupRecoveryEmails({ ...run, now }),
    ).resolves.toMatchObject({ sent: 0 });
    expect(m.signUpFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          origin: "cmo",
          createdAt: { gte: CMO_RECOVERY_LAUNCH_AT },
        },
      }),
    );
    expect(m.emailSend).not.toHaveBeenCalled();
  });

  it("reads nobody at night in UTC", async () => {
    await sendCmoSignupRecoveryEmails({
      ...run,
      now: new Date("2027-01-14T20:00:00Z"),
    });
    expect(m.signUpFindMany).not.toHaveBeenCalled();
  });

  it("holds a due email back once the day's asks are used", async () => {
    m.claims = 3;
    await expect(sendCmoSignupRecoveryEmails(run)).resolves.toMatchObject({
      sent: 0,
      capped: 1,
    });
    expect(m.threadCreate).not.toHaveBeenCalled();
  });

  it("frees the claim when the send fails, so a later sweep tries again", async () => {
    expectCoreLog("warn", "Could not send recovery email A");
    m.emailSend.mockResolvedValue({
      data: null,
      error: { name: "application_error", message: "down", statusCode: 500 },
    });
    await expect(sendCmoSignupRecoveryEmails(run)).resolves.toMatchObject({
      sent: 0,
      failed: 1,
    });
    expect(m.threadDelete).toHaveBeenCalledWith({ where: { id: THREAD_ID } });
    // Nor does the day's ask stay taken.
    expect(m.claims).toBe(0);
  });

  it("retries under the same key, so a send Resend took is not sent twice", async () => {
    expectCoreLog("warn", "Could not send recovery email A");
    // Resend took the email, but its answer was lost.
    m.emailSend.mockRejectedValueOnce(new Error("socket hang up"));
    await sendCmoSignupRecoveryEmails(run);
    // The next sweep writes a new row.
    m.threadCreate.mockResolvedValueOnce({ id: "thread-retry" });
    await expect(sendCmoSignupRecoveryEmails(run)).resolves.toMatchObject({
      sent: 1,
    });
    const keys = m.emailSend.mock.calls.map(([, options]) => options);
    expect(keys).toEqual([
      { idempotencyKey: "cmo-recovery:user-ada:recovery:a:1:signup-ada" },
      { idempotencyKey: "cmo-recovery:user-ada:recovery:a:1:signup-ada" },
    ]);
  });

  it("does nothing while the email channel is off", async () => {
    m.env.CUSO_EMAIL_FROM = undefined;
    await expect(sendCmoSignupRecoveryEmails(run)).resolves.toEqual({
      sent: 0,
      capped: 0,
      failed: 0,
    });
    expect(m.signUpFindMany).not.toHaveBeenCalled();
  });
});
