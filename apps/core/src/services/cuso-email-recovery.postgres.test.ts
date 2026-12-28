/**
 * Real-Postgres proof of the recovery email sweep
 * (docs/features/cmo-recovery-emails.md): three hirers, one at each stage
 * (C, D, E), get one email each across two sweeps, and the hirer at C does
 * not also get the opt-in "strategy ready" ask, while another member does.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cuso-email-recovery.postgres.test.ts
 *
 * The distinct-hirer read and the `askKey` startsWith/endsWith filters are
 * SQL, so mocked Prisma cannot show them. Cuso's turn and Resend are
 * stubbed. Fixtures are committed and deleted after the test.
 */
import { randomUUID } from "node:crypto";
import { CreditBucketReferenceType } from "@sokosumi/database";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CMO_RECOVERY_LAUNCH_AT } from "@/lib/cuso-email/recovery";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const HOUR = 3_600_000;

const m = vi.hoisted(() => ({
  inboxId: "1d6d290f-2aca-4de9-86ea-e9e83c8e4964",
  claims: new Map<string, number>(),
  startTurn: vi.fn(async (_turn: { userId?: string }) => ({
    turnId: "turn-stub",
  })),
  draftCreate: vi.fn(async (_draft: { to?: string }) => ({
    data: { object: "inbox_draft", id: `draft-${Math.random()}` },
    error: null,
  })),
  draftSend: vi.fn(async () => ({
    data: { id: `re_${Math.random()}` },
    error: null,
  })),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      RESEND_API_KEY: "re_test_key",
      RESEND_INBOUND_WEBHOOK_SECRET: "whsec_test",
      CUSO_EMAIL_FROM: "cuso@sandbox.cmo.xyz",
      CUSO_EMAIL_INBOX_ID: m.inboxId,
      CMO_APP_BASE_URL: "https://app.cmo.example",
      REDIS_URL: undefined,
      KV_URL: undefined,
    }),
  };
});
// The day's asks per person, counted as Redis would.
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: vi.fn(async (key: string) => {
    const next = (m.claims.get(key) ?? 0) + 1;
    m.claims.set(key, next);
    return next;
  }),
  decrementRedisRateLimit: vi.fn(async (key: string) => {
    const next = Math.max(0, (m.claims.get(key) ?? 0) - 1);
    m.claims.set(key, next);
    return next;
  }),
}));
vi.mock("@/services/soko-bot-control-plane.service", () => ({
  sokoBotControlPlane: { startTurn: m.startTurn },
}));
vi.mock("@/services/cmo-strategy.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-strategy.service")>()),
  // Cuso said in his room that the strategy is ready.
  cmoStrategyAnnouncedReady: vi.fn(async () => true),
}));
vi.mock("resend", () => ({
  Resend: function Resend() {
    return {
      inboxes: { drafts: { create: m.draftCreate, send: m.draftSend } },
    };
  },
}));

const { sendCusoEmailAsks, sendCusoRecoveryEmails } = await import(
  "./cuso-email-asks.service"
);

/** Noon UTC two days after launch: daytime, and every step after launch. */
const NOW = new Date(
  CMO_RECOVERY_LAUNCH_AT.getTime() + 2 * 24 * HOUR + 12 * HOUR,
);

const plan = {
  summary: "Show riders how the shop fixes a flat in ten minutes.",
  goals: ["More bookings"],
  channels: [{ channel: "linkedin", cadence: "3 posts a week" }],
  calendar: [
    {
      id: "a",
      date: "2099-01-05",
      channel: "linkedin",
      title: "First post",
      status: "planned",
    },
  ],
};

interface Seeded {
  userId: string;
  organizationId: string;
  workspaceId: string;
  projectId: string;
  sokoBotId: string;
}

const seeded: Seeded[] = [];
const extraUsers: string[] = [];

async function seedUser(label: string): Promise<string> {
  const id = `recovery-${label}-${randomUUID().slice(0, 8)}`;
  await prisma.user.create({
    data: {
      id,
      name: "Recovery",
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
  return id;
}

/** A hire on cmo-v40 in UTC, its Brand Brain confirmed. */
async function seedCuso(label: string): Promise<Seeded> {
  const userId = await seedUser(label);
  const organizationId = `${userId}-org`;
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Recovery Org",
      slug: organizationId,
      members: { create: { userId, role: "owner" } },
    },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId },
    select: { id: true },
  });
  const project = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: `${label}.example`,
      websiteUrl: `https://${label}.example`,
    },
    select: { id: true },
  });
  await prisma.brandBrain.create({
    data: {
      projectId: project.id,
      body: {},
      confirmedAt: new Date(NOW.getTime() - 9 * HOUR),
    },
  });
  const room = await prisma.chatRoom.create({
    data: {
      organizationId,
      name: "Cuso",
      slug: `cuso-${randomUUID().slice(0, 8)}`,
      createdByUserId: userId,
    },
    select: { id: true },
  });
  const bot = await prisma.sokoBot.create({
    data: {
      sharedRoomId: room.id,
      workspaceId: workspace.id,
      projectId: project.id,
      userId: null,
      createdByUserId: userId,
      versionId: "cmo-v40",
      name: "Cuso",
      ingestTimezone: "UTC",
    },
    select: { id: true },
  });
  const row = {
    userId,
    organizationId,
    workspaceId: workspace.id,
    projectId: project.id,
    sokoBotId: bot.id,
  };
  seeded.push(row);
  return row;
}

async function strategy(cuso: Seeded, createdAt: Date, approved: boolean) {
  return prisma.marketingStrategy.create({
    data: {
      projectId: cuso.projectId,
      plan,
      createdAt,
      approvedAt: approved ? createdAt : null,
    },
    select: { id: true },
  });
}

async function recoveryKeys(userId: string): Promise<string[]> {
  const rows = await prisma.cusoEmailThread.findMany({
    where: { userId, askKey: { startsWith: "recovery:" } },
    select: { askKey: true },
  });
  return rows.map(({ askKey }) => askKey ?? "");
}

let c: Seeded;
let d: Seeded;
let e: Seeded;
/** Approved, then subscribed, then the subscription ended. */
let churned: Seeded;
let cStrategyId: string;
let dStrategyId: string;
let eSubscriptionId: string;

beforeAll(async () => {
  if (!enabled) return;
  // C: a strategy Cuso said is ready, made two hours ago (1st due at 1h).
  c = await seedCuso("stage-c");
  ({ id: cStrategyId } = await strategy(
    c,
    new Date(NOW.getTime() - 2 * HOUR),
    false,
  ));
  // D: approved three hours ago, nothing paid (1st due at 2h).
  d = await seedCuso("stage-d");
  ({ id: dStrategyId } = await strategy(
    d,
    new Date(NOW.getTime() - 3 * HOUR),
    true,
  ));
  churned = await seedCuso("churned");
  await strategy(churned, new Date(NOW.getTime() - 3 * HOUR), true);
  await prisma.polarSubscription.create({
    data: {
      kind: "CMO",
      projectId: churned.projectId,
      organizationId: churned.organizationId,
      polarSubscriptionId: `sub_${randomUUID()}`,
      polarProductId: "prod_starter",
      tier: "starter",
      interval: "month",
      status: "canceled",
      currentPeriodStart: new Date(NOW.getTime() - 2 * HOUR),
      currentPeriodEnd: new Date(NOW.getTime() - HOUR),
      endedAt: new Date(NOW.getTime() - HOUR),
      polarEventAt: NOW,
    },
  });
  // E: paid 25 hours ago, no network connected (1st due at a day).
  e = await seedCuso("stage-e");
  await strategy(e, new Date(NOW.getTime() - 30 * HOUR), true);
  ({ id: eSubscriptionId } = await prisma.polarSubscription.create({
    data: {
      kind: "CMO",
      projectId: e.projectId,
      organizationId: e.organizationId,
      polarSubscriptionId: `sub_${randomUUID()}`,
      polarProductId: "prod_starter",
      tier: "starter",
      interval: "month",
      status: "active",
      currentPeriodStart: new Date(NOW.getTime() - 25 * HOUR),
      currentPeriodEnd: new Date(NOW.getTime() + 30 * 24 * HOUR),
      polarEventAt: NOW,
      createdAt: new Date(NOW.getTime() - 25 * HOUR),
    },
    select: { id: true },
  }));
});

afterAll(async () => {
  for (const row of seeded.splice(0)) {
    await prisma.sokoBotTurn.deleteMany({
      where: { sokoBotId: row.sokoBotId },
    });
    await createNetworkScope("mainnet").networkDb.transaction.deleteMany({
      where: { organizationId: row.organizationId },
    });
    await prisma.cusoEmailThread.deleteMany({ where: { userId: row.userId } });
    await prisma.cusoEmailAskOptIn.deleteMany({
      where: { sokoBotId: row.sokoBotId },
    });
    await prisma.polarSubscription.deleteMany({
      where: { projectId: row.projectId },
    });
    await prisma.marketingStrategy.deleteMany({
      where: { projectId: row.projectId },
    });
    await prisma.sokoBot.deleteMany({ where: { id: row.sokoBotId } });
    await prisma.chatRoom.deleteMany({
      where: { organizationId: row.organizationId },
    });
    await prisma.brandBrain.deleteMany({ where: { projectId: row.projectId } });
    await prisma.project.deleteMany({ where: { id: row.projectId } });
    await prisma.workspace.deleteMany({ where: { id: row.workspaceId } });
    await prisma.organization.deleteMany({
      where: { id: row.organizationId },
    });
    await prisma.user.deleteMany({ where: { id: row.userId } });
  }
  for (const userId of extraUsers.splice(0)) {
    await prisma.cusoEmailThread.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

describe.skipIf(!enabled)("recovery emails against PostgreSQL", () => {
  it("emails each hirer once about their step across two sweeps", async () => {
    const run = { shouldContinue: () => true, now: NOW };
    await sendCusoRecoveryEmails(run);
    expect({
      c: await recoveryKeys(c.userId),
      d: await recoveryKeys(d.userId),
      e: await recoveryKeys(e.userId),
    }).toEqual({
      c: [`recovery:c:1:${cStrategyId}`],
      d: [`recovery:d:1:${dStrategyId}`],
      e: [`recovery:e:1:${eSubscriptionId}`],
    });
    const started = (userId: string) =>
      m.startTurn.mock.calls.filter(([turn]) => turn.userId === userId).length;
    for (const hirer of [c, d, e]) expect(started(hirer.userId)).toBe(1);
    // A subscription that ended is no checkout: Polar emails about it.
    expect(await recoveryKeys(churned.userId)).toEqual([]);
    expect(started(churned.userId)).toBe(0);

    // Ten minutes on, the rows are found again and nothing starts.
    await sendCusoRecoveryEmails({
      ...run,
      now: new Date(NOW.getTime() + 10 * 60_000),
    });
    for (const hirer of [c, d, e]) {
      expect(await recoveryKeys(hirer.userId)).toHaveLength(1);
      expect(started(hirer.userId)).toBe(1);
    }
  });

  it("does not also send the hirer at C the opt-in strategy ask, but sends it to another member", async () => {
    const admin = await seedUser("stage-c-admin");
    extraUsers.push(admin);
    await prisma.member.create({
      data: { organizationId: c.organizationId, userId: admin, role: "admin" },
    });
    for (const userId of [c.userId, admin])
      await prisma.cusoEmailAskOptIn.create({
        data: { userId, sokoBotId: c.sokoBotId },
      });

    await sendCusoEmailAsks({ now: NOW });

    const askedTo = m.draftCreate.mock.calls.map(([draft]) => draft.to);
    expect(askedTo).toContain(`${admin}@example.test`);
    expect(askedTo).not.toContain(`${c.userId}@example.test`);
  });
  it("reads checkout, Tester credits included, inside the settling turn's transaction", async () => {
    const { isCmoAtCheckout } = await import("@/services/cmo-billing.service");
    const scope = createNetworkScope("mainnet");
    const atCheckout = () =>
      prisma.$transaction((tx) => isCmoAtCheckout(scope, d.projectId, tx), {
        timeout: 5_000,
      });
    await expect(atCheckout()).resolves.toBe(true);

    await scope.networkDb.transaction.create({
      data: {
        amount: 10n,
        organizationId: d.organizationId,
        sourceCreditBucket: {
          create: {
            amount: 10n,
            organizationId: d.organizationId,
            projectId: d.projectId,
            referenceType: CreditBucketReferenceType.CMO_TESTER_CREDITS,
          },
        },
      },
    });
    await expect(atCheckout()).resolves.toBe(false);
    // An ended subscription is no checkout either.
    await expect(
      prisma.$transaction((tx) =>
        isCmoAtCheckout(scope, churned.projectId, tx),
      ),
    ).resolves.toBe(false);
  });
  it("answers 3 replies on email D's thread free, and pauses the 4th", async () => {
    const {
      recordSokoBotTurnUsage,
      requireCmoCheckoutReplyLeft,
      requireSokoBotTurnFunding,
    } = await import("@/services/soko-bot-billing.service");
    // Its own Cuso at checkout: an earlier test gave D's Tester credits.
    const d = await seedCuso("replies");
    const { id: strategyId } = await strategy(
      d,
      new Date(NOW.getTime() - 3 * HOUR),
      true,
    );
    const bot = await prisma.sokoBot.findUniqueOrThrow({
      where: { id: d.sokoBotId },
      select: { sharedRoomId: true },
    });
    const roomId = bot.sharedRoomId ?? "";
    const thread = await prisma.cusoEmailThread.create({
      data: {
        resendInboxId: m.inboxId,
        userId: d.userId,
        sokoBotId: d.sokoBotId,
        state: "ROUTED",
        askKey: `recovery:d:1:${strategyId}`,
      },
      select: { id: true },
    });
    // Another of his email threads: its replies are no D replies.
    const otherThread = await prisma.cusoEmailThread.create({
      data: {
        resendInboxId: m.inboxId,
        userId: d.userId,
        sokoBotId: d.sokoBotId,
        state: "ROUTED",
        askKey: `strategy:${strategyId}`,
      },
      select: { id: true },
    });
    /**
     * A mention of Cuso in his room: a reply by email to `threadId`, or a
     * plain chat message when it is null.
     */
    const reply = async (threadId: string | null = thread.id) => {
      const message = await prisma.chatRoomMessage.create({
        data: {
          roomId,
          senderUserId: d.userId,
          content: "What does the plan include?",
          ...(threadId
            ? { metadata: { source: "email", email_thread_id: threadId } }
            : {}),
        },
      });
      const response = await prisma.chatRoomMessage.create({
        data: { roomId, senderSokoBotId: d.sokoBotId, content: "" },
      });
      return prisma.chatRoomMention.create({
        data: {
          messageId: message.id,
          sokoBotId: d.sokoBotId,
          responseMessageId: response.id,
          status: "sent",
        },
        select: { id: true, responseMessageId: true },
      });
    };
    const answered = async (
      mention: { id: string; responseMessageId: string | null },
      status: "COMPLETED" | "FAILED" = "COMPLETED",
    ) =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: d.sokoBotId,
          workspaceId: d.workspaceId,
          source: "CHAT",
          status,
          clientTurnId: `chat:${mention.id}`,
          userMessage: "What does the plan include?",
          chatMentionId: mention.id,
          chatResponseMessageId: mention.responseMessageId,
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          destinationRoomId: roomId,
          destinationAudience: { userIds: [], coworkerIds: [], botIds: [] },
        },
      });
    const fund = (mentionId: string) =>
      requireSokoBotTurnFunding(null, d.sokoBotId, {
        chatMentionId: mentionId,
      });

    for (let n = 0; n < 2; n += 1) await answered(await reply());
    // None of these uses up a free answer on the D thread: a failed answer
    // on it, plain chat, and a reply on another email thread.
    await answered(await reply(), "FAILED");
    await answered(await reply(null));
    await answered(await reply(otherThread.id));

    const third = await reply();
    await expect(fund(third.id)).resolves.toEqual({
      checkoutReplyThreadId: thread.id,
    });
    const thirdTurn = await answered(third);
    const fourth = await reply();
    await expect(fund(fourth.id)).rejects.toMatchObject({
      reason: "cmo_paused",
    });
    // Two replies that passed the gate together: the bot lock's recount
    // leaves out the turn being reserved, so the 3rd still fits, and a
    // 4th that waited for the lock does not.
    await expect(
      prisma.$transaction((tx) =>
        requireCmoCheckoutReplyLeft(tx, d.sokoBotId, thread.id, thirdTurn.id),
      ),
    ).resolves.toBeUndefined();
    await expect(
      prisma.$transaction((tx) =>
        requireCmoCheckoutReplyLeft(tx, d.sokoBotId, thread.id),
      ),
    ).rejects.toMatchObject({ reason: "cmo_paused" });

    // The charge counts only answers before the turn: the 3rd stays free
    // with a 4th after it, and the 4th is charged.
    const fourthTurn = await answered(fourth);
    const charge = (turnId: string) =>
      prisma.$transaction((tx) =>
        recordSokoBotTurnUsage(
          {
            turnId,
            sokoBotId: d.sokoBotId,
            userId: null,
            costUsdMicros: 1_000_000n,
          },
          tx,
          createNetworkScope("mainnet"),
        ),
      );
    await expect(charge(thirdTurn.id)).resolves.toMatchObject({
      shortfall: false,
      chargedCents: 0n,
    });
    await expect(charge(fourthTurn.id)).resolves.toMatchObject({
      shortfall: true,
    });
  });
});
