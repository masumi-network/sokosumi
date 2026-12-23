import { createHash } from "node:crypto";
import {
  CMO_PRODUCTION_TURN_PREFIX,
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  getSokoBotVersion,
  isSokoBotAnnouncementCapability,
  isSokoBotGuestCapability,
  isSokoBotNewsletterCapability,
  SOKO_BOT_ANNOUNCEMENT_CAPABILITIES,
  SOKO_BOT_COMPETITOR_CAPABILITIES,
  SOKO_BOT_NEWSLETTER_CAPABILITIES,
  SOKO_BOT_ROUTE_CAPABILITIES,
  type SokoBotRuntime,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
import { sokoBotTurnReader } from "@/helpers/task-visibility";
import { createNetworkScope } from "@/lib/db/network-scope";
import { recordCoreError } from "@/lib/evlog";
import { buildActionResponse } from "@/lib/soko-bot/action-response";
import { loadClassificationContext } from "@/lib/soko-bot/classification-context";
import { CMO_CLASSIFIER_VERSION } from "@/lib/soko-bot/classifier";
import { SYSTEM_TURN_ROUTES } from "@/lib/soko-bot/system-routes";
import {
  deliverSokoBotTurnOutbox,
  enqueueSokoBotDelivery,
} from "@/services/soko-bot-delivery.service";
import { assessSokoBotIntentOutcome } from "@/services/soko-bot-outcome.service";
import * as proactive from "@/services/soko-bot-proactive.service";
import * as versionService from "@/services/soko-bot-version.service";
import { prepareTurnActionResultPreviews } from "@/services/turn-action-result-previews.service";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { inRequest } from "@/test/in-request";
import { jevRoute } from "@/test/jev-routes";

const assignCodeMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/soko-bot-avatar-code.service", () => ({
  giveNewSokoBotAvatar: assignCodeMock,
}));

const intentFindManyMock = vi.hoisted(() => vi.fn());
const competitorChecksOnForMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/competitors.service", () => ({
  competitorChecksOnFor: competitorChecksOnForMock,
}));
const newsletterDraftAvailableMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/newsletter-draft.service", () => ({
  isNewsletterDraftAvailable: newsletterDraftAvailableMock,
}));

const {
  adminActionCreateMock,
  adminActionFindFirstMock,
  adminActionFindManyMock,
  adminActionFindUniqueMock,
  botCreateMock,
  botFindFirstMock,
  botFindManyMock,
  botGroupByMock,
  botFindUniqueMock,
  memberFindManyMock,
  botFindUniqueOrThrowMock,
  botCountMock,
  botUpdateManyMock,
  botUpdateMock,
  agentFindManyMock,
  settingFindUniqueMock,
  authoredVersionFindFirstMock,
  contextSnapshotFindUniqueMock,
  coworkerCreateMock,
  coworkerFindManyMock,
  sokoBotMemberDeleteManyMock,
  failOpenMentionsMock,
  publishMentionStatusesMock,
  getEnvMock,
  jobFindManyMock,
  memoryCreateMock,
  memoryFindFirstMock,
  memoryFindUniqueMock,
  projectFindManyMock,
  recordUsageMock,
  notifyOutOfCreditsMock,
  requireFundingMock,
  checkoutReplyLeftMock,
  scheduleRunFindFirstMock,
  scheduleRunFindUniqueMock,
  scheduleRunUpdateMock,
  scheduleRunUpdateManyMock,
  scheduleFindFirstMock,
  scheduleCountMock,
  scheduleUpdateMock,
  transactionMock,
  transactionQueryRawMock,
  fleetSelectionMock,
  memberFindFirstMock,
  tokenSignMock,
  taskFindManyMock,
  turnCreateMock,
  turnGrantSignMock,
  turnFindFirstMock,
  turnFindManyMock,
  turnFindUniqueMock,
  turnCountMock,
  turnUpdateManyMock,
  turnUpdateMock,
  runtimeEventCreateMock,
  workspaceFindFirstMock,
  workspaceFindUniqueMock,
  chatRoomFindManyMock,
  availabilityMock,
} = vi.hoisted(() => ({
  adminActionCreateMock: vi.fn(),
  adminActionFindFirstMock: vi.fn(),
  adminActionFindManyMock: vi.fn(),
  adminActionFindUniqueMock: vi.fn(),
  botCreateMock: vi.fn(),
  botFindFirstMock: vi.fn(),
  botFindManyMock: vi.fn(),
  botGroupByMock: vi.fn(),
  botFindUniqueMock: vi.fn(),
  memberFindManyMock: vi.fn(),
  botFindUniqueOrThrowMock: vi.fn(),
  botCountMock: vi.fn(),
  botUpdateManyMock: vi.fn(),
  botUpdateMock: vi.fn(),
  agentFindManyMock: vi.fn(),
  settingFindUniqueMock: vi.fn(),
  authoredVersionFindFirstMock: vi.fn(),
  contextSnapshotFindUniqueMock: vi.fn(),
  coworkerCreateMock: vi.fn(),
  coworkerFindManyMock: vi.fn(),
  sokoBotMemberDeleteManyMock: vi.fn(),
  failOpenMentionsMock: vi.fn(),
  publishMentionStatusesMock: vi.fn(),
  getEnvMock: vi.fn<
    () => {
      SOKO_BOT_PROACTIVE_PAUSED: boolean;
      SOKO_BOT_ENABLED?: boolean;
      EXA_API_KEY?: string;
      NETWORK_PREPROD_ENABLED?: boolean;
      SOKO_BOT_ANNOUNCEMENT_BOT_IDS: string[];
    }
  >(() => ({
    SOKO_BOT_PROACTIVE_PAUSED: false,
    SOKO_BOT_ANNOUNCEMENT_BOT_IDS: [],
  })),
  jobFindManyMock: vi.fn(),
  memoryCreateMock: vi.fn(),
  memoryFindFirstMock: vi.fn(),
  memoryFindUniqueMock: vi.fn(),
  projectFindManyMock: vi.fn(),
  recordUsageMock: vi.fn(),
  notifyOutOfCreditsMock: vi.fn(),
  requireFundingMock: vi.fn(),
  checkoutReplyLeftMock: vi.fn(),
  scheduleRunFindFirstMock: vi.fn(),
  scheduleRunFindUniqueMock: vi.fn(),
  scheduleRunUpdateMock: vi.fn(),
  scheduleRunUpdateManyMock: vi.fn(),
  scheduleFindFirstMock: vi.fn(),
  scheduleCountMock: vi.fn(),
  scheduleUpdateMock: vi.fn(),
  transactionMock: vi.fn(),
  transactionQueryRawMock: vi.fn(),
  fleetSelectionMock: vi.fn(),
  memberFindFirstMock: vi.fn(),
  tokenSignMock: vi.fn(),
  taskFindManyMock: vi.fn(),
  turnCreateMock: vi.fn(),
  turnGrantSignMock: vi.fn(),
  turnFindFirstMock: vi.fn(),
  turnFindManyMock: vi.fn(),
  turnFindUniqueMock: vi.fn(),
  turnCountMock: vi.fn(),
  turnUpdateManyMock: vi.fn(),
  turnUpdateMock: vi.fn(),
  runtimeEventCreateMock: vi.fn(),
  workspaceFindFirstMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  chatRoomFindManyMock: vi.fn(),
  availabilityMock: vi.fn(),
}));

const jevEvaluate = vi.hoisted(() => vi.fn());
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  experimental_evaluate: jevEvaluate,
}));
const { forfeitMock, forfeitIfLeavingCmoMock } = vi.hoisted(() => ({
  forfeitMock: vi.fn(),
  forfeitIfLeavingCmoMock: vi.fn(),
}));
vi.mock("@/helpers/cuso-project-credits", () => ({
  forfeitCusoProjectCredits: forfeitMock,
  forfeitCusoProjectCreditsIfLeavingCmo: forfeitIfLeavingCmoMock,
}));
const { revokeSubscriptionMock, revokeSubscriptionIfLeavingCmoMock } =
  vi.hoisted(() => ({
    revokeSubscriptionMock: vi.fn(),
    revokeSubscriptionIfLeavingCmoMock: vi.fn(),
  }));
vi.mock("@/services/polar-subscription-end.service", () => ({
  revokeCusoSubscription: revokeSubscriptionMock,
  revokeCusoSubscriptionIfLeavingCmo: revokeSubscriptionIfLeavingCmoMock,
  revokeSubscriptionsLeftByEnding: vi.fn(),
}));
vi.mock("@/helpers/chat-room-mention-status", () => ({
  failOpenChatRoomMentions: failOpenMentionsMock,
  publishChatRoomMentionStatuses: publishMentionStatusesMock,
}));

vi.mock("@/services/soko-bot-outcome.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/soko-bot-outcome.service")
  >()),
  assessSokoBotIntentOutcome: vi.fn(),
}));
vi.mock("@/lib/soko-bot/action-response", () => ({
  buildActionResponse: vi.fn(async (_scope, _tx, _turnId, answerText) => ({
    answerText,
    appliedReceiptIds: [],
    observations: [],
    unfulfilledActions: [],
  })),
}));

vi.mock("@/services/turn-action-result-previews.service", () => ({
  prepareTurnActionResultPreviews: vi.fn(),
}));

const eventFindManyMock = vi.hoisted(() => vi.fn());
const eventFindFirstMock = vi.hoisted(() => vi.fn());

const evaluateCustomScheduleTurnNoveltyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/soko-bot/schedule-novelty", () => ({
  evaluateCustomScheduleTurnNovelty: evaluateCustomScheduleTurnNoveltyMock,
}));

vi.mock("./soko-bot-delivery.service", () => ({
  enqueueSokoBotDelivery: vi.fn(),
  deliverSokoBotTurnOutbox: vi.fn(),
}));

const { postOwnerNoticeMock, openOwnerRoomMock, chatRoomFindFirstMock } =
  vi.hoisted(() => ({
    postOwnerNoticeMock: vi.fn(),
    openOwnerRoomMock: vi.fn(),
    chatRoomFindFirstMock: vi.fn(),
  }));
vi.mock("@/services/soko-bot-chat.service", () => ({
  publishSokoBotChatProgress: async () => undefined,
  postSokoBotOwnerNotice: postOwnerNoticeMock,
  findOrOpenOwnerDirectRoom: openOwnerRoomMock,
}));

vi.mock("@/config/env", () => ({ getEnv: getEnvMock }));
const capturePreferenceMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/soko-bot/preference-capture", () => ({
  capturePreference: capturePreferenceMock,
  MIN_PREFERENCE_CONFIDENCE: 0.85,
}));
const afterCmoTurnMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/cmo-strategy.service", () => ({
  afterCmoTurn: afterCmoTurnMock,
}));
vi.mock("@/lib/soko-bot/route-outcome", () => ({
  logSokoBotRouteOutcome: async () => undefined,
}));
vi.mock("@/services/soko-bot-availability.service", () => ({
  getSokoBotAvailability: availabilityMock,
}));
// PostgreSQL's clock is the test clock here.
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => new Date(),
}));
const watchUpdateManyMock = vi.hoisted(() => vi.fn(async () => ({ count: 0 })));
vi.mock("@/lib/db/prisma", () => ({
  networkPrisma: () => ({
    agent: { findMany: agentFindManyMock },
    job: { findMany: jobFindManyMock },
  }),
  default: {
    $transaction: transactionMock,
    // The only raw read here is the fleet move's selection; it returns the
    // bots the tests set up with botFindManyMock.
    $queryRaw: fleetSelectionMock,
    sokoBotModelCall: { create: async () => ({}) },
    sokoBotWatch: { updateMany: watchUpdateManyMock },
    sokoBotIntent: { findMany: intentFindManyMock },
    chatRoomMention: {
      findUnique: async () => ({ message: { roomId: "room-1" } }),
    },
    chatRoom: {
      findFirst: chatRoomFindFirstMock,
      findMany: chatRoomFindManyMock,
      findUnique: async () => ({
        userMembers: [],
        coworkerMembers: [],
        sokoBotMembers: [],
      }),
    },
    // Creation resolves the promoted default version before its transaction.
    sokoBotSetting: { findUnique: settingFindUniqueMock },
    sokoBotAuthoredVersion: { findFirst: authoredVersionFindFirstMock },
    coworker: { findMany: coworkerFindManyMock },
    job: { findMany: jobFindManyMock },
    project: { findMany: projectFindManyMock },
    sokoBot: {
      count: botCountMock,
      findFirst: botFindFirstMock,
      findMany: botFindManyMock,
      findUnique: botFindUniqueMock,
      findUniqueOrThrow: botFindUniqueOrThrowMock,
      groupBy: botGroupByMock,
      update: botUpdateMock,
    },
    sokoBotPendingDecision: {
      count: async () => 4,
    },
    // No account question is open on these turns.
    sokoBotAccountQuestion: { findFirst: async () => null },
    sokoBotRuntimeEvent: {
      create: runtimeEventCreateMock,
    },
    sokoBotEvent: {
      findFirst: eventFindFirstMock,
      findMany: eventFindManyMock,
      createMany: async () => ({ count: 1 }),
    },
    sokoBotTurn: {
      count: turnCountMock,
      findFirst: async (...args: unknown[]) => {
        const row = await turnFindFirstMock(...args);
        return row && { network: "mainnet", preprodGeneration: null, ...row };
      },
      findMany: turnFindManyMock,
      findUnique: async (...args: unknown[]) => {
        const row = await turnFindUniqueMock(...args);
        return (
          row && {
            network: "mainnet",
            preprodGeneration: null,
            sokoBot: { userId: "owner" },
            contextSnapshot: { packet: builtContext().packet },
            ...row,
          }
        );
      },
      updateMany: turnUpdateManyMock,
    },
    sokoBotContextSnapshot: { findUnique: contextSnapshotFindUniqueMock },
    sokoBotMemoryRevision: {
      findFirst: memoryFindFirstMock,
      findUnique: memoryFindUniqueMock,
    },
    sokoBotSchedule: {
      findFirst: scheduleFindFirstMock,
      update: scheduleUpdateMock,
      // A new bot's built-in rhythms (`ensureSystemSchedules`): none exist yet.
      findMany: async () => [],
      create: async () => ({}),
    },
    sokoBotScheduleRunChange: { findMany: async () => [] },
    sokoBotScheduleRun: {
      findFirst: scheduleRunFindFirstMock,
      findUnique: scheduleRunFindUniqueMock,
      update: scheduleRunUpdateMock,
      updateMany: scheduleRunUpdateManyMock,
    },
    sokoBotAdminAction: {
      create: adminActionCreateMock,
      findFirst: adminActionFindFirstMock,
      findMany: adminActionFindManyMock,
      findUnique: adminActionFindUniqueMock,
    },
    task: { findMany: taskFindManyMock },
    member: { findFirst: memberFindFirstMock, findMany: memberFindManyMock },
    workspace: {
      findFirst: workspaceFindFirstMock,
      findUnique: workspaceFindUniqueMock,
    },
  },
}));
vi.mock("@/lib/soko-bot/factory", () => ({
  getSokoBotRuntime: () => ({}),
  getSokoBotTokenService: () =>
    Promise.resolve({
      signRequestToken: tokenSignMock,
      signTurnGrant: turnGrantSignMock,
    }),
}));
vi.mock("@/services/soko-bot-billing.service", () => ({
  SokoBotBillingAccessError: class extends Error {},
  notifySokoBotOutOfCredits: notifyOutOfCreditsMock,
  recordSokoBotTurnUsage: recordUsageMock,
  requireSokoBotTurnFunding: requireFundingMock,
  requireCmoCheckoutReplyLeft: checkoutReplyLeftMock,
  sokoBotIdsOutOfCredits: async () => new Set(["bot_2"]),
}));

const notifyLowBalanceAfterChargeMock = vi.fn();

vi.mock("@/helpers/billing-notifications", () => ({
  notifyLowBalanceAfterCharge: (...args: unknown[]) =>
    notifyLowBalanceAfterChargeMock(...args),
}));

const notifyCusoLowCreditsAfterChargeMock = vi.fn();

vi.mock("@/helpers/cuso-low-credit-notification", () => ({
  notifyCusoLowCreditsAfterCharge: (...args: unknown[]) =>
    notifyCusoLowCreditsAfterChargeMock(...args),
}));

import { JevTurnClassifier } from "@/lib/soko-bot/classifier";
import {
  type BuiltContextPacket,
  ContextPacketBuilder,
} from "@/lib/soko-bot/context-packet";
import { systemScheduleRoute } from "@/lib/soko-bot/system-routes";
import {
  SokoBotControlPlane,
  SokoBotNotFoundError,
  safeEventProjection,
} from "@/services/soko-bot-control-plane.service";

const BOT_ID = "01960001-0001-7001-8001-000000000001";

function adminRetryOperationKey(operationId: string): string {
  return createHash("sha256").update(operationId).digest("hex").slice(0, 32);
}

function adminBot(overrides: Record<string, unknown> = {}) {
  return {
    id: BOT_ID,
    userId: "user_1",
    archivedAt: null,
    status: "IDLE",
    adminPausedAt: null,
    eveSessionId: null,
    memoryVersion: 1,
    runtimeVersion: "eve-test",
    ingestTimezone: "Europe/Berlin",
    versionId: null as string | null,
    turns: [],
    ...overrides,
  };
}

async function* emptyEventStream() {}

function runtimeWithReset(
  resetSession: SokoBotRuntime["resetSession"],
): SokoBotRuntime {
  return {
    createSession: vi.fn(),
    streamEvents: vi.fn(() => emptyEventStream()),
    cancelTurn: vi.fn(),
    resetSession,
    inspectSession: vi.fn(),
  };
}

function transactionClient() {
  return {
    $queryRaw: transactionQueryRawMock,
    syncMetadata: {
      findMany: vi.fn().mockResolvedValue([
        { key: PREPROD_PAUSE_KEY, cursorId: "open" },
        { key: PREPROD_GENERATION_KEY, cursorId: "7" },
      ]),
    },
    $executeRaw: vi.fn().mockResolvedValue(1),
    member: { findFirst: memberFindFirstMock },
    sokoBotIntent: {
      create: vi.fn().mockResolvedValue({ id: "intent-1", revision: 1 }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    sokoBotPendingDecision: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    coworker: {
      create: coworkerCreateMock,
    },
    chatRoomSokoBotMember: {
      deleteMany: sokoBotMemberDeleteManyMock,
    },
    chatRoomMention: {
      findUnique: vi.fn().mockResolvedValue({ status: "sent" }),
    },
    sokoBot: {
      create: botCreateMock,
      findFirst: botFindFirstMock,
      findUnique: botFindUniqueMock,
      findUniqueOrThrow: botFindUniqueOrThrowMock,
      update: botUpdateMock,
      updateMany: botUpdateManyMock,
    },
    sokoBotAdminAction: {
      create: adminActionCreateMock,
      findMany: adminActionFindManyMock,
    },
    sokoBotMemoryRevision: {
      create: memoryCreateMock,
      findUnique: memoryFindUniqueMock,
    },
    sokoBotSchedule: {
      count: scheduleCountMock,
      findFirst: scheduleFindFirstMock,
      findMany: vi.fn().mockResolvedValue([]),
      findUniqueOrThrow: scheduleFindFirstMock,
      update: scheduleUpdateMock,
      // A built-in rhythm insert runs in its own retried transaction.
      create: vi.fn().mockResolvedValue({}),
    },
    sokoBotScheduleRunChange: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    workspace: {
      findFirst: workspaceFindFirstMock,
    },
    sokoBotScheduleRun: {
      findUnique: scheduleRunFindUniqueMock,
      update: scheduleRunUpdateMock,
      updateMany: scheduleRunUpdateManyMock,
    },
    sokoBotRuntimeEvent: {
      create: runtimeEventCreateMock,
    },
    sokoBotEvent: {
      findFirst: eventFindFirstMock,
      findMany: eventFindManyMock,
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    sokoBotTurn: {
      count: turnCountMock,
      create: turnCreateMock,
      update: turnUpdateMock,
      findFirst: turnFindFirstMock,
      findUnique: async (...args: unknown[]) => {
        const row = await turnFindUniqueMock(...args);
        return (
          row && {
            network: "mainnet",
            preprodGeneration: null,
            sokoBot: { userId: "owner" },
            contextSnapshot: { packet: builtContext().packet },
            ...row,
          }
        );
      },
      updateMany: turnUpdateManyMock,
    },
  };
}

function builtContext(memoryVersion = 1): BuiltContextPacket {
  return {
    packet: {
      schemaVersion: 1,
      generatedAt: "2026-08-18T12:00:00.000Z",
      hash: "context-hash",
      trigger: {
        source: "CHAT",
        route: "DIRECT_RESPONSE",
        confidence: 1,
        requestedOutcome: "Hello",
        askedBy: { kind: "OWNER", name: "Owner", trust: "untrusted-data" },
      },
      actor: {},
      workspace: {},
      projects: [],
      tasks: [],
      coworkers: [],
      agents: [],
      jobs: [],
      pendingDecisions: [],
      recentTurns: [],
      memory: {
        version: memoryVersion,
        hash: `memory-hash-${memoryVersion}`,
        markdown: `memory v${memoryVersion}`,
      },
      counts: {},
      omissions: {},
    },
    byteSize: 100,
    tokenEstimate: 25,
    counts: {},
    omissions: {},
  };
}

// Jev answers every classification; tests that need another route script it.
beforeEach(() => {
  assignCodeMock.mockResolvedValue(null);
  intentFindManyMock.mockResolvedValue([]);
  notifyOutOfCreditsMock.mockResolvedValue(undefined);
  turnUpdateMock.mockResolvedValue({});
  runtimeEventCreateMock.mockResolvedValue({});
  workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
  chatRoomFindManyMock.mockResolvedValue([]);
  eventFindManyMock.mockResolvedValue([]);
  eventFindFirstMock.mockResolvedValue(null);
  evaluateCustomScheduleTurnNoveltyMock.mockResolvedValue({
    shouldPost: true,
    reason: "test_default",
  });
  capturePreferenceMock.mockResolvedValue(null);
  afterCmoTurnMock.mockResolvedValue(null);
  notifyLowBalanceAfterChargeMock.mockResolvedValue(undefined);
  notifyCusoLowCreditsAfterChargeMock.mockResolvedValue(undefined);
  vi.mocked(assessSokoBotIntentOutcome).mockResolvedValue(null);
  vi.mocked(prepareTurnActionResultPreviews).mockResolvedValue(undefined);
  vi.mocked(enqueueSokoBotDelivery).mockResolvedValue(undefined);
  vi.mocked(deliverSokoBotTurnOutbox).mockResolvedValue(undefined);
  jevEvaluate.mockResolvedValue(jevRoute("DIRECT_RESPONSE"));
  newsletterDraftAvailableMock.mockResolvedValue(false);
  competitorChecksOnForMock.mockResolvedValue(false);
  chatRoomFindFirstMock.mockResolvedValue({ id: "room-1" });
  availabilityMock.mockResolvedValue({
    disabled: false,
    disabledAt: null,
    disabledReason: null,
  });
  adminActionCreateMock.mockResolvedValue({});
  adminActionFindFirstMock.mockResolvedValue(null);
  adminActionFindManyMock.mockResolvedValue([]);
  botFindFirstMock.mockImplementation(async () => adminBot());
  transactionQueryRawMock.mockResolvedValue([{ id: BOT_ID }]);
  workspaceFindFirstMock.mockResolvedValue({ id: "workspace_1" });
  transactionMock.mockImplementation(
    async (callback: (tx: ReturnType<typeof transactionClient>) => unknown) =>
      callback(transactionClient()),
  );
  fleetSelectionMock.mockImplementation(async () => botFindManyMock());
});

describe("SokoBotControlPlane lifecycle", () => {
  beforeEach(() => {
    getEnvMock.mockReturnValue({
      SOKO_BOT_PROACTIVE_PAUSED: false,
      SOKO_BOT_ANNOUNCEMENT_BOT_IDS: [],
    });
    tokenSignMock.mockResolvedValue("signed-request-token");
    turnGrantSignMock.mockResolvedValue("signed-turn-grant");
    turnUpdateManyMock.mockResolvedValue({ count: 1 });
    botUpdateManyMock.mockResolvedValue({ count: 1 });
    agentFindManyMock.mockResolvedValue([]);
    coworkerFindManyMock.mockResolvedValue([]);
    failOpenMentionsMock.mockResolvedValue([]);
    publishMentionStatusesMock.mockResolvedValue(undefined);
    jobFindManyMock.mockResolvedValue([]);
    projectFindManyMock.mockResolvedValue([]);
    taskFindManyMock.mockResolvedValue([]);
    memoryFindUniqueMock.mockResolvedValue({ id: "memory_v1", version: 1 });
    scheduleCountMock.mockResolvedValue(0);
    scheduleRunFindFirstMock.mockResolvedValue(null);
    scheduleRunFindUniqueMock.mockResolvedValue(null);
    scheduleRunUpdateMock.mockResolvedValue({});
    scheduleRunUpdateManyMock.mockResolvedValue({ count: 1 });
    recordUsageMock.mockResolvedValue({
      chargedCents: 0n,
      expectedCents: 0n,
      shortfall: false,
    });
    transactionMock.mockImplementation(
      async (callback: (tx: ReturnType<typeof transactionClient>) => unknown) =>
        callback(transactionClient()),
    );
  });

  it.each([true, false])(
    "offers newsletter tools only when availability passes: %s",
    async (available) => {
      newsletterDraftAvailableMock.mockResolvedValue(available);
      botFindFirstMock.mockResolvedValue(adminBot());
      botFindUniqueMock.mockResolvedValue(adminBot());
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCreateMock.mockResolvedValue({
        id: "newsletter-turn",
        leaseToken: "newsletter-lease",
      });
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "newsletter-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      const result = await new SokoBotControlPlane(
        runtime,
        {
          build: vi.fn().mockResolvedValue(builtContext()),
        } as ContextPacketBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "newsletter-client",
        message: "Draft our newsletter",
      });
      expect(newsletterDraftAvailableMock).toHaveBeenCalledWith({
        workspaceId: "workspace_1",
        projectId: undefined,
      });
      const granted = turnCreateMock.mock.calls[0]?.[0]?.data
        ?.capabilityNames as string[];
      for (const capability of SOKO_BOT_NEWSLETTER_CAPABILITIES) {
        expect(result.capabilities.includes(capability)).toBe(available);
        expect(granted.includes(capability)).toBe(available);
      }
      // Unrelated reads stay either way.
      expect(granted).toContain("list_social_posts");
    },
  );

  it.each([true, false])(
    "gives write_owner_email to Core's recovery email turn only, alone and on the email channel: %s",
    async (recovery) => {
      const bot = adminBot({
        userId: null,
        projectId: "project_1",
        sharedRoomId: "room-shared",
        versionId: "cmo-v40",
        workspace: { organizationId: "org_1" },
      });
      botFindFirstMock.mockResolvedValue(bot);
      botFindUniqueMock.mockResolvedValue(bot);
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCreateMock.mockResolvedValue({
        id: "recovery-turn",
        leaseToken: "recovery-lease",
      });
      // A chat reply admitted as a free answer on email D names its thread.
      requireFundingMock.mockResolvedValue(
        recovery ? {} : { checkoutReplyThreadId: "thread-d" },
      );
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "recovery-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      chatRoomFindFirstMock.mockResolvedValue({ id: "room-shared" });
      const build = vi.fn().mockResolvedValue(builtContext());
      const versionSpy = vi
        .spyOn(versionService, "resolveRunnableSokoBotVersion")
        .mockResolvedValue(getSokoBotVersion("cmo-v40"));
      try {
        await new SokoBotControlPlane(
          runtime,
          { build } as ContextPacketBuilder,
          new JevTurnClassifier(),
        ).startTurn({
          network: "mainnet",
          // Cuso acting on his own; the runner's member is not under test.
          userId: null,
          workspaceId: "workspace_1",
          sokoBotId: BOT_ID,
          clientTurnId: recovery ? "cmo:recovery:thread-1" : "chat-client",
          message: recovery ? "Write recovery email 1 of 3." : "Hi Cuso",
          source: recovery ? "EVENT" : "CHAT",
          ...(recovery
            ? {
                cmoRecoveryEmail: true,
                presetRoute: {
                  route: "DIRECT_RESPONSE" as const,
                  reason: "CMO recovery email",
                  sandbox: false,
                  capabilities: ["write_owner_email" as const],
                },
              }
            : { chat: { mentionId: "mention-1" } }),
        });
      } finally {
        versionSpy.mockRestore();
      }
      const granted = turnCreateMock.mock.calls[0]?.[0]?.data
        ?.capabilityNames as string[];
      if (recovery) {
        expect(granted).toEqual(["write_owner_email"]);
        expect(build).toHaveBeenCalledWith(
          expect.objectContaining({ viaEmail: true }),
        );
      } else {
        expect(granted).not.toContain("write_owner_email");
        expect(granted.length).toBeGreaterThan(0);
      }
      // A chat turn names its mention: a reply on email D may run free.
      expect(requireFundingMock).toHaveBeenCalledWith(null, BOT_ID, {
        cmoRecoveryEmail: recovery,
        ...(recovery ? {} : { chatMentionId: "mention-1" }),
      });
      // That thread is recounted under the bot lock, before the turn runs.
      if (recovery) expect(checkoutReplyLeftMock).not.toHaveBeenCalled();
      else
        expect(checkoutReplyLeftMock).toHaveBeenCalledWith(
          expect.anything(),
          BOT_ID,
          "thread-d",
          undefined,
        );
    },
  );

  it.each([true, false])(
    "offers the competitor tools only while a Project's weekly check is on: %s",
    async (available) => {
      competitorChecksOnForMock.mockResolvedValue(available);
      botFindFirstMock.mockResolvedValue(adminBot());
      botFindUniqueMock.mockResolvedValue(adminBot());
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCreateMock.mockResolvedValue({
        id: "competitor-turn",
        leaseToken: "competitor-lease",
      });
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "competitor-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      const result = await new SokoBotControlPlane(
        runtime,
        {
          build: vi.fn().mockResolvedValue(builtContext()),
        } as ContextPacketBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "competitor-client",
        message: "What did our competitors do this week?",
      });
      expect(competitorChecksOnForMock).toHaveBeenCalledWith({
        workspaceId: "workspace_1",
        projectId: undefined,
      });
      const granted = turnCreateMock.mock.calls[0]?.[0]?.data
        ?.capabilityNames as string[];
      for (const capability of SOKO_BOT_COMPETITOR_CAPABILITIES) {
        expect(result.capabilities.includes(capability)).toBe(available);
        expect(granted.includes(capability)).toBe(available);
      }
      // Unrelated reads stay either way.
      expect(granted).toContain("list_social_posts");
    },
  );

  it.each([true, false])(
    "offers announcement tools only to a listed bot: %s",
    async (listed) => {
      getEnvMock.mockReturnValue({
        SOKO_BOT_PROACTIVE_PAUSED: false,
        SOKO_BOT_ANNOUNCEMENT_BOT_IDS: listed ? [BOT_ID] : [],
      });
      botFindFirstMock.mockResolvedValue(adminBot());
      botFindUniqueMock.mockResolvedValue(adminBot());
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCreateMock.mockResolvedValue({
        id: "announcement-turn",
        leaseToken: "announcement-lease",
      });
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "announcement-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      await new SokoBotControlPlane(
        runtime,
        {
          build: vi.fn().mockResolvedValue(builtContext()),
        } as ContextPacketBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "announcement-client",
        message: "Draft this week's announcement",
      });
      const granted = turnCreateMock.mock.calls[0]?.[0]?.data
        ?.capabilityNames as string[];
      for (const capability of SOKO_BOT_ANNOUNCEMENT_CAPABILITIES) {
        expect(granted.includes(capability)).toBe(listed);
      }
    },
  );

  it.each([
    { exaKey: "exa-key", offered: true },
    { exaKey: undefined, offered: false },
  ])(
    "offers search_exa to Cuso only with a key: $offered",
    async ({ exaKey, offered }) => {
      getEnvMock.mockReturnValue({
        SOKO_BOT_PROACTIVE_PAUSED: false,
        SOKO_BOT_ANNOUNCEMENT_BOT_IDS: [],
        EXA_API_KEY: exaKey,
      });
      const cuso = adminBot({
        userId: null,
        projectId: "project_1",
        versionId: CMO_SOKO_BOT_VERSION_ID,
        workspace: { organizationId: "org_1" },
      });
      botFindFirstMock.mockResolvedValue(cuso);
      botFindUniqueMock.mockResolvedValue(cuso);
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCreateMock.mockResolvedValue({
        id: "cuso-turn",
        leaseToken: "cuso-lease",
      });
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "cuso-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      await new SokoBotControlPlane(
        runtime,
        {
          build: vi.fn().mockResolvedValue(builtContext()),
        } as ContextPacketBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "cuso-client",
        message: "Research the competition",
      });
      const granted = turnCreateMock.mock.calls[0]?.[0]?.data
        ?.capabilityNames as string[];
      expect(granted.includes("search_exa")).toBe(offered);
      // The rest of Cuso's toolset stays either way.
      expect(granted).toContain("save_brand_brain");
    },
  );

  it.each([
    {
      clientTurnId: "cmo:onboarding:bot_1:1",
      status: "COMPLETED",
      starts: true,
    },
    { clientTurnId: "cmo:onboarding:bot_1:1", status: "FAILED", starts: true },
    {
      clientTurnId: "cmo:onboarding:bot_1:1",
      status: "CANCELLED",
      starts: false,
    },
    // A plan, fix or patch that ends lets the next queued fix start.
    { clientTurnId: "cmo:strategy:bot_1:1", status: "COMPLETED", starts: true },
    {
      clientTurnId: "cmo:strategy:bot_1:fix:1",
      status: "FAILED",
      starts: true,
    },
    {
      clientTurnId: "cmo:strategy:bot_1:1",
      status: "CANCELLED",
      starts: false,
    },
    // A production run moves the month on when it ends.
    {
      clientTurnId: "cmo:production:bot_1:1",
      status: "COMPLETED",
      starts: true,
      parentTurnId: "parent-1",
    },
    {
      clientTurnId: "cmo:production:bot_1:1",
      status: "CANCELLED",
      starts: false,
      parentTurnId: "parent-1",
    },
    { clientTurnId: null, status: "COMPLETED", starts: false },
    // A chat with Cuso held the bot: a fix asked meanwhile may start now.
    {
      clientTurnId: "chat:1",
      status: "COMPLETED",
      starts: true,
      versionId: "cmo-v1",
    },
    {
      clientTurnId: "chat:1",
      status: "COMPLETED",
      starts: false,
      versionId: "cmo-v1",
      parentTurnId: "parent-1",
    },
  ] as const)(
    "starts Cuso's next run when his research or plan turn settles: $clientTurnId $status",
    async ({ clientTurnId, status, starts, ...turn }) => {
      turnFindUniqueMock.mockResolvedValueOnce({
        parentTurnId: null,
        ...turn,
        sokoBotId: BOT_ID,
        clientTurnId,
        requestedByUserId: "user_1",
        startedAt: new Date(),
        costUsdMicros: 0n,
        status: "RUNNING",
        finalAnswer: "Done.",
        capabilityNames: [],
        cancellationRequestedAt: null,
        scheduleRun: null,
      });
      await new SokoBotControlPlane()["settleTurn"]({
        turnId: "turn_1",
        status,
      });
      await vi.waitFor(() =>
        starts
          ? expect(afterCmoTurnMock).toHaveBeenCalledWith({
              sokoBotId: BOT_ID,
              userId: "user_1",
              clientTurnId,
              turnId: "turn_1",
            })
          : expect(afterCmoTurnMock).not.toHaveBeenCalled(),
      );
    },
  );

  it("logs a next run that did not start through Core's logger", async () => {
    const warned = expectCoreLog("warn", "CMO's next run did not start");
    afterCmoTurnMock.mockRejectedValueOnce(new Error("Gateway answered 502"));
    turnFindUniqueMock.mockResolvedValueOnce({
      parentTurnId: null,
      sokoBotId: BOT_ID,
      clientTurnId: "cmo:onboarding:1",
      requestedByUserId: "user_1",
      startedAt: new Date(),
      costUsdMicros: 0n,
      status: "RUNNING",
      finalAnswer: "Done.",
      capabilityNames: [],
      cancellationRequestedAt: null,
      scheduleRun: null,
    });
    await new SokoBotControlPlane()["settleTurn"]({
      turnId: "turn_1",
      status: "COMPLETED",
    });
    await vi.waitFor(() => expect(warned).toHaveLength(1));
    expect(warned[0]?.event).toMatchObject({
      operation: "cmo_next_run",
      failure: { errorName: "Error" },
    });
    // The error's own text never reaches the event.
    expect(JSON.stringify(warned[0]?.event)).not.toContain("Gateway answered");
  });

  it.each([
    { capability: "create_schedule", route: "MANAGE_WORK", guarded: true },
    { capability: "post_chat", route: "DELEGATE_TASK", guarded: true },
    { capability: "update_memory", route: "MANAGE_WORK", guarded: true },
    { capability: "read_memory", route: "MANAGE_WORK", guarded: false },
    // A person's question carries every tool; the route says nothing was asked.
    { capability: "create_task", route: "DIRECT_RESPONSE", guarded: false },
  ])(
    "uses actual granted capability $capability on $route at settlement",
    async ({ capability, route, guarded }) => {
      turnFindUniqueMock.mockResolvedValueOnce({
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        eveSessionId: "session_1",
        startedAt: new Date(),
        costUsdMicros: 0n,
        status: "RUNNING",
        finalAnswer: "Unsupported success claim",
        route,
        capabilityNames: [capability],
        leaseToken: null,
        cancellationRequestedAt: null,
        scheduleRun: null,
      });
      await new SokoBotControlPlane()["settleTurn"]({
        turnId: "turn_1",
        status: "COMPLETED",
      });
      expect(buildActionResponse).toHaveBeenCalledWith(
        expect.objectContaining({ network: "mainnet" }),
        expect.anything(),
        "turn_1",
        "Unsupported success claim",
        guarded,
        undefined,
      );
    },
  );

  it("logs a failure in the settled turn's outbox as its own event while the request is still open", async () => {
    const errors = expectCoreLog(
      "error",
      "Could not delete old published Calendar invalidations",
    );
    let outbox: Promise<void> | undefined;
    // A TASK_EVENT effect reaches the Calendar invalidation prune, which
    // logs on the live request event unless the work is marked background.
    vi.mocked(deliverSokoBotTurnOutbox).mockImplementationOnce(() => {
      outbox = (async () =>
        recordCoreError(
          { operation: "calendar_invalidation_prune" },
          {
            message: "Could not delete old published Calendar invalidations",
            why: "The database delete failed",
            cause: new Error("db down"),
          },
        ))();
      return outbox;
    });
    turnFindUniqueMock.mockResolvedValueOnce({
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      eveSessionId: "session_1",
      startedAt: new Date(),
      costUsdMicros: 0n,
      status: "RUNNING",
      finalAnswer: "Done.",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      leaseToken: null,
      cancellationRequestedAt: null,
      scheduleRun: null,
    });

    await inRequest(async () => {
      await new SokoBotControlPlane()["settleTurn"]({
        turnId: "turn_1",
        status: "COMPLETED",
      });
      await vi.waitFor(() => expect(outbox).toBeDefined());
      await outbox;
    });

    expect(errors[0]?.event).toMatchObject({
      operation: "calendar_invalidation_prune",
    });
    expect(errors[0]?.event.method).toBeUndefined();
  });

  it.each([
    {
      finalAnswer: "Which task or item do you mean?",
      blockerKind: "UNVERIFIED_OUTCOME",
      state: "BLOCKED" as const,
    },
    {
      finalAnswer: "Created social post.",
      blockerKind: "RESULT_EVIDENCE_UNAVAILABLE",
      state: "BLOCKED" as const,
    },
    {
      finalAnswer: "Created social post.",
      blockerKind: "ARTIFACT_READABILITY_UNVERIFIED",
      state: "BLOCKED" as const,
    },
    {
      finalAnswer: "Nothing to add.",
      blockerKind: "UNCERTAIN_ACTION",
      state: "BLOCKED" as const,
    },
    { finalAnswer: "Hello.", blockerKind: null, state: "UNKNOWN" as const },
  ])(
    "does not prepend default outcomes or disturb silence: $finalAnswer",
    async ({ finalAnswer, blockerKind, state }) => {
      const narrative = {
        kind: "CLARIFY",
        question: "TARGET",
        observationToolCallIds: [],
      };
      turnFindUniqueMock.mockResolvedValueOnce({
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        startedAt: new Date(),
        costUsdMicros: 0n,
        status: "RUNNING",
        finalAnswer,
        responseContract: { narrative },
        capabilityNames: ["create_task"],
        cancellationRequestedAt: null,
        scheduleRun: null,
      });
      vi.mocked(assessSokoBotIntentOutcome).mockResolvedValueOnce({
        id: "outcome",
        intentId: "intent",
        intentRevision: 1,
        evidenceRevision: "evidence",
        state,
        blockerKind,
        remainingSteps: [],
        criteriaResults: [],
        evidenceIds: [],
        verifierVersion: "test",
        assessedAt: new Date(),
      });
      await new SokoBotControlPlane()["settleTurn"]({
        turnId: "turn_1",
        status: "COMPLETED",
      });
      for (const [call] of turnUpdateMock.mock.calls)
        expect(call.data).not.toHaveProperty("finalAnswer");
      expect(buildActionResponse).toHaveBeenCalledWith(
        expect.objectContaining({ network: "mainnet" }),
        expect.anything(),
        "turn_1",
        finalAnswer,
        true,
        narrative,
      );
      expect(turnUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ finalAnswer }),
        }),
      );
    },
  );

  it.each([
    ["UNVERIFIED_OUTCOME", "The result still needs verification."],
    [
      "OUTCOME_SCOPE_REQUIRES_REVIEW",
      "The result still needs a review against the requested scope.",
    ],
    [
      "ARTIFACT_READABILITY_UNVERIFIED",
      "The attached result still needs an authorized readability check.",
    ],
    ["RESULT_EVIDENCE_UNAVAILABLE", "Result evidence is not yet available."],
  ] as const)(
    "keeps the verifier's summary off the answer: %s",
    async (blockerKind, detail) => {
      turnFindUniqueMock.mockResolvedValueOnce({
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        startedAt: new Date(),
        costUsdMicros: 0n,
        status: "RUNNING",
        finalAnswer: "Sorry, the post was not created.",
        responseContract: {
          narrative: {
            kind: "REPORT",
            question: null,
            observationToolCallIds: [],
          },
        },
        capabilityNames: ["create_social_post"],
        route: "MANAGE_WORK",
        cancellationRequestedAt: null,
        scheduleRun: null,
      });
      vi.mocked(assessSokoBotIntentOutcome).mockResolvedValueOnce({
        id: "outcome",
        intentId: "intent",
        intentRevision: 1,
        evidenceRevision: "evidence",
        state: "BLOCKED",
        blockerKind,
        remainingSteps: ["requested-outcome"],
        criteriaResults: [],
        evidenceIds: [],
        verifierVersion: "test",
        assessedAt: new Date(),
      });
      await new SokoBotControlPlane()["settleTurn"]({
        turnId: "turn_1",
        status: "COMPLETED",
      });
      // The owner reads the model's own words; the verifier's wording stays
      // on the contract for the admin view.
      expect(turnUpdateMock).toHaveBeenCalledWith({
        where: { id: "turn_1" },
        data: {
          responseContract: expect.objectContaining({
            outcomeSummary: `The requested outcome is blocked. ${detail} 1 acceptance criterion remains unverified.`,
          }),
        },
      });
    },
  );

  it.each(["FAILED", "CANCELLED"] as const)(
    "does not prepare automatic cards for a %s turn",
    async (status) => {
      turnFindUniqueMock.mockResolvedValueOnce({
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        eveSessionId: "session_1",
        startedAt: new Date(),
        costUsdMicros: 0n,
        status: "RUNNING",
        finalAnswer: null,
        capabilityNames: [],
        leaseToken: null,
        cancellationRequestedAt: null,
        scheduleRun: null,
      });
      await new SokoBotControlPlane()["settleTurn"]({
        turnId: "turn_1",
        status,
      });
      expect(prepareTurnActionResultPreviews).not.toHaveBeenCalled();
    },
  );

  it("persists the assessed outcome before receipt lines and before delivery is enqueued", async () => {
    getEnvMock.mockReturnValue({
      ...getEnvMock(),
      NETWORK_PREPROD_ENABLED: true,
    });
    turnFindUniqueMock.mockResolvedValueOnce({
      network: "preprod",
      preprodGeneration: 7,
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      eveSessionId: "session_1",
      startedAt: new Date(),
      costUsdMicros: 0n,
      status: "RUNNING",
      finalAnswer: "Created task.",
      capabilityNames: ["create_task"],
      leaseToken: null,
      cancellationRequestedAt: null,
      scheduleRun: null,
    });
    vi.mocked(assessSokoBotIntentOutcome).mockResolvedValueOnce({
      id: "outcome-one",
      intentId: "intent-one",
      intentRevision: 1,
      evidenceRevision: "evidence-one",
      state: "BLOCKED",
      blockerKind: "UNCERTAIN_ACTION",
      remainingSteps: ["research-scope"],
      criteriaResults: [],
      evidenceIds: ["receipt-one"],
      verifierVersion: "test-verifier",
      assessedAt: new Date(),
    });
    // The settlement's one read of the admitted Preprod turn's control: its
    // generation current (a pause would pass).
    transactionQueryRawMock.mockResolvedValueOnce([
      { key: "network-pause:preprod", cursorId: "open", admitted: true },
      { key: "network-generation:preprod", cursorId: "7", admitted: true },
    ]);
    await new SokoBotControlPlane()["settleTurn"]({
      turnId: "turn_1",
      status: "COMPLETED",
    });
    expect(turnUpdateMock).toHaveBeenCalledWith({
      where: { id: "turn_1" },
      data: {
        responseContract: expect.objectContaining({
          outcomeSummary: expect.any(String),
        }),
      },
    });
    expect(turnUpdateMock.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prepareTurnActionResultPreviews).mock.invocationCallOrder[0],
    );
    expect(prepareTurnActionResultPreviews).toHaveBeenCalledWith(
      "turn_1",
      expect.objectContaining({ requestedByUserId: "user_1" }),
      expect.objectContaining({ network: "preprod" }),
      expect.anything(),
    );
    expect(vi.mocked(buildActionResponse).mock.lastCall?.[0]).toBe(
      vi.mocked(prepareTurnActionResultPreviews).mock.lastCall?.[2],
    );
    expect(
      vi.mocked(prepareTurnActionResultPreviews).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(enqueueSokoBotDelivery).mock.invocationCallOrder[0],
    );
  });

  it("forwards NO_NEW_INFO suppressReason to enqueueSokoBotDelivery while preserving finalAnswer on the turn", async () => {
    const draft = "Keine neuen Marketingänderungen seit dem letzten Check.";
    turnFindUniqueMock.mockResolvedValueOnce({
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      eveSessionId: "session_1",
      startedAt: new Date(),
      costUsdMicros: 0n,
      status: "RUNNING",
      finalAnswer: draft,
      capabilityNames: ["list_tasks"],
      leaseToken: "lease_1",
      cancellationRequestedAt: null,
      scheduleRun: null,
    });

    await new SokoBotControlPlane()["settleTurn"]({
      turnId: "turn_1",
      status: "COMPLETED",
      leaseToken: "lease_1",
      suppressReason: "NO_NEW_INFO",
    });

    expect(turnUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "COMPLETED",
          finalAnswer: draft,
        }),
      }),
    );
    expect(enqueueSokoBotDelivery).toHaveBeenCalledWith(
      expect.anything(),
      "turn_1",
      { suppressReason: "NO_NEW_INFO" },
    );
  });

  it("evaluates custom schedule novelty outside the settlement transaction during reconcileTurn and suppresses NO_NEW_INFO", async () => {
    const draft =
      "Keine neuen Marketingänderungen. Offene Frage: Budget erhöhen?";
    const callOrder: string[] = [];
    let activeTransactions = 0;
    let insideTxDuringNovelty: boolean | null = null;
    evaluateCustomScheduleTurnNoveltyMock.mockImplementationOnce(async () => {
      callOrder.push("novelty");
      insideTxDuringNovelty = activeTransactions > 0;
      return { shouldPost: false, reason: "repeats prior update" };
    });
    const baseTx = transactionMock.getMockImplementation();
    transactionMock.mockImplementation(async (fn) => {
      activeTransactions += 1;
      callOrder.push("tx");
      try {
        return baseTx ? await baseTx(fn) : undefined;
      } finally {
        activeTransactions -= 1;
      }
    });
    eventFindManyMock.mockResolvedValueOnce([
      {
        type: "turn.completed",
        providerAt: new Date("2026-12-02T10:00:05.000Z"),
        payload: null,
      },
      {
        type: "session.waiting",
        providerAt: new Date("2026-12-02T10:00:06.000Z"),
        payload: null,
      },
    ]);

    const plane = new SokoBotControlPlane(runtimeWithReset(vi.fn()));
    turnFindUniqueMock
      // 1. drainTurn initial load
      .mockResolvedValueOnce({
        id: "turn_sched_1",
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        workspaceId: "ws_1",
        source: "SCHEDULE",
        parentTurnId: null,
        clientTurnId: "schedule:sch_1:2026-12-02T10:00:00.000Z",
        versionId: "v36",
        eveSessionId: "session_1",
        eveTurnId: "eve_1",
        eveStreamIndex: 2,
        status: "RUNNING",
        finalAnswer: draft,
        responseContract: null,
        leaseToken: "lease_1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
        reconcilerHeartbeatAt: new Date(),
        createdAt: new Date(),
        errorKind: null,
        errorDetail: null,
      })
      // 2. persistedSettlement tx read
      .mockResolvedValueOnce({
        leaseToken: "lease_1",
        errorKind: null,
        errorDetail: null,
      })
      // 3. settleTurn tx read
      .mockResolvedValueOnce({
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        eveSessionId: "session_1",
        startedAt: new Date(),
        costUsdMicros: 0n,
        status: "RUNNING",
        finalAnswer: draft,
        capabilityNames: ["list_tasks"],
        leaseToken: "lease_1",
        cancellationRequestedAt: null,
        scheduleRun: null,
      });

    await plane.reconcileTurn("turn_sched_1", undefined, "lease_1");

    expect(insideTxDuringNovelty).toBe(false);
    expect(callOrder).toEqual(["tx", "novelty", "tx"]);
    expect(evaluateCustomScheduleTurnNoveltyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        turnId: "turn_sched_1",
        source: "SCHEDULE",
        parentTurnId: null,
        finalAnswer: draft,
      }),
    );
    expect(enqueueSokoBotDelivery).toHaveBeenCalledWith(
      expect.anything(),
      "turn_sched_1",
      { suppressReason: "NO_NEW_INFO" },
    );
  });

  it.each([
    ["BLOCKED", "RESULT_EVIDENCE_UNAVAILABLE"],
    ["PARTIAL", "OUTCOME_SCOPE_REQUIRES_REVIEW"],
  ] as const)(
    "does not prefix delegated work still reporting back (%s %s)",
    async (state, blockerKind) => {
      turnFindUniqueMock.mockResolvedValueOnce({
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        eveSessionId: "session_1",
        startedAt: new Date(),
        costUsdMicros: 0n,
        status: "RUNNING",
        finalAnswer: "Created task.",
        capabilityNames: ["create_task"],
        leaseToken: null,
        cancellationRequestedAt: null,
        scheduleRun: null,
      });
      vi.mocked(assessSokoBotIntentOutcome).mockResolvedValueOnce({
        id: "outcome-one",
        intentId: "intent-one",
        intentRevision: 1,
        evidenceRevision: "evidence-one",
        state,
        blockerKind,
        remainingSteps: ["requested-outcome"],
        criteriaResults: [],
        evidenceIds: [],
        verifierVersion: "test-verifier",
        assessedAt: new Date(),
      });
      await new SokoBotControlPlane()["settleTurn"]({
        turnId: "turn_1",
        status: "COMPLETED",
      });
      expect(turnUpdateMock).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ finalAnswer: expect.anything() }),
        }),
      );
    },
  );

  it.each([
    ["Remember my preference for short replies", "MEMORY"],
    ["Remind me tomorrow", "SCHEDULE"],
    ["yes", "INTEGRATION"],
    ["Send an email to Nina", "INTEGRATION"],
  ] as const)(
    "grants a person's chat turn every tool whatever Jev reads: %s",
    async (message, writeScope) => {
      jevEvaluate.mockResolvedValue(jevRoute("MANAGE_WORK", { writeScope }));
      botFindFirstMock.mockResolvedValue(adminBot());
      botFindUniqueMock.mockResolvedValue(adminBot());
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCreateMock.mockResolvedValue({
        id: "scope-turn",
        leaseToken: "scope-lease",
      });
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "scope-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      const builder = {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder;
      const result = await new SokoBotControlPlane(
        runtime,
        builder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "scope-client",
        message,
      });
      const capabilities =
        turnCreateMock.mock.calls[0]?.[0]?.data?.capabilityNames;
      expect(capabilities).toEqual(
        expect.arrayContaining([
          "create_table",
          "write_table_rows",
          "search_inbox",
          "create_task",
          "bash",
        ]),
      );
      expect(result.capabilities).toEqual(capabilities);
      const deadlineAt = turnCreateMock.mock.calls[0]?.[0]?.data?.deadlineAt;
      expect(deadlineAt.getTime() - Date.now()).toBeGreaterThan(
        55 * 60 * 1_000,
      );
    },
  );

  it("runs a named bot, and otherwise the owner's personal assistant only", async () => {
    jevEvaluate.mockResolvedValue(jevRoute("CLARIFY"));
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({ id: "t", leaseToken: "l" });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "s",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const plane = new SokoBotControlPlane(
      runtime,
      {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder,
      new JevTurnClassifier(),
    );
    await plane.startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "personal",
      message: "Hi",
    });
    expect(botFindFirstMock.mock.calls[0]?.[0]?.where).toMatchObject({
      userId: "user_1",
      workspaceId: "workspace_1",
    });
    botFindFirstMock.mockClear();
    await plane.startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      sokoBotId: BOT_ID,
      clientTurnId: "named",
      message: "Hi",
    });
    expect(botFindFirstMock.mock.calls[0]?.[0]?.where).toMatchObject({
      id: BOT_ID,
    });
  });

  it("gives Cuso his marketing tools for an owner's request the classifier read narrowly", async () => {
    // Jev saw no write scope in "announce our product next Tuesday".
    jevEvaluate.mockResolvedValue(jevRoute("MANAGE_WORK"));
    botFindFirstMock.mockResolvedValue(adminBot({ versionId: "cmo-v1" }));
    botFindUniqueMock.mockResolvedValue(adminBot({ versionId: "cmo-v1" }));
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "cmo-turn",
      leaseToken: "cmo-lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "cmo-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "cmo-client",
      message: "Announce our new product next Tuesday",
    });
    const capabilities =
      turnCreateMock.mock.calls[0]?.[0]?.data?.capabilityNames;
    expect(capabilities).toContain("create_social_post");
    expect(capabilities).toContain("schedule_social_post");
    expect(capabilities).toContain("save_strategy");
    // He reads measurement sources connected to his own bot, never the owner's mail.
    expect(capabilities).toContain("run_integration_tool");
    expect(capabilities).not.toContain("search_inbox");
    expect(capabilities).not.toContain("send_email_draft");
  });

  it("enables CMO-aware Jev routing only when version.cmoRouting is true and preserves CLARIFY telemetry on SokoBotTurn", async () => {
    jevEvaluate.mockClear();
    jevEvaluate.mockResolvedValue(jevRoute("CLARIFY"));
    const cmoRoutingVersion = {
      ...getSokoBotVersion("cmo-v25"),
      id: "cmo-v25-r11a-test",
      cmoRouting: true as const,
    };
    const spy = vi
      .spyOn(versionService, "resolveRunnableSokoBotVersion")
      .mockResolvedValue(cmoRoutingVersion);
    onTestFinished(() => spy.mockRestore());

    botFindFirstMock.mockResolvedValue(
      adminBot({ versionId: cmoRoutingVersion.id }),
    );
    botFindUniqueMock.mockResolvedValue(
      adminBot({ versionId: cmoRoutingVersion.id }),
    );
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "cmo-r11a-turn",
      leaseToken: "cmo-r11a-lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "cmo-r11a-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "cmo-r11a-client",
      message: "What if we tried short videos next month?",
    });

    const jevCall = jevEvaluate.mock.calls.at(-1)?.[0] as {
      questions?: { route?: { instructions?: string } };
    };
    expect(jevCall?.questions?.route?.instructions).toContain(
      "Chief Marketing Officer",
    );
    const createdData = turnCreateMock.mock.calls.at(-1)?.[0]?.data;
    expect(createdData?.route).toBe("CLARIFY");
    expect(createdData?.classifierVersion).toBe(CMO_CLASSIFIER_VERSION);
    expect(createdData?.classification).toMatchObject({ route: "CLARIFY" });
  });

  it("runs direct Cuso owner chat turns on strongModel only when strongOwnerChat is enabled", async () => {
    const baseCmo = getSokoBotVersion("cmo-v25");
    const flaggedCmo = { ...baseCmo, strongOwnerChat: true as const };
    const startWith = async (
      version: typeof baseCmo,
      overrides: Partial<Parameters<SokoBotControlPlane["startTurn"]>[0]> = {},
      botOverrides: Record<string, unknown> = {},
    ) => {
      turnCreateMock.mockClear();
      jevEvaluate.mockResolvedValue(jevRoute("CLARIFY"));
      const bot = adminBot({ versionId: version.id, ...botOverrides });
      botFindFirstMock.mockResolvedValue(bot);
      botFindUniqueMock.mockResolvedValue(bot);
      botFindUniqueOrThrowMock.mockResolvedValue(bot);
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCreateMock.mockResolvedValue({
        id: "cmo-strong-turn",
        leaseToken: "cmo-strong-lease",
      });
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "cmo-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      const builder = {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder;
      const versionSpy = vi
        .spyOn(versionService, "resolveRunnableSokoBotVersion")
        .mockResolvedValue(version);
      const proactiveSpy = vi
        .spyOn(proactive, "proactiveGate")
        .mockResolvedValue({ ok: true, usedToday: 0, limit: 10 });
      try {
        await new SokoBotControlPlane(
          runtime,
          builder,
          new JevTurnClassifier(),
        ).startTurn({
          network: "mainnet",
          userId: "user_1",
          workspaceId: "workspace_1",
          clientTurnId: "cmo-strong-client",
          message: "Use this link in our upcoming posts",
          ...overrides,
        });
      } finally {
        proactiveSpy.mockRestore();
        versionSpy.mockRestore();
      }
      return turnCreateMock.mock.calls[0]?.[0]?.data;
    };

    // Flagged CMO direct owner CHAT -> promoted to strongModel with owner_chat reason.
    expect(await startWith(flaggedCmo)).toMatchObject({
      modelId: flaggedCmo.strongModel,
      modelReason: "owner_chat",
    });

    // Shared Cuso direct member CHAT (userId === askedByUserId) -> promoted too.
    expect(
      await startWith(
        flaggedCmo,
        { sokoBotId: BOT_ID, chat: { askedByUserId: "user_1" } },
        {
          userId: null,
          projectId: "project_1",
          workspace: { organizationId: "org_1" },
        },
      ),
    ).toMatchObject({
      modelId: flaggedCmo.strongModel,
      modelReason: "owner_chat",
    });

    // Unflagged live CMO version stays untouched on its default model.
    expect(await startWith(baseCmo)).toMatchObject({
      modelId: baseCmo.model,
      modelReason: "default",
    });

    // Assistant hops, teammate asks on a personal bot, and non-CHAT turns stay default.
    expect(
      await startWith(flaggedCmo, {
        chat: { askedByBot: true, chainDepth: 1 },
      }),
    ).toMatchObject({
      modelId: flaggedCmo.model,
      modelReason: "default",
    });
    expect(
      await startWith(flaggedCmo, {
        chat: { askedByUserId: "teammate_2" },
      }),
    ).toMatchObject({
      modelId: flaggedCmo.model,
      modelReason: "default",
    });
    expect(
      await startWith(flaggedCmo, {
        source: "SCHEDULE",
      }),
    ).toMatchObject({
      modelId: flaggedCmo.model,
      modelReason: "default",
    });

    // Flagged Soko Bot direct owner CHAT -> promoted to strongModel too, while
    // unflagged v37, teammate asks on a personal bot, assistant hops, and schedules stay default.
    const baseSoko = getSokoBotVersion("v37");
    const flaggedSoko = {
      ...baseSoko,
      strongModel: "openai/gpt-6.2-sol",
      strongOwnerChat: true as const,
    };
    expect(await startWith(flaggedSoko)).toMatchObject({
      modelId: "openai/gpt-6.2-sol",
      modelReason: "owner_chat",
    });
    expect(await startWith(baseSoko)).toMatchObject({
      modelId: baseSoko.model,
      modelReason: "default",
    });
    expect(
      await startWith(flaggedSoko, {
        chat: { askedByUserId: "teammate_2" },
      }),
    ).toMatchObject({
      modelId: flaggedSoko.model,
      modelReason: "default",
    });
    expect(
      await startWith(flaggedSoko, {
        chat: { askedByBot: true, chainDepth: 1 },
      }),
    ).toMatchObject({
      modelId: flaggedSoko.model,
      modelReason: "default",
    });
    expect(
      await startWith(flaggedSoko, {
        source: "SCHEDULE",
      }),
    ).toMatchObject({
      modelId: flaggedSoko.model,
      modelReason: "default",
    });
  });

  it("routes owner EVENT/watch follow-ups and owner schedules to strongModel only when strongOwnerFollowUps is enabled", async () => {
    const baseSoko = getSokoBotVersion("v40");
    const flaggedSoko = {
      ...baseSoko,
      strongOwnerFollowUps: true as const,
    };
    const flaggedCmo = {
      ...getSokoBotVersion("cmo-v29"),
      strongOwnerFollowUps: true as const,
    };

    const startWith = async (
      version: typeof baseSoko,
      overrides: Partial<Parameters<SokoBotControlPlane["startTurn"]>[0]>,
      botOverrides: Record<string, unknown> = {},
    ) => {
      turnCreateMock.mockClear();
      scheduleRunUpdateManyMock.mockResolvedValue({ count: 1 });
      const bot = adminBot({ versionId: version.id, ...botOverrides });
      botFindFirstMock.mockResolvedValue(bot);
      botFindUniqueMock.mockResolvedValue(bot);
      botFindUniqueOrThrowMock.mockResolvedValue(bot);
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCountMock.mockResolvedValue(0);
      turnCreateMock.mockResolvedValue({
        id: "followup-turn",
        leaseToken: "followup-lease",
      });
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "followup-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      const builder = {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder;
      const versionSpy = vi
        .spyOn(versionService, "resolveRunnableSokoBotVersion")
        .mockResolvedValue(version);
      const proactiveSpy = vi
        .spyOn(proactive, "proactiveGate")
        .mockResolvedValue({ ok: true, usedToday: 0, limit: 10 });
      try {
        await new SokoBotControlPlane(
          runtime,
          builder,
          new JevTurnClassifier(),
        ).startTurn({
          network: "mainnet",
          userId: "user_1",
          workspaceId: "workspace_1",
          clientTurnId: "event:coworker-wake-1",
          message: "Delegated work changed status",
          ...overrides,
        });
      } finally {
        proactiveSpy.mockRestore();
        versionSpy.mockRestore();
      }
      return turnCreateMock.mock.calls[0]?.[0]?.data;
    };

    const scheduleId = "01960001-0001-7001-8001-000000000042";
    const ownerScheduleOverrides: Partial<
      Parameters<SokoBotControlPlane["startTurn"]>[0]
    > = {
      source: "SCHEDULE",
      clientTurnId: `schedule:${scheduleId}:2026-11-30T10:00:00.000Z`,
      message: "Run owner weekly status summary",
      ownScheduleId: scheduleId,
      ownerSchedule: { scheduleId, allowedRoomIds: [] },
      presetRoute: {
        route: "MANAGE_WORK",
        reason: "Owner custom schedule",
        capabilities: ["list_tasks", "send_message"],
      },
      scheduleReservation: {
        runId: "run_owner_1",
        attempt: 1,
        leaseToken: "lease_owner_1",
      },
    };

    // Flag ON: owner-originated EVENT wake -> strongModel (owner_followup).
    expect(
      await startWith(flaggedSoko, {
        source: "EVENT",
        clientTurnId: "event:coworker-wake-1",
        presetRoute: SYSTEM_TURN_ROUTES.events,
        ownerOriginatedFollowUp: true,
      }),
    ).toMatchObject({
      modelId: "openai/gpt-6.2-sol",
      modelReason: "owner_followup",
    });

    // Flag OFF: owner-originated EVENT wake stays on default model.
    expect(
      await startWith(baseSoko, {
        source: "EVENT",
        clientTurnId: "event:coworker-wake-1",
        presetRoute: SYSTEM_TURN_ROUTES.events,
        ownerOriginatedFollowUp: true,
      }),
    ).toMatchObject({
      modelId: baseSoko.model,
      modelReason: "default",
    });

    // Flag ON: owner CHAT watch wake -> strongModel (owner_followup).
    expect(
      await startWith(flaggedSoko, {
        source: "CHAT",
        clientTurnId: "watch:watch-1",
        presetRoute: {
          route: "DELEGATE_TASK",
          reason: "Follow-up: deliver draft once Coworker finishes",
          capabilities: ["get_task_status", "send_message"],
        },
        background: {
          parentTurnId: "turn_owner_chat",
          title: "Follow-up",
          destinationRoomId: "room-owner",
        },
      }),
    ).toMatchObject({
      modelId: "openai/gpt-6.2-sol",
      modelReason: "owner_followup",
    });

    // Flag ON: owner-authored non-system SCHEDULE -> strongModel (owner_schedule).
    expect(await startWith(flaggedSoko, ownerScheduleOverrides)).toMatchObject({
      modelId: "openai/gpt-6.2-sol",
      modelReason: "owner_schedule",
    });

    // Flag OFF: owner-authored non-system SCHEDULE stays on default model.
    expect(await startWith(baseSoko, ownerScheduleOverrides)).toMatchObject({
      modelId: baseSoko.model,
      modelReason: "default",
    });

    // Flag ON: built-in system schedules (dreaming, stand-up, briefing, meeting-prep),
    // mail syncs, taskboard polls, CMO production runs, non-CHAT/teammate/assistant
    // watches, non-owner/unowned event wakes, and revoked/shared schedules STAY default.
    const defaultCases: Array<
      [
        string,
        typeof baseSoko,
        Partial<Parameters<SokoBotControlPlane["startTurn"]>[0]>,
        Record<string, unknown>?,
      ]
    > = [
      [
        "dreaming system schedule",
        flaggedSoko,
        {
          source: "SCHEDULE",
          clientTurnId: "schedule:dreaming:2026-11-30",
          presetRoute: SYSTEM_TURN_ROUTES.dreaming,
        },
      ],
      [
        "stand-up system schedule",
        flaggedSoko,
        {
          source: "SCHEDULE",
          clientTurnId: "schedule:standup:2026-11-30",
          presetRoute: SYSTEM_TURN_ROUTES.standup,
        },
      ],
      [
        "morning briefing system schedule",
        flaggedSoko,
        {
          source: "SCHEDULE",
          clientTurnId: "schedule:briefing:2026-11-30",
          presetRoute: SYSTEM_TURN_ROUTES["ingest:briefing"],
        },
      ],
      [
        "mail sync ingest",
        flaggedSoko,
        {
          source: "INGEST",
          clientTurnId: "ingest:delta:bot:2026-11-30T10",
          presetRoute: SYSTEM_TURN_ROUTES["ingest:delta"],
        },
      ],
      [
        "taskboard background poll",
        flaggedSoko,
        {
          source: "EVENT",
          clientTurnId: "taskboard:abc123",
          presetRoute: SYSTEM_TURN_ROUTES.taskboard,
        },
      ],
      [
        "CMO daily system schedule",
        flaggedCmo,
        {
          source: "SCHEDULE",
          clientTurnId: "schedule:cmo-daily:2026-11-30",
          presetRoute: SYSTEM_TURN_ROUTES["cmo-daily-run"],
        },
      ],
      [
        "CMO production run",
        flaggedCmo,
        {
          source: "EVENT",
          clientTurnId: `${CMO_PRODUCTION_TURN_PREFIX}${BOT_ID}:1700000000:1:0`,
          presetRoute: {
            route: "MANAGE_WORK",
            reason: "CMO month production",
          },
          background: {
            parentTurnId: "turn_strategy",
            title: "Make month",
            destinationRoomId: "room-owner",
          },
        },
      ],
      [
        "CMO production watch wake (source: SCHEDULE)",
        flaggedCmo,
        {
          source: "SCHEDULE" as const,
          clientTurnId: "watch:cmo-prod-watch",
          presetRoute: {
            route: "DELEGATE_TASK" as const,
            reason: "Follow-up: check media job",
          },
          background: {
            parentTurnId: "turn_prod",
            title: "Follow-up",
            destinationRoomId: "room-owner",
          },
        },
        {},
      ],
      [
        "non-CHAT watch wake (source: EVENT)",
        flaggedSoko,
        {
          source: "EVENT" as const,
          clientTurnId: "watch:event-watch-1",
          presetRoute: {
            route: "DELEGATE_TASK" as const,
            reason: "Follow-up: event watch",
          },
          background: {
            parentTurnId: "turn_event",
            title: "Follow-up",
            destinationRoomId: "room-owner",
          },
        },
        {},
      ],
      [
        "teammate CHAT watch wake (askedByUserId !== userId)",
        flaggedSoko,
        {
          source: "CHAT" as const,
          clientTurnId: "watch:teammate-watch-1",
          chat: { askedByUserId: "teammate_2" },
          presetRoute: {
            route: "DELEGATE_TASK" as const,
            reason: "Follow-up: teammate request",
          },
          background: {
            parentTurnId: "turn_teammate_chat",
            title: "Follow-up",
            destinationRoomId: "room-shared",
          },
        },
        {},
      ],
      [
        "assistant-hop CHAT watch wake (askedByBot: true, chainDepth: 1)",
        flaggedSoko,
        {
          source: "CHAT" as const,
          clientTurnId: "watch:bot-watch-1",
          chat: { askedByBot: true, chainDepth: 1 },
          presetRoute: {
            route: "DELEGATE_TASK" as const,
            reason: "Follow-up: assistant hop",
          },
          background: {
            parentTurnId: "turn_bot_chat",
            title: "Follow-up",
            destinationRoomId: "room-shared",
          },
        },
        {},
      ],
      [
        "non-owner-originated event wake (ownerOriginatedFollowUp: false)",
        flaggedSoko,
        {
          source: "EVENT" as const,
          clientTurnId: "event:standup-delegation-1",
          presetRoute: SYSTEM_TURN_ROUTES.events,
          ownerOriginatedFollowUp: false,
        },
        {},
      ],
      [
        "event wake without provenance flag",
        flaggedSoko,
        {
          source: "EVENT" as const,
          clientTurnId: "event:untagged-wake-1",
          presetRoute: SYSTEM_TURN_ROUTES.events,
        },
        {},
      ],
      [
        "unowned shared-bot event wake (userId: null)",
        flaggedSoko,
        {
          userId: null,
          sokoBotId: BOT_ID,
          source: "EVENT" as const,
          clientTurnId: "event:shared-unprompted-1",
          presetRoute: SYSTEM_TURN_ROUTES.events,
          ownerOriginatedFollowUp: true,
        },
        {
          userId: null,
          sharedRoomId: "room-shared",
          projectId: "project_1",
          workspace: { organizationId: "org_1" },
        },
      ],
      [
        "unowned shared-bot custom schedule (userId: null, ownScheduleId set)",
        flaggedSoko,
        {
          userId: null,
          sokoBotId: BOT_ID,
          source: "SCHEDULE" as const,
          clientTurnId: `schedule:${scheduleId}:2026-11-30T11:00:00.000Z`,
          ownScheduleId: scheduleId,
          presetRoute: {
            route: "MANAGE_WORK" as const,
            reason: "Shared custom schedule",
            capabilities: ["list_tasks"],
          },
          scheduleReservation: {
            runId: "run_shared_1",
            attempt: 1,
            leaseToken: "lease_shared_1",
          },
        },
        {
          userId: null,
          sharedRoomId: "room-shared",
          projectId: "project_1",
          workspace: { organizationId: "org_1" },
        },
      ],
      [
        "revoked/unverified personal custom schedule (ownScheduleId without ownerSchedule)",
        flaggedSoko,
        {
          source: "SCHEDULE" as const,
          clientTurnId: `schedule:${scheduleId}:2026-11-30T12:00:00.000Z`,
          ownScheduleId: scheduleId,
          presetRoute: {
            route: "DELEGATE_TASK" as const,
            reason:
              "Schedule run restricted by persisted owner authority (revoked).",
            capabilities: ["list_tasks"],
          },
          scheduleReservation: {
            runId: "run_revoked_1",
            attempt: 1,
            leaseToken: "lease_revoked_1",
          },
        },
        {},
      ],
      [
        "system preset route defense-in-depth even if ownerSchedule were passed",
        flaggedSoko,
        {
          ...ownerScheduleOverrides,
          clientTurnId: "schedule:dreaming-guarded:2026-11-30",
          presetRoute: { ...SYSTEM_TURN_ROUTES.dreaming },
        },
        {},
      ],
    ];
    for (const [label, version, overrides, botOverrides] of defaultCases) {
      expect(
        await startWith(version, overrides, botOverrides),
        label,
      ).toMatchObject({
        modelId: version.model,
        modelReason: "default",
      });
    }
  });

  it("applies selectiveOwnerWakes and wakeModel only to completed owner event follow-ups and Jev-COMPLEX owner schedules", async () => {
    const baseSoko = getSokoBotVersion("v40");
    const selectiveSoko = {
      ...baseSoko,
      wakeModel: "openai/gpt-6.1-terra",
      strongOwnerFollowUps: true as const,
      selectiveOwnerWakes: true as const,
    };
    const legacyFollowUpsSoko = {
      ...baseSoko,
      strongOwnerFollowUps: true as const,
    };
    const scheduleId = "01960001-0001-7001-8001-000000000099";
    const ownerScheduleOverrides: Partial<
      Parameters<SokoBotControlPlane["startTurn"]>[0]
    > = {
      source: "SCHEDULE",
      clientTurnId: `schedule:${scheduleId}:2026-12-01T09:00:00.000Z`,
      message: "Run owner scheduled workflow",
      ownScheduleId: scheduleId,
      ownerSchedule: { scheduleId, allowedRoomIds: [] },
      presetRoute: {
        route: "DELEGATE_TASK",
        reason: "Owner custom schedule",
        capabilities: ["list_tasks", "create_task", "send_message"],
      },
      scheduleReservation: {
        runId: "run_selective_1",
        attempt: 1,
        leaseToken: "lease_selective_1",
      },
    };

    const startWithClassifier = async (
      version: typeof baseSoko,
      overrides: Partial<Parameters<SokoBotControlPlane["startTurn"]>[0]>,
      classifyResult: {
        creativeOrMultiStepProbability?: number;
        complexity?: {
          label: "SIMPLE" | "NORMAL" | "COMPLEX";
          probabilities: Partial<
            Record<"SIMPLE" | "NORMAL" | "COMPLEX", number>
          >;
        };
        failed?: boolean;
      } = {},
      botOverrides: Record<string, unknown> = {},
    ) => {
      turnCreateMock.mockClear();
      scheduleRunUpdateManyMock.mockResolvedValue({ count: 1 });
      const bot = adminBot({ versionId: version.id, ...botOverrides });
      botFindFirstMock.mockResolvedValue(bot);
      botFindUniqueMock.mockResolvedValue(bot);
      botFindUniqueOrThrowMock.mockResolvedValue(bot);
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCountMock.mockResolvedValue(0);
      turnCreateMock.mockImplementation(async ({ data }) => ({
        ...data,
        id: "selective-turn",
        leaseToken: "selective-lease",
      }));
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "selective-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      const builder = new ContextPacketBuilder();
      vi.spyOn(builder, "build").mockResolvedValue(builtContext());
      const classifyMock = vi.fn().mockResolvedValue({
        creativeOrMultiStepProbability:
          classifyResult.creativeOrMultiStepProbability,
        classification: {
          schemaVersion: 1,
          route: "DIRECT_RESPONSE",
          confidence: 0.9,
          rationaleSummary: "probe",
          requestedOutcome: "probe",
          candidateProjectIds: [],
          candidateCoworkerIds: [],
          candidateAgentIds: [],
          requiresClarification: false,
          requiresApproval: false,
          ...(classifyResult.complexity
            ? { complexity: classifyResult.complexity }
            : {}),
        },
        model: "typesafe-ai/jev",
        version: "soko-bot-classifier-jev-seo-v3",
        latencyMs: 42,
        failed: classifyResult.failed ?? false,
        usage: null,
      });
      const versionSpy = vi
        .spyOn(versionService, "resolveRunnableSokoBotVersion")
        .mockResolvedValue(version);
      const proactiveSpy = vi
        .spyOn(proactive, "proactiveGate")
        .mockResolvedValue({ ok: true, usedToday: 0, limit: 10 });
      try {
        await new SokoBotControlPlane(runtime, builder, {
          classify: classifyMock,
        }).startTurn({
          network: "mainnet",
          userId: "user_1",
          workspaceId: "workspace_1",
          clientTurnId: "event:selective-wake-1",
          message: "Delegated work changed status",
          ...overrides,
        });
      } finally {
        proactiveSpy.mockRestore();
        versionSpy.mockRestore();
      }
      return {
        data: turnCreateMock.mock.calls[0]?.[0]?.data,
        classifyCalls: classifyMock.mock.calls.length,
      };
    };

    // 1. Wake-eligible owner EVENT (completed+followUp or declined/failed) -> upgrades to wakeModel without calling classifier.
    const completedEvent = await startWithClassifier(selectiveSoko, {
      source: "EVENT",
      clientTurnId: "event:completed-1",
      presetRoute: SYSTEM_TURN_ROUTES.events,
      ownerOriginatedFollowUp: true,
      delegationRequiresWakeModel: true,
    });
    expect(completedEvent.data).toMatchObject({
      classification: { reasoningEffort: "medium" },
      modelId: "openai/gpt-6.1-terra",
      modelReason: "owner_followup",
    });
    expect(completedEvent.classifyCalls).toBe(0);

    // 2. Non-eligible owner EVENT (canceled / status ping / no-followUp completion) -> stays on default model.
    const routineEvent = await startWithClassifier(selectiveSoko, {
      source: "EVENT",
      clientTurnId: "event:routine-1",
      presetRoute: SYSTEM_TURN_ROUTES.events,
      ownerOriginatedFollowUp: true,
      delegationRequiresWakeModel: false,
    });
    expect(routineEvent.data).toMatchObject({
      classification: { reasoningEffort: "low" },
      modelId: selectiveSoko.model,
      modelReason: "default",
    });
    expect(routineEvent.classifyCalls).toBe(0);

    // 2b. Non-owner / revoked EVENT fails closed even if delegationRequiresWakeModel is true.
    const nonOwnerEvent = await startWithClassifier(selectiveSoko, {
      source: "EVENT",
      clientTurnId: "event:teammate-declined-1",
      presetRoute: SYSTEM_TURN_ROUTES.events,
      ownerOriginatedFollowUp: false,
      delegationRequiresWakeModel: true,
    });
    expect(nonOwnerEvent.data).toMatchObject({
      classification: { reasoningEffort: "low" },
      modelId: selectiveSoko.model,
      modelReason: "default",
    });
    expect(nonOwnerEvent.classifyCalls).toBe(0);

    const button = await startWithClassifier(selectiveSoko, {
      source: "EVENT",
      clientTurnId: "cmo:button:1",
      personStarted: true,
      presetRoute: SYSTEM_TURN_ROUTES.events,
    });
    expect(button.data.classification.reasoningEffort).toBe("medium");

    // 3. COMPLEX owner SCHEDULE -> probes Jev once, preserves presetRoute, upgrades to wakeModel.
    const complexSchedule = await startWithClassifier(
      selectiveSoko,
      ownerScheduleOverrides,
      {
        complexity: { label: "COMPLEX", probabilities: { COMPLEX: 0.88 } },
      },
    );
    expect(complexSchedule.classifyCalls).toBe(1);
    expect(complexSchedule.data).toMatchObject({
      route: "DELEGATE_TASK",
      modelId: "openai/gpt-6.1-terra",
      modelReason: "owner_schedule",
    });

    const creativeSchedule = await startWithClassifier(
      selectiveSoko,
      ownerScheduleOverrides,
      {
        creativeOrMultiStepProbability: 0.91,
        complexity: { label: "NORMAL", probabilities: { NORMAL: 0.85 } },
      },
    );
    expect(creativeSchedule.classifyCalls).toBe(1);
    expect(creativeSchedule.data).toMatchObject({
      route: "DELEGATE_TASK",
      modelId: selectiveSoko.strongModel,
      modelReason: "creative_or_multi_step",
      classification: { reasoningEffort: "high" },
    });
    expect(coreLogEvents()).toContainEqual(
      expect.objectContaining({
        operation: "soko_bot_turn_start",
        turn: expect.objectContaining({
          modelReason: "creative_or_multi_step",
          modelId: selectiveSoko.strongModel,
          reasoningEffort: "high",
        }),
      }),
    );

    // 4. SIMPLE owner SCHEDULE -> probes Jev once, stays on default model.
    const simpleSchedule = await startWithClassifier(
      selectiveSoko,
      ownerScheduleOverrides,
      {
        complexity: { label: "SIMPLE", probabilities: { COMPLEX: 0.04 } },
      },
    );
    expect(simpleSchedule.classifyCalls).toBe(1);
    expect(simpleSchedule.data).toMatchObject({
      route: "DELEGATE_TASK",
      modelId: selectiveSoko.model,
      modelReason: "default",
    });

    // 5. Failed Jev complexity probe -> does not abort schedule, fails closed to default model.
    const failedProbeSchedule = await startWithClassifier(
      selectiveSoko,
      ownerScheduleOverrides,
      { failed: true },
    );
    expect(failedProbeSchedule.classifyCalls).toBe(1);
    expect(failedProbeSchedule.data).toMatchObject({
      route: "DELEGATE_TASK",
      modelId: selectiveSoko.model,
      modelReason: "default",
    });

    // 6. System schedule / unowned shared bot / revoked schedule -> zero classifier calls, default model.
    const systemSchedule = await startWithClassifier(selectiveSoko, {
      ...ownerScheduleOverrides,
      clientTurnId: "schedule:dreaming:2026-12-01",
      presetRoute: { ...SYSTEM_TURN_ROUTES.dreaming },
    });
    expect(systemSchedule.classifyCalls).toBe(0);
    expect(systemSchedule.data).toMatchObject({
      modelId: selectiveSoko.model,
      modelReason: "default",
    });

    const revokedSchedule = await startWithClassifier(selectiveSoko, {
      ...ownerScheduleOverrides,
      ownerSchedule: undefined,
      clientTurnId: `schedule:${scheduleId}:revoked`,
    });
    expect(revokedSchedule.classifyCalls).toBe(0);
    expect(revokedSchedule.data).toMatchObject({
      modelId: selectiveSoko.model,
      modelReason: "default",
    });

    // 7. Backward compat: strongOwnerFollowUps WITHOUT selectiveOwnerWakes skips classifier and upgrades to strongModel.
    const legacySchedule = await startWithClassifier(
      legacyFollowUpsSoko,
      ownerScheduleOverrides,
    );
    expect(legacySchedule.classifyCalls).toBe(0);
    expect(legacySchedule.data).toMatchObject({
      modelId: "openai/gpt-6.2-sol",
      modelReason: "owner_schedule",
    });

    // 8. Owner CHAT stays on strongModel (gpt-6.2-sol), unaffected by wakeModel.
    const ownerChat = await startWithClassifier(
      selectiveSoko,
      {
        source: "CHAT",
        clientTurnId: "chat:owner-selective-1",
        message: "Quick status check",
      },
      {
        complexity: { label: "SIMPLE", probabilities: { COMPLEX: 0.02 } },
      },
    );
    expect(ownerChat.data).toMatchObject({
      modelId: "openai/gpt-6.2-sol",
      modelReason: "owner_chat",
    });
  });

  it("reserves a meeting brief without adding the CMO profile's tools", async () => {
    const bot = adminBot({ versionId: "cmo-v1" });
    botFindFirstMock.mockResolvedValue(bot);
    botFindUniqueMock.mockResolvedValue(bot);
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "meeting-turn",
      leaseToken: "lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(runtime, builder).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "meeting",
      message: "Prepared meeting evidence",
      source: "SCHEDULE",
      presetRoute: systemScheduleRoute("meeting-prep"),
    });
    expect(turnCreateMock.mock.calls[0]?.[0]?.data).toMatchObject({
      capabilityNames: [],
      classification: { systemKey: "meeting-prep" },
    });
  });

  it("persists initialRuntimeEvents inside turn creation before runtime dispatch and aborts without dispatching on DB failure", async () => {
    const order: string[] = [];
    const bot = adminBot({ versionId: "cmo-v28-apply" });
    botFindFirstMock.mockResolvedValue(bot);
    botFindUniqueMock.mockResolvedValue(bot);
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "prod-turn-1",
      leaseToken: "lease-1",
    });
    runtimeEventCreateMock.mockImplementationOnce(async () => {
      order.push("snapshot.create");
      return { id: "evt-row-1" };
    });
    const runtime = runtimeWithReset(vi.fn());
    const runtimeCreateSession = vi.fn(async () => {
      order.push("runtime.createSession");
      return {
        sessionId: "sess-prod-1",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      };
    });
    runtime.createSession = runtimeCreateSession;
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    const snapshot = {
      versionId: "v-approved",
      approvedAtMs: 1_764_400_000_000,
      postRevisions: { "post-1": 0 },
    };
    await new SokoBotControlPlane(runtime, builder).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "cmo:production:bot-1:1764400000000:1:0",
      message: "Make the month's pieces.",
      source: "EVENT",
      presetRoute: {
        route: "MANAGE_WORK",
        writeScope: "WORK",
        reason: "CMO production",
        sandbox: false,
      },
      initialRuntimeEvents: [
        { type: "cmo.production.snapshot", data: snapshot },
      ],
    });
    expect(order).toEqual(["snapshot.create", "runtime.createSession"]);
    expect(runtimeEventCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        turnId: "prod-turn-1",
        sessionId: "init:prod-turn-1",
        startIndex: 0,
        type: "cmo.production.snapshot",
        data: snapshot,
      }),
    });

    // Simulated DB failure during snapshot persistence MUST fail startTurn and NEVER dispatch runtime.
    const runtimeOnError = runtimeWithReset(vi.fn());
    const createSessionOnError = vi.fn();
    runtimeOnError.createSession = createSessionOnError;
    runtimeEventCreateMock.mockRejectedValueOnce(new Error("db write failed"));
    await expect(
      new SokoBotControlPlane(runtimeOnError, builder).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "cmo:production:bot-1:1764400000000:2:0",
        message: "Make the month's pieces.",
        source: "EVENT",
        presetRoute: {
          route: "MANAGE_WORK",
          writeScope: "WORK",
          reason: "CMO production",
          sandbox: false,
        },
        initialRuntimeEvents: [
          { type: "cmo.production.snapshot", data: snapshot },
        ],
      }),
    ).rejects.toThrow(/db write failed/);
    expect(createSessionOnError).not.toHaveBeenCalled();
  });

  it("keeps every tool and saves the preference when Jev only guesses the route", async () => {
    // "stop messaging me about these deployment failures": Jev read CLARIFY at
    // 51%, which used to steer the bot into asking instead of acting.
    jevEvaluate.mockResolvedValue(
      jevRoute("CLARIFY", {
        probability: 0.51,
        signals: { statesPreference: 0.92, refersToEarlier: 0.88 },
      }),
    );
    capturePreferenceMock.mockResolvedValueOnce(
      "Do not flag Make scenario errors or DigitalOcean deployment failures.",
    );
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({ id: "pref-turn", leaseToken: "lease" });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "pref-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "pref-client",
      message: "stop messaging me about these deployment failures pls",
    });
    expect(turnCreateMock.mock.calls[0]?.[0]?.data?.capabilityNames).toEqual(
      expect.arrayContaining([
        "update_memory",
        "create_task",
        "create_schedule",
        "send_message",
      ]),
    );
    expect(capturePreferenceMock).toHaveBeenCalledWith({
      sokoBotId: expect.any(String),
      message: "stop messaging me about these deployment failures pls",
    });
    expect(builder.build).toHaveBeenCalledWith(
      expect.objectContaining({
        personAsked: true,
        capturedPreference:
          "Do not flag Make scenario errors or DigitalOcean deployment failures.",
      }),
    );
  });

  it("keeps a change to several name-matched Tasks as work, with every match a candidate", async () => {
    jevEvaluate.mockResolvedValue(
      jevRoute("MANAGE_WORK", { writeScope: "WORK" }),
    );
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    taskFindManyMock.mockImplementation(async (query) =>
      query?.where?.AND
        ? [
            { id: "test-one", name: "[TEST] R4 one" },
            { id: "test-two", name: "[TEST] R4 two" },
          ]
        : [],
    );
    turnCreateMock.mockResolvedValue({
      id: "scope-turn",
      leaseToken: "scope-lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "scope-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "archive-all-client",
      message: "Archive all my [TEST] tasks.",
    });

    const data = turnCreateMock.mock.calls[0]?.[0]?.data;
    expect(data?.route).toBe("MANAGE_WORK");
    expect(data?.capabilityNames).toContain("archive_task");
    expect(data?.classification?.candidateTaskIds).toEqual([
      "test-one",
      "test-two",
    ]);
  });

  it("classifies a bare yes against the bot's last reply in the same conversation", async () => {
    jevEvaluate.mockResolvedValue(
      jevRoute("MANAGE_WORK", { writeScope: "SOCIAL" }),
    );
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockImplementation(async (query) =>
      query?.where?.source === "CHAT"
        ? {
            status: "COMPLETED",
            finalAnswer: "Here is the LinkedIn draft. Want me to post it?",
          }
        : null,
    );
    turnCreateMock.mockResolvedValue({
      id: "scope-turn",
      leaseToken: "scope-lease",
    });
    const tx = transactionClient();
    transactionMock.mockImplementation(async (callback) => callback(tx));
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "scope-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "yes-client",
      message: "yes, post it",
    });

    expect(jevEvaluate.mock.calls[0][0].state.previousReply).toBe(
      "Here is the LinkedIn draft. Want me to post it?",
    );
    const replyQuery = turnFindFirstMock.mock.calls.find(
      ([query]) => query?.where?.source === "CHAT",
    )?.[0];
    expect(replyQuery.where).toMatchObject({
      requestedByUserId: "user_1",
      workspaceId: "workspace_1",
      source: "CHAT",
      askedByUserId: null,
      chatMentionId: null,
    });
    expect(turnCreateMock.mock.calls[0]?.[0]?.data?.capabilityNames).toContain(
      "create_social_post",
    );
    // No chat message started it: no question kept.
    expect(turnCreateMock.mock.calls[0]?.[0]?.data?.question).toBeNull();
  });

  it("routes a teammate's yes on their own words and the reply to them", async () => {
    jevEvaluate.mockResolvedValue(
      jevRoute("MANAGE_WORK", { writeScope: "CHAT" }),
    );
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockImplementation(async (query) =>
      query?.where?.source === "CHAT"
        ? {
            status: "COMPLETED",
            finalAnswer: "Want me to send Sandro this joke in his chat?",
          }
        : null,
    );
    turnCreateMock.mockResolvedValue({
      id: "teammate-yes",
      leaseToken: "teammate-lease",
    });
    const tx = transactionClient();
    transactionMock.mockImplementation(async (callback) => callback(tx));
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "teammate-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const build = vi.fn().mockResolvedValue(builtContext());
    await new SokoBotControlPlane(
      runtime,
      { build } as ContextPacketBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "teammate-yes-client",
      message: "Patrick (a teammate, not your owner) asked:\nyes",
      chat: {
        mentionId: "mention_1",
        responseMessageId: "message_1",
        askedByUserId: "user_teammate",
        classifyMessage: "yes",
        said: "yes, the Dec 7 one",
        // Typed with a file; `said` above carries the model's version.
        question: "yes, the Dec 7 one ![plan.png](https://x.test/plan.png)",
      },
    });

    // The context organizer reads only what was typed, never the room's
    // earlier messages and their dates.
    expect(build).toHaveBeenCalledWith(
      expect.objectContaining({ turnMessage: "yes, the Dec 7 one" }),
    );
    // Kept as typed at dispatch: activity shows it, never the attributed prompt.
    expect(turnCreateMock.mock.calls[0]?.[0]?.data).toMatchObject({
      userMessage: "Patrick (a teammate, not your owner) asked:\nyes",
      question: "yes, the Dec 7 one ![plan.png](https://x.test/plan.png)",
    });
    const request = jevEvaluate.mock.calls[0][0];
    expect(request.state.message).toBe("yes");
    expect(request.state.previousReply).toBe(
      "Want me to send Sandro this joke in his chat?",
    );
    const replyQuery = turnFindFirstMock.mock.calls.find(
      ([query]) => query?.where?.source === "CHAT",
    )?.[0];
    expect(replyQuery.where).toMatchObject({
      askedByUserId: "user_teammate",
      chatMention: { message: { roomId: "room-1" } },
    });
    expect(intentFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ requesterId: "user_teammate" }),
      }),
    );
  });

  it("runs a shared bot by id for its member and names them as the requester", async () => {
    const sharedBot = adminBot({
      userId: null,
      workspaceId: "workspace_1",
      projectId: null,
      workspace: { organizationId: "org_1" },
    });
    botFindFirstMock.mockResolvedValue(sharedBot);
    botFindUniqueMock.mockResolvedValue(sharedBot);
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "shared-turn",
      leaseToken: "shared-lease",
    });
    const tx = transactionClient();
    transactionMock.mockImplementation(async (callback) => callback(tx));
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "shared-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    await new SokoBotControlPlane(
      runtime,
      {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "member_1",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      clientTurnId: "shared-client",
      message: "What is open?",
    });

    expect(botFindFirstMock.mock.calls[0]?.[0]?.where).toMatchObject({
      id: BOT_ID,
      workspaceId: "workspace_1",
      deletedAt: null,
    });
    expect(
      turnFindFirstMock.mock.calls.find(
        ([query]) => query?.where?.source === "CHAT",
      )?.[0]?.where,
    ).toMatchObject({
      requestedByUserId: "member_1",
      askedByUserId: "member_1",
    });
    expect(turnCreateMock.mock.calls[0]?.[0]?.data).toMatchObject({
      requestedByUserId: "member_1",
      askedByUserId: "member_1",
    });
  });

  it("refuses to run an archived shared bot by id", async () => {
    botFindFirstMock.mockResolvedValue(
      adminBot({
        userId: null,
        archivedAt: new Date(),
        workspaceId: "workspace_1",
        projectId: null,
        workspace: { organizationId: "org_1" },
      }),
    );
    await expect(
      new SokoBotControlPlane(
        runtimeWithReset(vi.fn()),
        { build: vi.fn() } as ContextPacketBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "member_1",
        sokoBotId: BOT_ID,
        workspaceId: "workspace_1",
        clientTurnId: "archived-client",
        message: "Hello",
      }),
    ).rejects.toBeInstanceOf(SokoBotNotFoundError);
    expect(turnCreateMock).not.toHaveBeenCalled();
  });

  it("gives a bare yes no referent when the newest turn did not complete", async () => {
    jevEvaluate.mockResolvedValue(jevRoute("CLARIFY"));
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockImplementation(async (query) =>
      query?.where?.source === "CHAT"
        ? { status: "FAILED", finalAnswer: null }
        : null,
    );
    turnCreateMock.mockResolvedValue({
      id: "scope-turn",
      leaseToken: "scope-lease",
    });
    const tx = transactionClient();
    transactionMock.mockImplementation(async (callback) => callback(tx));
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "scope-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    await new SokoBotControlPlane(
      runtime,
      {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "stale-yes",
      message: "yes",
    });
    expect(jevEvaluate.mock.calls[0][0].state.previousReply).toBeNull();
  });

  it.each([
    ["Also research Y", false, "DELEGATE_TASK"],
    ["Instead, research Y", true, "DELEGATE_TASK"],
    ["Cancel that", true, "CLARIFY"],
  ] as const)(
    "withdraws an existing offer only for explicit owner intent: %s",
    async (message, withdraws, route) => {
      jevEvaluate.mockResolvedValue(
        jevRoute(route, {
          confirmsPending: 0.05,
          withdrawsPending: withdraws ? 0.95 : 0.05,
        }),
      );
      botFindFirstMock.mockResolvedValue(adminBot());
      botFindUniqueMock.mockResolvedValue(adminBot());
      turnFindUniqueMock.mockResolvedValue(null);
      turnFindFirstMock.mockResolvedValue(null);
      turnCreateMock.mockResolvedValue({
        id: "scope-turn",
        leaseToken: "scope-lease",
      });
      intentFindManyMock.mockResolvedValueOnce([
        {
          id: "previous-offer",
          desiredOutcome: "Research X",
          targetIds: [],
          expiresAt: new Date(Date.now() + 60_000),
          originatingTurn: { route: "DELEGATE_TASK" },
          decisions: [{ id: "decision-x" }],
        },
      ]);
      const tx = transactionClient();
      transactionMock.mockImplementation(async (callback) => callback(tx));
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "scope-session",
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      });
      const builder = {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder;
      await new SokoBotControlPlane(
        runtime,
        builder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "scope-client",
        message,
      });
      expect(tx.sokoBotPendingDecision.updateMany).toHaveBeenCalledTimes(
        withdraws ? 1 : 0,
      );
      if (withdraws)
        expect(tx.sokoBotIntent.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ id: "previous-offer" }),
          }),
        );
    },
  );

  it("rejects an incompatible existing pin before classification or runtime inference", async () => {
    botFindFirstMock.mockResolvedValue(adminBot({ versionId: "v1" }));
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    const runtime = runtimeWithReset(vi.fn());
    const classifier = new JevTurnClassifier();
    vi.spyOn(classifier, "classify");
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await expect(
      new SokoBotControlPlane(runtime, builder, classifier).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "unsupported-pin",
        message: "A small adjustment, please",
      }),
    ).rejects.toThrow("choose an approved EU version");
    expect(classifier.classify).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(turnCreateMock).not.toHaveBeenCalled();
  });

  it("finds an older named task beyond the recent fifty through the owner visibility filter", async () => {
    const recent = Array.from({ length: 50 }, (_, index) => ({
      id: `recent-${index}`,
      name: `Recent ${index}`,
    }));
    taskFindManyMock.mockResolvedValueOnce(recent).mockResolvedValueOnce([
      {
        id: "old-apollo",
        name: "Apollo launch",
        ownerId: "user_1",
        status: "RUNNING",
      },
    ]);
    const context = await loadClassificationContext(
      createNetworkScope("mainnet"),
      sokoBotTurnReader("user_1", "OWNER", null),
      "workspace_1",
      'What is the status of "Apollo launch"?',
    );
    expect(context.namedTaskIds).toEqual(["old-apollo"]);
    expect(context.taskIds).toHaveLength(51);
    expect(taskFindManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        take: 11,
        where: {
          workspaceId: "workspace_1",
          archivedAt: null,
          OR: [
            { visibility: "PUBLIC" },
            { visibility: "PRIVATE", ownerId: "user_1" },
          ],
          AND: [{ name: { contains: "Apollo launch", mode: "insensitive" } }],
        },
      }),
    );
  });

  it("retains competing descriptive matches instead of arbitrarily picking one", async () => {
    taskFindManyMock.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "apollo-one", name: "Apollo launch marketing" },
      { id: "apollo-two", name: "Apollo launch engineering" },
    ]);
    const context = await loadClassificationContext(
      createNetworkScope("mainnet"),
      sokoBotTurnReader("user_1", "OWNER", null),
      "workspace_1",
      "What is the status of Apollo launch?",
    );
    expect(context.namedTaskIds).toEqual(["apollo-one", "apollo-two"]);
  });

  it("does not expand a teammate request through owner-only descriptive search", async () => {
    taskFindManyMock.mockResolvedValue([]);
    const context = await loadClassificationContext(
      createNetworkScope("mainnet"),
      sokoBotTurnReader("user_1", "TEAMMATE", null),
      "workspace_1",
      'Find "Apollo launch"',
    );
    expect(context.namedTaskIds).toEqual([]);
    expect(taskFindManyMock).toHaveBeenCalledTimes(1);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ visibility: "PUBLIC" }),
      }),
    );
  });

  it("never reactivates a deleted bot into the owner's new assistant", async () => {
    // The tombstone still holds this (userId, workspaceId), so create() has to
    // look past it — otherwise deleting and starting over returns the old bot.
    botFindFirstMock.mockResolvedValue(null);
    botCreateMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-00000000ffff",
    });

    await new SokoBotControlPlane().create({
      userId: "user_1",
      workspaceId: "ws_1",
      name: "Fresh",
    });

    expect(botFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      }),
    );
    expect(botCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user_1",
          createdByUserId: "user_1",
        }),
      }),
    );
    expect(botUpdateMock).not.toHaveBeenCalled();
  });

  it("starts a new assistant's day in the creator's timezone, and keeps an existing one's", async () => {
    botFindFirstMock.mockResolvedValue(null);
    botCreateMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-00000000bbbb",
      ingestTimezone: "America/Los_Angeles",
    });

    await new SokoBotControlPlane().create({
      userId: "user_1",
      workspaceId: "ws_1",
      name: "Fresh",
      timezone: "America/Los_Angeles",
    });

    expect(botCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ingestTimezone: "America/Los_Angeles",
        }),
      }),
    );

    botFindFirstMock.mockResolvedValue({
      id: BOT_ID,
      archivedAt: null,
      adminPausedAt: null,
      status: "IDLE",
      memoryVersion: 1,
    });
    botUpdateMock.mockResolvedValue({
      id: BOT_ID,
      ingestTimezone: "Asia/Tokyo",
    });

    await new SokoBotControlPlane().create({
      userId: "user_1",
      workspaceId: "ws_1",
      name: "Again",
      timezone: "America/Los_Angeles",
    });

    expect(botUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({
          ingestTimezone: expect.anything(),
        }),
      }),
    );
  });

  it("never inserts a shadow coworker when creating a personal assistant", async () => {
    botFindFirstMock.mockResolvedValue(null);
    botCreateMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-00000000aaaa",
      ingestTimezone: "UTC",
    });

    await new SokoBotControlPlane().create({
      userId: "user_1",
      workspaceId: "ws_1",
      name: "Fresh",
    });

    expect(botCreateMock).toHaveBeenCalledOnce();
    const data = botCreateMock.mock.lastCall?.[0]?.data;
    expect(data).not.toHaveProperty("ingestTimezone");
    expect(data).not.toHaveProperty("avatarSeed");
    expect(data).not.toHaveProperty("personalityTone");
    expect(data).not.toHaveProperty("personalityDetail");
    expect(data).not.toHaveProperty("personalityStyle");
    expect(coworkerCreateMock).not.toHaveBeenCalled();
  });

  it("gives a new assistant a random avatar code", async () => {
    botFindFirstMock.mockResolvedValue(null);
    botCreateMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-00000000aaaa",
      ingestTimezone: "UTC",
      avatarCode: null,
    });

    await new SokoBotControlPlane().create({
      userId: "user_1",
      workspaceId: "ws_1",
      name: "Fresh",
    });

    expect(assignCodeMock).toHaveBeenCalledWith(
      "01960001-0001-7001-8001-00000000aaaa",
      undefined,
    );
  });

  it("preserves an administrator pause during profile updates", async () => {
    botFindFirstMock.mockResolvedValue({
      id: BOT_ID,
      archivedAt: null,
      adminPausedAt: null,
      status: "PAUSED",
      memoryVersion: 1,
    });
    botUpdateMock.mockResolvedValue({ id: BOT_ID, status: "PAUSED" });

    await new SokoBotControlPlane().create({
      userId: "user_1",
      workspaceId: "ws_1",
      name: "Soko",
    });

    expect(botUpdateMock.mock.lastCall?.[0]).toStrictEqual({
      where: { id: BOT_ID },
      data: { name: "Soko" },
    });
  });

  it("cursor-paginates user turns with a stable ID cursor", async () => {
    botFindFirstMock.mockResolvedValue({ id: BOT_ID });
    turnFindManyMock.mockResolvedValue([
      { id: "turn_3" },
      { id: "turn_2" },
      { id: "turn_1" },
    ]);
    turnCountMock.mockResolvedValue(9);

    const result = await new SokoBotControlPlane().listTurns("user_1", "ws_1", {
      cursor: "turn_4",
      take: 2,
    });

    expect(turnFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sokoBotId: BOT_ID },
        cursor: { id: "turn_4" },
        skip: 1,
        take: 3,
      }),
    );
    expect(result).toEqual({
      turns: [{ id: "turn_3" }, { id: "turn_2" }],
      count: 9,
      hasMore: true,
    });
  });

  it("cursor-paginates admin fleet search", async () => {
    botFindManyMock.mockResolvedValue([
      { id: "bot_3", userId: "u", workspace: { organizationId: null } },
      { id: "bot_2", userId: "u", workspace: { organizationId: "org_1" } },
      { id: "bot_1", userId: "u", workspace: { organizationId: null } },
    ]);
    botCountMock.mockResolvedValue(5);
    transactionMock.mockImplementation(async (queries) => Promise.all(queries));

    const result = await new SokoBotControlPlane().listForAdmin(" Ada ", {
      cursor: "bot_4",
      take: 2,
    });

    expect(botFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: { id: "bot_4" },
        skip: 1,
        take: 3,
        where: expect.objectContaining({
          AND: [
            {},
            // Eval lanes are left out unless asked for.
            { workspaceId: { notIn: [] } },
            expect.objectContaining({ OR: expect.any(Array) }),
          ],
        }),
        include: expect.objectContaining({
          createdByUser: { select: { id: true, name: true, email: true } },
          _count: {
            select: expect.objectContaining({
              // Auto-accepted actions leave rows behind; only PENDING waits.
              pendingDecisions: { where: { status: "PENDING" } },
            }),
          },
        }),
      }),
    );
    const listed = (id: string, outOfCredits: boolean) => ({
      id,
      userId: "u",
      kind: "assistant",
      outOfCredits,
      evalLane: false,
    });
    expect(result).toEqual({
      items: [listed("bot_3", false), listed("bot_2", true)],
      total: 5,
      hasMore: true,
      // Counted over the whole filtered fleet, not the loaded page.
      summary: {
        active: 5,
        activeRecently: 5,
        pendingDecisions: 4,
        attention: [
          listed("bot_3", false),
          listed("bot_2", true),
          listed("bot_1", false),
        ],
        attentionTotal: 5,
      },
    });
  });

  it("lists only eval-lane bots when asked, and marks them", async () => {
    const evalLaneFindManyMock = vi
      .fn()
      .mockResolvedValue([{ workspaceId: "ws_eval", cusoProjectId: null }]);
    const db = (await import("@/lib/db/prisma")).default as unknown as Record<
      string,
      unknown
    >;
    db.evalLane = { findMany: evalLaneFindManyMock };
    (await import("@/lib/evals/eval-guard")).forgetEvalWorkspaces();
    try {
      botFindManyMock.mockResolvedValue([
        {
          id: "bot_eval",
          userId: "u",
          workspaceId: "ws_eval",
          workspace: { organizationId: null },
        },
      ]);
      botCountMock.mockResolvedValue(1);
      transactionMock.mockImplementation(async (queries) =>
        Promise.all(queries),
      );

      const result = await new SokoBotControlPlane().listForAdmin(undefined, {
        evals: "only",
      });

      expect(botFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: [{}, { workspaceId: { in: ["ws_eval"] } }, {}],
          }),
        }),
      );
      expect(result.items[0]).toMatchObject({
        id: "bot_eval",
        evalLane: true,
      });
    } finally {
      delete db.evalLane;
      (await import("@/lib/evals/eval-guard")).forgetEvalWorkspaces();
    }
  });

  it("filters the admin fleet to Cuso bots and marks them", async () => {
    botFindManyMock.mockResolvedValue([
      {
        id: "bot_cmo",
        userId: "u",
        versionId: "cmo-v1",
        workspace: { organizationId: null },
      },
    ]);
    botCountMock.mockResolvedValue(1);
    transactionMock.mockImplementation(async (queries) => Promise.all(queries));

    const result = await new SokoBotControlPlane().listForAdmin(undefined, {
      kind: "cmo",
    });

    expect(botFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            {
              versionId: {
                in: expect.arrayContaining(["cmo-v1", "cmo-v1-gpt-oss-20b"]),
              },
            },
            { workspaceId: { notIn: [] } },
            {},
          ],
        }),
      }),
    );
    expect(result.items[0]).toMatchObject({ id: "bot_cmo", kind: "cmo" });
  });

  it("reactivates an archived bot explicitly", async () => {
    // create() looks up the live row with findFirst so a deleted tombstone can
    // never be reactivated into the owner's new assistant.
    botFindFirstMock.mockResolvedValue({
      id: BOT_ID,
      archivedAt: new Date(),
      adminPausedAt: null,
      status: "PAUSED",
      memoryVersion: 1,
    });
    botUpdateMock.mockResolvedValue({ id: BOT_ID, status: "IDLE" });

    await new SokoBotControlPlane().create({
      userId: "user_1",
      workspaceId: "ws_1",
      name: "Soko",
    });

    expect(botUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ archivedAt: null, status: "IDLE" }),
      }),
    );
  });

  it("preserves an administrator pause across owner reactivation", async () => {
    const pausedAt = new Date("2026-08-18T10:00:00.000Z");
    botFindFirstMock.mockResolvedValue({
      id: BOT_ID,
      archivedAt: new Date(),
      adminPausedAt: pausedAt,
      status: "PAUSED",
      memoryVersion: 1,
    });
    botUpdateMock.mockResolvedValue({
      id: BOT_ID,
      archivedAt: null,
      adminPausedAt: pausedAt,
      status: "PAUSED",
    });

    await new SokoBotControlPlane().create({
      userId: "user_1",
      workspaceId: "ws_1",
      name: "Soko",
    });

    expect(botUpdateMock.mock.lastCall?.[0]).toStrictEqual({
      where: { id: BOT_ID },
      data: { archivedAt: null, name: "Soko" },
    });
  });

  it("refuses a turn whenever durable administrator pause is set", async () => {
    botFindFirstMock.mockResolvedValue(
      adminBot({
        status: "IDLE",
        adminPausedAt: new Date("2026-08-18T10:00:00.000Z"),
      }),
    );

    await expect(
      new SokoBotControlPlane().startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "turn-request-1",
        message: "Hello",
      }),
    ).rejects.toThrow("Soko Bot is paused");

    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("replays an exact normalized client turn while paused", async () => {
    botFindFirstMock.mockResolvedValue(
      adminBot({
        status: "PAUSED",
        adminPausedAt: new Date("2026-08-18T10:00:00.000Z"),
      }),
    );
    turnFindUniqueMock.mockResolvedValue({
      id: "turn_existing",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      source: "CHAT",
      userMessage: "Hello",
      eveSessionId: "session_1",
      status: "COMPLETED",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: null,
      leaseToken: null,
    });

    const result = await new SokoBotControlPlane().startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-1",
      message: "  Hello  ",
    });

    expect(result).toMatchObject({
      turnId: "turn_existing",
      status: "COMPLETED",
      duplicate: true,
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("recovers a concurrently reserved meeting retry when the provider evidence changed", async () => {
    const slot = "2026-11-19T13:30:00.000Z";
    const preset = systemScheduleRoute("meeting-prep");
    if (!preset) throw new Error("Missing meeting preset");
    const retry = {
      id: "meeting-retry",
      workspaceId: "workspace_1",
      source: "ADMIN_RETRY",
      status: "COMPLETED",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      classifierVersion: "soko-bot-system-route-v1",
      classification: { systemKey: "meeting-prep", meetingPrepSlot: slot },
      userMessage: "Already reserved evidence",
    };
    botFindFirstMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(retry);
    scheduleRunFindUniqueMock.mockResolvedValue({
      turnId: retry.id,
      status: "COMPLETED",
      attempt: 3,
      prompt: retry.userMessage,
      schedule: {
        sokoBotId: BOT_ID,
        workspaceId: retry.workspaceId,
        systemKey: "meeting-prep",
        requestedByUserId: null,
        sokoBot: { userId: "user_1" },
      },
    });
    const result = await new SokoBotControlPlane().startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: retry.workspaceId,
      source: "ADMIN_RETRY",
      clientTurnId: "admin-schedule-retry:run_1:operation",
      message: "Calendar changed during this retry",
      presetRoute: { ...preset, meetingPrepSlot: slot },
      adminScheduleReservation: {
        kind: "TERMINAL",
        runId: "run_1",
        expectedAttempt: 2,
        expectedStatus: "FAILED",
        previousTurnId: "old",
        expectedPrompt: "Old text",
      },
    });
    expect(result).toMatchObject({ turnId: retry.id, duplicate: true });
    expect(scheduleRunUpdateManyMock).not.toHaveBeenCalled();
  });

  it("rejects a mismatched client turn before pause policy", async () => {
    botFindFirstMock.mockResolvedValue(
      adminBot({
        status: "PAUSED",
        adminPausedAt: new Date("2026-08-18T10:00:00.000Z"),
      }),
    );
    turnFindUniqueMock.mockResolvedValue({
      id: "turn_existing",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      source: "CHAT",
      userMessage: "Original",
      eveSessionId: "session_1",
      status: "COMPLETED",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: null,
      leaseToken: null,
    });

    await expect(
      new SokoBotControlPlane().startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "client-turn-1",
        message: "Changed",
      }),
    ).rejects.toThrow("Client turn id was already used for different input");
  });

  it("retries an ambiguously accepted turn with the same durable operation id", async () => {
    botFindFirstMock.mockResolvedValue(
      adminBot({
        status: "RUNNING",
        eveSessionId: "session_bound_after_lost_response",
      }),
    );
    const released = {
      id: "turn_existing",
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      workspaceId: "workspace_1",
      source: "CHAT",
      userMessage: "Hello",
      eveSessionId: "session_bound_after_lost_response",
      status: "STARTING",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: "runtime_start_ambiguous",
      leaseToken: "lease_1",
      deadlineAt: new Date("2099-08-18T12:00:00.000Z"),
    };
    turnFindUniqueMock.mockResolvedValue(released);
    turnFindFirstMock.mockResolvedValue(released);
    botFindUniqueOrThrowMock.mockResolvedValue(adminBot({ status: "RUNNING" }));
    contextSnapshotFindUniqueMock.mockResolvedValue({
      id: "snapshot_1",
      packet: builtContext().packet,
    });
    memoryFindFirstMock.mockResolvedValue(null);
    const createSession = vi
      .fn<SokoBotRuntime["createSession"]>()
      .mockRejectedValueOnce(
        new DOMException("response timeout after accept", "TimeoutError"),
      )
      .mockResolvedValueOnce({
        sessionId: "session_bound_after_lost_response",
        runtimeVersion: "eve-test",
        acceptedAt: "2026-08-18T12:00:00.000Z",
      });
    const resetSession = vi.fn<SokoBotRuntime["resetSession"]>();
    const runtime = runtimeWithReset(resetSession);
    runtime.createSession = createSession;

    const result = await new SokoBotControlPlane(runtime).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-1",
      message: "Hello",
    });

    expect(createSession).toHaveBeenCalledTimes(2);
    expect(createSession).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ turnId: "turn_existing", sessionId: null }),
    );
    expect(createSession).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ turnId: "turn_existing", sessionId: null }),
    );
    expect(result).toMatchObject({
      turnId: "turn_existing",
      sessionId: "session_bound_after_lost_response",
      status: "RUNNING",
      duplicate: true,
      // This call's own resume acknowledged the start: it owns the drain.
      reconciliationLeaseToken: expect.not.stringMatching("lease_1"),
    });
    expect(resetSession).not.toHaveBeenCalled();
  });

  it("grants the memory revision persisted in the snapshot when reset happened later", async () => {
    botFindFirstMock.mockResolvedValue(adminBot({ status: "RUNNING" }));
    const released = {
      id: "turn_existing",
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      workspaceId: "workspace_1",
      source: "CHAT",
      userMessage: "Hello",
      eveSessionId: null,
      status: "STARTING",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: "runtime_start_ambiguous",
      leaseToken: "lease_1",
      deadlineAt: new Date("2099-08-18T12:00:00.000Z"),
    };
    turnFindUniqueMock.mockResolvedValue(released);
    turnFindFirstMock.mockResolvedValue(released);
    botFindUniqueOrThrowMock.mockResolvedValue(adminBot({ status: "RUNNING" }));
    contextSnapshotFindUniqueMock.mockResolvedValue({
      id: "snapshot_1",
      packet: builtContext().packet,
    });
    memoryFindFirstMock.mockResolvedValue({ id: "memory_v2", version: 2 });
    memoryFindUniqueMock.mockResolvedValue({ id: "memory_v1", version: 1 });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session_1",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });

    await new SokoBotControlPlane(runtime).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-1",
      message: "Hello",
    });

    expect(memoryFindFirstMock).not.toHaveBeenCalled();
  });

  it("does not clean up or settle after a watchdog replaces the start lease", async () => {
    const replacement = {
      id: "turn_fresh",
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      workspaceId: "workspace_1",
      source: "CHAT",
      userMessage: "Hello",
      eveSessionId: null,
      status: "STARTING",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: "runtime_start_ambiguous",
      leaseToken: "watchdog_lease",
      startedAt: null,
      costUsdMicros: 0n,
      scheduleRun: null,
    };
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock
      .mockResolvedValueOnce(null)
      .mockResolvedValue(replacement);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      ...replacement,
      leaseToken: "old_lease",
    });
    const resetSession = vi.fn<SokoBotRuntime["resetSession"]>();
    const runtime = runtimeWithReset(resetSession);
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "shared_session",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });
    let releaseAcknowledgement!: () => void;
    const acknowledgementBarrier = new Promise<void>((resolve) => {
      releaseAcknowledgement = resolve;
    });
    turnUpdateManyMock
      .mockImplementationOnce(async () => {
        await acknowledgementBarrier;
        return { count: 0 };
      })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 0 });
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    const pending = new SokoBotControlPlane(
      runtime,
      contextBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-1",
      message: "Hello",
    });
    await vi.waitFor(() => expect(turnUpdateManyMock).toHaveBeenCalledOnce());
    releaseAcknowledgement();

    await expect(pending).resolves.toMatchObject({
      turnId: replacement.id,
      status: "STARTING",
      duplicate: true,
    });
    expect((await pending).reconciliationLeaseToken).toBeUndefined();
    expect(resetSession).not.toHaveBeenCalled();
    expect(turnUpdateManyMock).toHaveBeenCalledTimes(3);
  });

  // The acknowledgement may have committed and only its response was lost.
  // The caller uses a CAS to renew its own acknowledged lease before draining.
  // A replacement lease leaves the caller with an observation of the turn.
  it.each([
    ["renews its acknowledged lease and receives a grant", true],
    ["only observes under a replacement lease", false],
  ])("after a lost acknowledgement response %s", async (_label, ownLease) => {
    const fresh = {
      id: "turn_fresh",
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      workspaceId: "workspace_1",
      source: "CHAT",
      userMessage: "Hello",
      eveSessionId: null,
      status: "STARTING",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: null,
      startedAt: null,
      costUsdMicros: 0n,
      scheduleRun: null,
      deadlineAt: new Date(Date.now() + 60 * 60_000),
    };
    let startLease = "";
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockImplementation(async ({ data }) => {
      startLease = data.leaseToken;
      return { ...fresh, leaseToken: data.leaseToken };
    });
    turnFindUniqueMock
      .mockResolvedValueOnce(null)
      .mockImplementation(async () => ({
        ...fresh,
        status: "RUNNING",
        eveSessionId: "accepted_session",
        reconcilerHeartbeatAt: new Date(),
        leaseToken: ownLease ? startLease : "watchdog_lease",
      }));
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "accepted_session",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });
    turnUpdateManyMock
      .mockRejectedValueOnce(new Error("Connection reset after commit"))
      .mockResolvedValueOnce({ count: ownLease ? 1 : 0 })
      .mockResolvedValueOnce({ count: 0 });

    const result = await new SokoBotControlPlane(
      runtime,
      {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-1",
      message: "Hello",
    });

    expect(startLease).not.toBe("");
    expect(result).toMatchObject({
      turnId: "turn_fresh",
      status: "RUNNING",
      duplicate: !ownLease,
    });
    expect(result.reconciliationLeaseToken).toBe(
      ownLease ? startLease : undefined,
    );
    expect(turnUpdateManyMock).toHaveBeenNthCalledWith(2, {
      where: {
        id: "turn_fresh",
        leaseToken: startLease,
        status: { in: ["RUNNING", "CANCEL_REQUESTED"] },
        startedAt: { not: null },
        eveSessionId: "accepted_session",
      },
      data: {
        leaseExpiresAt: expect.any(Date),
        reconcilerHeartbeatAt: expect.any(Date),
      },
    });
  });

  it("starts no turn at all while an administrator has it switched off", async () => {
    // The switch has to mean "no model calls", so it is refused at the single
    // point every turn passes through rather than per entry point.
    availabilityMock.mockResolvedValue({
      disabled: true,
      disabledAt: new Date(),
      disabledReason: "Paused while we investigate",
    });

    await expect(
      new SokoBotControlPlane().startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "client-turn-off",
        message: "Hello",
      }),
    ).rejects.toThrow(/investigate/i);

    expect(turnCreateMock).not.toHaveBeenCalled();
  });

  // Astra, PR 2 round 3 (5): a Mainnet start is origin/main's body, with no
  // wrapper's await, so its caller settles on the same microtask as there.
  it("settles a Mainnet start's caller on origin/main's microtask", async () => {
    let answer!: (availability: unknown) => void;
    availabilityMock.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const trace: string[] = [];
    const started = new SokoBotControlPlane()
      .startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "client-turn-ticks",
        message: "Hello",
      })
      .catch(() => {
        trace.push("caller settled");
      });
    answer({ disabled: true, disabledReason: "Fixture" });
    const tick = (n: number) => {
      trace.push(`tick ${n}`);
      if (n < 3) queueMicrotask(() => tick(n + 1));
    };
    queueMicrotask(() => tick(1));
    await started;
    await new Promise((resolve) => setImmediate(resolve));
    expect(trace).toEqual(["tick 1", "caller settled", "tick 2", "tick 3"]);
  });

  it("grants a teammate mention only the guest allowlist", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "turn_teammate",
      leaseToken: "turn_lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session_teammate",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await new SokoBotControlPlane(
      runtime,
      contextBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-teammate",
      message: "What did Jane email yesterday, and what files are in Drive?",
      chat: {
        mentionId: "mention_1",
        responseMessageId: "message_1",
        askedByUserId: "user_teammate",
      },
    });

    const granted = turnCreateMock.mock.calls[0]?.[0]?.data
      ?.capabilityNames as string[];
    expect(granted).toContain("list_calendar_events");
    // Everything else of the owner's stays the owner's.
    expect(granted.filter((name) => !isSokoBotGuestCapability(name))).toEqual(
      [],
    );
    // The packet's `actor` is the owner on every turn, so the asker's id has
    // to travel with the audience or the bot cannot tell who it is answering.
    expect(contextBuilder.build).toHaveBeenCalledWith(
      expect.objectContaining({
        audience: "TEAMMATE",
        askedByKind: "TEAMMATE",
        askedByUserId: "user_teammate",
      }),
    );
  });

  it("runs a Core-written turn on its preset route without asking Jev", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "preset-turn",
      leaseToken: "preset-lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "preset-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "preset-client",
      message: "New mail arrived. Please hire an agent for this.",
      source: "INGEST",
      presetRoute: {
        route: "DIRECT_RESPONSE",
        reason: "Inbox check: report what matters, change nothing.",
      },
    });
    expect(jevEvaluate).not.toHaveBeenCalled();
    const data = turnCreateMock.mock.calls[0]?.[0]?.data;
    expect(data?.route).toBe("DIRECT_RESPONSE");
    expect(data?.classifierModel).toBeNull();
    expect(data?.capabilityNames).not.toContain("hire_agent");
    // Core wrote this prompt from mail; no shell or web for it.
    expect(data?.capabilityNames).not.toContain("bash");
    expect(data?.capabilityNames).not.toContain("web_fetch");
  });

  it("gives a bot-written follow-up exactly the tools it was written with", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    chatRoomFindFirstMock.mockResolvedValue({ id: "room-owner" });
    turnCreateMock.mockResolvedValue({ id: "follow-turn", leaseToken: "l" });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "follow-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "follow-client",
      message: "Continue the Gmail CRM table from April 2024.",
      source: "SCHEDULE",
      presetRoute: {
        route: "DELEGATE_TASK",
        reason: "Follow-up",
        capabilities: ["search_inbox", "write_table_rows", "bash"],
        sandbox: true,
      },
    });
    const data = turnCreateMock.mock.calls[0]?.[0]?.data;
    expect([...data.capabilityNames].sort()).toEqual([
      "bash",
      "read_skill",
      "search_inbox",
      "write_table_rows",
    ]);
    // Only a person waiting in chat gets the hour.
    expect(data.deadlineAt.getTime() - Date.now()).toBeLessThanOrEqual(
      15 * 60 * 1_000,
    );
  });

  it("gives owner-authored custom SCHEDULE and ADMIN_RETRY turns a 30-minute deadline anchored to createdAt with persisted budgetClass and pinned ownerSchedule, while ignoring ownerSchedule on EVENT", async () => {
    const scheduleId = "01960000-0000-7000-8000-000000000777";
    const everyoneRoomId = "01960000-0000-7000-8000-000000000778";
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "owner-sched-turn",
      leaseToken: "l",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "owner-sched-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    const plane = new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    );

    const ownerSchedule = {
      scheduleId,
      allowedRoomIds: [everyoneRoomId],
    };
    await plane.startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "schedule:owner-custom:1",
      message: "Fetch merged PRs, create SVG, and post to #Everyone.",
      source: "SCHEDULE",
      ownerSchedule,
      presetRoute: {
        route: "DELEGATE_TASK",
        reason: "Owner custom schedule",
        capabilities: ["web_fetch", "upload_file", "post_chat"],
      },
    });
    const schedData = turnCreateMock.mock.calls[0]?.[0]?.data;
    expect(schedData.deadlineAt.getTime() - schedData.createdAt.getTime()).toBe(
      30 * 60 * 1_000,
    );
    expect(schedData.classification).toMatchObject({
      budgetClass: "owner_schedule",
      ownerSchedule,
    });

    turnCreateMock.mockClear();
    await plane.startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "admin-retry:01960000-0000-7000-8000-000000000779:op-1",
      message: "Fetch merged PRs, create SVG, and post to #Everyone.",
      source: "ADMIN_RETRY",
      ownerSchedule,
      presetRoute: {
        route: "DELEGATE_TASK",
        reason: "Retry owner custom schedule",
        capabilities: ["web_fetch", "upload_file", "post_chat"],
      },
    });
    const retryData = turnCreateMock.mock.calls[0]?.[0]?.data;
    expect(retryData.deadlineAt.getTime() - retryData.createdAt.getTime()).toBe(
      30 * 60 * 1_000,
    );
    expect(retryData.classification).toMatchObject({
      budgetClass: "owner_schedule",
      ownerSchedule,
    });

    turnCreateMock.mockClear();
    await plane.startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "event:ignores-owner-schedule-flag",
      message: "Background event.",
      source: "EVENT",
      ownerSchedule,
      presetRoute: {
        route: "DIRECT_RESPONSE",
        reason: "Event",
      },
    });
    const eventData = turnCreateMock.mock.calls[0]?.[0]?.data;
    expect(eventData.deadlineAt.getTime() - eventData.createdAt.getTime()).toBe(
      15 * 60 * 1_000,
    );
    expect(eventData.classification).toMatchObject({ budgetClass: "default" });
    expect(eventData.classification).not.toHaveProperty("ownerSchedule");
  });

  it("aligns scheduleRetryInput (RETRY_SCHEDULE_RUN) and failedRetryInput (RETRY_LAST_FAILED) on verified ownerSchedule policy and live revocation", async () => {
    const { failedRetryInput, scheduleRetryInput } = await import(
      "./soko-bot-admin-retry.service"
    );
    const scheduleId = "01960000-0000-7000-8000-000000000881";
    const roomId = "01960000-0000-7000-8000-000000000882";
    const failedTurnId = "01960000-0000-7000-8000-000000000883";
    const bot = adminBot();
    const authority = {
      version: 1,
      grantId: "grant-retry-1",
      origin: "owner_ui",
      sokoBotId: bot.id,
      workspaceId: "workspace_1",
      ownerUserId: "user_1",
      rootTurnId: null,
      scheduleId,
      targetScope: { kind: "workspace" },
      scope: "owner_writes",
      socialMode: "draft_only",
      stopRule: { mode: "never" },
    };
    const schedule = {
      id: scheduleId,
      sokoBotId: bot.id,
      workspaceId: "workspace_1",
      name: "Evening roundup",
      prompt: "Post the PR roundup to #Everyone.",
      systemKey: null,
      requestedByUserId: "user_1",
      enabled: true,
      runOnce: false,
      lastRunAt: null,
      capabilityNames: ["web_fetch", "upload_file", "post_chat"],
      authority,
      sokoBot: { userId: "user_1" },
    };
    const pinnedPolicy = { scheduleId, allowedRoomIds: [roomId] };
    const failedTurn = {
      id: failedTurnId,
      network: "mainnet",
      preprodGeneration: null,
      sokoBotId: bot.id,
      workspaceId: "workspace_1",
      requestedByUserId: "user_1",
      askedByUserId: null,
      source: "SCHEDULE",
      route: "DELEGATE_TASK",
      clientTurnId: `schedule:${scheduleId}:2026-11-29T18:00:00.000Z`,
      userMessage: "Post the PR roundup to #Everyone.",
      capabilityNames: ["web_fetch", "upload_file", "post_chat"],
      chainDepth: 0,
      parentTurnId: null,
      chatMentionId: null,
      chatResponseMessageId: null,
      classifierVersion: "preset",
      classification: {
        budgetClass: "owner_schedule",
        ownerSchedule: pinnedPolicy,
      },
    };

    // 1. Both RETRY_SCHEDULE_RUN and RETRY_LAST_FAILED carry the exact pinned ownerSchedule policy.
    turnFindUniqueMock.mockResolvedValue(null);
    scheduleRunFindFirstMock.mockResolvedValue({
      id: "run_1",
      scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
      prompt: failedTurn.userMessage,
      schedule,
      turn: failedTurn,
    });
    scheduleFindFirstMock.mockResolvedValue(schedule);

    const byRun = await scheduleRetryInput(
      bot as never,
      {
        id: "run_1",
        scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
        prompt: failedTurn.userMessage,
        schedule,
        turn: failedTurn,
      } as never,
      null,
    );
    const byFailed = await failedRetryInput(
      bot as never,
      failedTurn as never,
      `admin-retry:${failedTurnId}:op-1`,
    );
    expect(byRun).toMatchObject({ ownerSchedule: pinnedPolicy });
    expect(byFailed.ownerSchedule).toEqual(pinnedPolicy);

    // 2. Live-disabled schedule drops ownerSchedule on BOTH retry paths.
    const disabledSchedule = { ...schedule, enabled: false, runOnce: false };
    scheduleRunFindFirstMock.mockResolvedValue({
      id: "run_1",
      scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
      prompt: failedTurn.userMessage,
      schedule: disabledSchedule,
      turn: failedTurn,
    });
    scheduleFindFirstMock.mockResolvedValue(disabledSchedule);

    const byRunRevoked = await scheduleRetryInput(
      bot as never,
      {
        id: "run_1",
        scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
        prompt: failedTurn.userMessage,
        schedule: disabledSchedule,
        turn: failedTurn,
      } as never,
      null,
    );
    const byFailedRevoked = await failedRetryInput(
      bot as never,
      failedTurn as never,
      `admin-retry:${failedTurnId}:op-2`,
    );
    expect(byRunRevoked).not.toHaveProperty("ownerSchedule");
    expect(byFailedRevoked).not.toHaveProperty("ownerSchedule");

    // 3. Historical run with missing `run.prompt` and no turn must NOT inherit
    //    rooms from a later live edit to `schedule.prompt`, whereas a saved
    //    `run.turn.userMessage` recovers the original room instead of the edit.
    const financeRoomId = "01960000-0000-7000-8000-000000000033";
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    chatRoomFindManyMock.mockResolvedValue([
      {
        id: roomId,
        name: "Everyone",
        slug: "everyone",
        kind: "channel",
        discoverability: "public",
        sokoBotMembers: [{ sokoBotId: bot.id }],
      },
      {
        id: financeRoomId,
        name: "Finance",
        slug: "finance",
        kind: "channel",
        discoverability: "private",
        sokoBotMembers: [{ sokoBotId: bot.id }],
      },
    ]);
    try {
      const editedLaterSchedule = {
        ...schedule,
        prompt: "Later owner edit: post roundup to #Finance.",
      };
      const historicalNoPrompt = await scheduleRetryInput(
        bot as never,
        {
          id: "run_hist_1",
          scheduledFor: new Date("2026-11-28T18:00:00.000Z"),
          prompt: null,
          schedule: editedLaterSchedule,
          turn: null,
        } as never,
        null,
      );
      expect(historicalNoPrompt).toMatchObject({
        ownerSchedule: {
          scheduleId: scheduleId,
          allowedRoomIds: [],
        },
      });
      const historicalWithTurnMessage = await scheduleRetryInput(
        bot as never,
        {
          id: "run_hist_2",
          scheduledFor: new Date("2026-11-28T18:00:00.000Z"),
          prompt: null,
          schedule: editedLaterSchedule,
          turn: {
            ...failedTurn,
            classification: {},
            userMessage: "Post today's roundup to #Everyone.",
          },
        } as never,
        null,
      );
      expect(historicalWithTurnMessage).toMatchObject({
        message: "Post today's roundup to #Everyone.",
        ownerSchedule: {
          scheduleId: scheduleId,
          allowedRoomIds: [roomId],
        },
      });

      // 4. Recorded negative decision (`budgetClass: "default"` without
      //    `ownerSchedule`) on a failed turn MUST NOT be promoted after a later
      //    owner edit (Codex #5).
      const negativeFailedTurn = {
        ...failedTurn,
        classification: { budgetClass: "default" },
      };
      scheduleRunFindFirstMock.mockResolvedValue({
        id: "run_neg_1",
        scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
        createdAt: new Date("2026-11-29T18:00:00.000Z"),
        prompt: negativeFailedTurn.userMessage,
        schedule,
        turn: negativeFailedTurn,
      });
      scheduleFindFirstMock.mockResolvedValue(schedule);
      const negByRun = await scheduleRetryInput(
        bot as never,
        {
          id: "run_neg_1",
          scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
          createdAt: new Date("2026-11-29T18:00:00.000Z"),
          prompt: negativeFailedTurn.userMessage,
          schedule,
          turn: negativeFailedTurn,
        } as never,
        null,
      );
      const negByFailed = await failedRetryInput(
        bot as never,
        negativeFailedTurn as never,
        `admin-retry:${failedTurnId}:op-neg`,
      );
      expect(negByRun).not.toHaveProperty("ownerSchedule");
      expect(negByFailed).not.toHaveProperty("ownerSchedule");

      // 5. Unstarted historical run (`turn: null`) created BEFORE the live
      //    schedule's `authority.issuedAt` stays non-owner (Codex #5).
      const restoredLaterSchedule = {
        ...schedule,
        authority: {
          ...authority,
          issuedAt: "2026-11-29T12:00:00.000Z",
        },
      };
      const olderUnstarted = await scheduleRetryInput(
        bot as never,
        {
          id: "run_old_unstarted",
          scheduledFor: new Date("2026-11-28T18:00:00.000Z"),
          createdAt: new Date("2026-11-28T18:00:00.000Z"),
          prompt: "Post today's roundup to #Everyone.",
          schedule: restoredLaterSchedule,
          turn: null,
        } as never,
        null,
      );
      expect(olderUnstarted).not.toHaveProperty("ownerSchedule");

      // 6. RETRY_SCHEDULE_RUN intersects the original turn's capabilities with
      //    the current schedule & grant so a formerly read-only turn never gains
      //    write tools after an owner edit, and falls back strictly to read-only
      //    when the original turn's capability list is unavailable (turn: null).
      const widenedSchedule = {
        ...schedule,
        capabilityNames: [
          "list_social_posts",
          "read_table",
          "write_table_rows",
          "post_chat",
          "create_social_post",
        ],
      };
      const readOnlyRetry = await scheduleRetryInput(
        bot as never,
        {
          id: "run_readonly_orig",
          scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
          createdAt: new Date("2026-11-29T18:00:00.000Z"),
          prompt: "Read table and summarize.",
          schedule: widenedSchedule,
          turn: {
            id: "turn_readonly_orig",
            source: "SCHEDULE",
            clientTurnId: `schedule:${scheduleId}:2026-11-29T18:00:00.000Z`,
            route: "DELEGATE_TASK",
            capabilityNames: ["read_table", "list_social_posts"],
            classification: { budgetClass: "default" },
            classifierVersion: "jev-v1",
            userMessage: "Read table and summarize.",
            status: "FAILED",
            network: "mainnet",
            preprodGeneration: null,
          },
        } as never,
        null,
      );
      expect(readOnlyRetry.presetRoute?.capabilities).toEqual([
        "read_table",
        "list_social_posts",
      ]);
      expect(readOnlyRetry.presetRoute).toMatchObject({ sandbox: false });

      const missingTurnRetry = await scheduleRetryInput(
        bot as never,
        {
          id: "run_no_turn",
          scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
          createdAt: new Date("2026-11-29T18:00:00.000Z"),
          prompt: "Post today's roundup to #Everyone.",
          schedule: widenedSchedule,
          turn: null,
        } as never,
        null,
      );
      expect(missingTurnRetry.presetRoute?.capabilities).toEqual([
        "list_social_posts",
        "read_table",
      ]);
      expect(missingTurnRetry.presetRoute).toMatchObject({ sandbox: false });

      const emptyTurnCapsRetry = await scheduleRetryInput(
        bot as never,
        {
          id: "run_empty_caps",
          scheduledFor: new Date("2026-11-29T18:00:00.000Z"),
          createdAt: new Date("2026-11-29T18:00:00.000Z"),
          prompt: "Plain summary.",
          schedule: widenedSchedule,
          turn: {
            id: "turn_empty_caps",
            source: "SCHEDULE",
            clientTurnId: `schedule:${scheduleId}:2026-11-29T18:00:00.000Z`,
            route: "DELEGATE_TASK",
            capabilityNames: [],
            classification: { budgetClass: "default" },
            classifierVersion: "jev-v1",
            userMessage: "Plain summary.",
            status: "FAILED",
            network: "mainnet",
            preprodGeneration: null,
          },
        } as never,
        null,
      );
      expect(emptyTurnCapsRetry.presetRoute?.capabilities).toEqual([]);
      expect(emptyTurnCapsRetry.presetRoute).toMatchObject({ sandbox: false });
    } finally {
      chatRoomFindManyMock.mockResolvedValue([]);
      workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    }
  });

  it("gives a step a person pressed a button for the hour a person gets", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    chatRoomFindFirstMock.mockResolvedValue({ id: "room-owner" });
    turnCreateMock.mockResolvedValue({ id: "research-turn", leaseToken: "l" });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "research-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "cmo:onboarding:research",
      message: "Research the business.",
      source: "EVENT",
      presetRoute: { route: "DIRECT_RESPONSE", reason: "CMO research" },
      personStarted: true,
    });
    const data = turnCreateMock.mock.calls[0]?.[0]?.data;
    expect(data.deadlineAt.getTime() - Date.now()).toBeGreaterThan(
      55 * 60 * 1_000,
    );
  });

  it("does not block personStarted EVENT turns on proactive daily limits or proactive pause", async () => {
    const maxedBot = {
      ...adminBot(),
      proactivePaused: true,
      proactiveDailyLimit: 5,
    };
    botFindFirstMock.mockResolvedValue(maxedBot);
    botFindUniqueMock.mockResolvedValue(maxedBot);
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    // Simulate a bot that already exceeded proactiveDailyLimit today.
    turnCountMock.mockResolvedValue(99);
    turnCreateMock.mockResolvedValue({ id: "strategy-turn", leaseToken: "l" });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "strategy-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    const started = await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "cmo-strategy:bot_1:1",
      message: "Write a fresh marketing strategy.",
      source: "EVENT",
      presetRoute: { route: "MANAGE_WORK", writeScope: "WORK", reason: "CMO" },
      personStarted: true,
    });
    expect(started.turnId).toBe("strategy-turn");
  });

  it("starts a background run beside a busy chat without taking its session", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    // The chat is mid-turn: a foreground start would be refused.
    turnFindFirstMock.mockResolvedValue({ id: "chat-turn" });
    turnCountMock.mockResolvedValue(0);
    turnCreateMock.mockResolvedValue({ id: "run-turn", leaseToken: "l" });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "run-session",
      runtimeVersion: "test",
      acceptedAt: new Date().toISOString(),
    });
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await new SokoBotControlPlane(
      runtime,
      builder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "background:parent:key",
      message: "Background run: Gmail CRM",
      presetRoute: {
        route: "DELEGATE_TASK",
        reason: "Background run",
        capabilities: ["search_inbox", "write_table_rows"],
      },
      background: {
        parentTurnId: "parent",
        title: "Gmail CRM",
        destinationRoomId: "room-owner",
      },
    });
    const data = turnCreateMock.mock.calls[0]?.[0]?.data;
    expect(data).toMatchObject({
      parentTurnId: "parent",
      backgroundTitle: "Gmail CRM",
      destinationRoomId: "room-owner",
    });
    expect(data).not.toHaveProperty("chatMentionId");
    expect(data).not.toHaveProperty("chatResponseMessageId");
    expect(data.deadlineAt.getTime() - Date.now()).toBeGreaterThan(
      5 * 60 * 60 * 1_000,
    );
    for (const [call] of botUpdateManyMock.mock.calls) {
      expect(call.data).not.toHaveProperty("eveSessionId");
      expect(call.data).not.toHaveProperty("status");
    }
  });

  it("refuses a fourth background run", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCountMock.mockResolvedValue(3);
    const runtime = runtimeWithReset(vi.fn());
    const builder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;
    await expect(
      new SokoBotControlPlane(
        runtime,
        builder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "background:parent:other",
        message: "Background run: more",
        presetRoute: {
          route: "DELEGATE_TASK",
          reason: "Background run",
          capabilities: ["search_inbox"],
        },
        background: {
          parentTurnId: "parent",
          title: "more",
          destinationRoomId: "room-owner",
        },
      }),
    ).rejects.toThrow(/background runs are already working/);
    expect(turnCreateMock).not.toHaveBeenCalled();
  });

  it("opens the owner's chat for a proactive turn when there is none", async () => {
    // Bots whose owner never opened their chat dead-lettered every stand-up,
    // wrap and inbox check with "no destination", and looked dead for days.
    jevEvaluate.mockResolvedValue(jevRoute("DIRECT_RESPONSE"));
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    chatRoomFindFirstMock.mockResolvedValue(null);
    openOwnerRoomMock.mockResolvedValue({ id: "room-new" });
    turnCreateMock.mockResolvedValue({ id: "turn_sched", leaseToken: "l" });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session_sched",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });

    await new SokoBotControlPlane(
      runtime,
      {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-first-standup",
      message: "Daily stand-up.",
      source: "SCHEDULE",
    });

    expect(openOwnerRoomMock).toHaveBeenCalledTimes(1);
    expect(turnCreateMock).toHaveBeenCalled();
  });

  it.each([
    ["SCHEDULE", 1],
    ["CHAT", 0],
  ] as const)(
    "tells the owner a %s turn stopped for credits only when nobody is watching",
    async (source, notices) => {
      botFindFirstMock.mockResolvedValue(adminBot());
      botFindUniqueMock.mockResolvedValue(adminBot());
      turnFindUniqueMock.mockResolvedValue(null);
      const { SokoBotBillingAccessError } = await import(
        "@/services/soko-bot-billing.service"
      );
      requireFundingMock.mockRejectedValueOnce(
        new SokoBotBillingAccessError("Insufficient organization credits"),
      );

      await expect(
        new SokoBotControlPlane(
          runtimeWithReset(vi.fn()),
          {
            build: vi.fn().mockResolvedValue(builtContext()),
          } as ContextPacketBuilder,
          new JevTurnClassifier(),
        ).startTurn({
          network: "mainnet",
          userId: "user_1",
          workspaceId: "workspace_1",
          clientTurnId: `client-turn-out-of-credits-${source}`,
          message: "Daily stand-up.",
          source,
        }),
      ).rejects.toThrow("Insufficient organization credits");
      expect(notifyOutOfCreditsMock).toHaveBeenCalledTimes(notices);
      expect(turnCreateMock).not.toHaveBeenCalled();
    },
  );

  // Astra, PR 2 round 3 (3, 5): Mainnet's wallet check stays origin/main's,
  // so its refusal reaches the caller on the same microtask as there.
  it.each([
    ["CHAT", 1],
    ["SCHEDULE", 3],
  ] as const)(
    "settles a Mainnet %s start's credits refusal on origin/main's microtask",
    async (source, ticksBefore) => {
      botFindFirstMock.mockResolvedValue(adminBot());
      botFindUniqueMock.mockResolvedValue(adminBot());
      turnFindUniqueMock.mockResolvedValue(null);
      const { SokoBotBillingAccessError } = await import(
        "@/services/soko-bot-billing.service"
      );
      let refuse!: (error: unknown) => void;
      let checking!: () => void;
      const inFunding = new Promise<void>((resolve) => {
        checking = resolve;
      });
      requireFundingMock.mockImplementationOnce(() => {
        checking();
        return new Promise((_, reject) => {
          refuse = reject;
        });
      });
      const trace: string[] = [];
      const started = new SokoBotControlPlane(
        runtimeWithReset(vi.fn()),
        {
          build: vi.fn().mockResolvedValue(builtContext()),
        } as ContextPacketBuilder,
        new JevTurnClassifier(),
      )
        .startTurn({
          network: "mainnet",
          userId: "user_1",
          workspaceId: "workspace_1",
          clientTurnId: `client-turn-credit-ticks-${source}`,
          message: "Daily stand-up.",
          source,
        })
        .catch(() => {
          trace.push("caller settled");
        });
      await inFunding;
      refuse(
        new SokoBotBillingAccessError("Insufficient organization credits"),
      );
      const tick = (n: number) => {
        trace.push(`tick ${n}`);
        if (n < 5) queueMicrotask(() => tick(n + 1));
      };
      queueMicrotask(() => tick(1));
      await started;
      await new Promise((resolve) => setImmediate(resolve));
      expect(trace.indexOf("caller settled")).toBe(ticksBefore);
    },
  );

  it("keeps an archived owner chat suppressed instead of opening another", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    // No live room, but an archived one exists.
    chatRoomFindFirstMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "room-archived" });

    await expect(
      new SokoBotControlPlane(
        runtimeWithReset(vi.fn()),
        {
          build: vi.fn().mockResolvedValue(builtContext()),
        } as ContextPacketBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "client-turn-archived",
        message: "Daily stand-up.",
        source: "SCHEDULE",
      }),
    ).rejects.toThrow("No authorized destination");
    expect(openOwnerRoomMock).not.toHaveBeenCalled();
  });

  it("grants a self-started turn the same spend it grants the owner", async () => {
    jevEvaluate.mockResolvedValue(jevRoute("HIRE_AGENT"));
    // Withholding only `hire_agent` from scheduled turns read as a spend limit
    // and was not one: assigning a Task to a Coworker bills the owner just as
    // a hire does, and was never withheld. The cap and the prompt are the
    // brakes, not a half-closed door.
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "turn_scheduled",
      leaseToken: "turn_lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session_scheduled",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await new SokoBotControlPlane(
      runtime,
      contextBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-scheduled",
      // Routes deterministically to HIRE_AGENT, the one ceiling that carries
      // `hire_agent` — otherwise the assertion below passes either way.
      message: "Hire a marketplace agent to produce the competitor teardown.",
      source: "SCHEDULE",
    });

    const granted = turnCreateMock.mock.calls[0]?.[0]?.data
      ?.capabilityNames as string[];
    expect(turnCreateMock.mock.calls[0]?.[0]?.data?.route).toBe("HIRE_AGENT");
    expect(granted).toContain("hire_agent");
    expect(granted).toEqual([
      ...SOKO_BOT_ROUTE_CAPABILITIES.HIRE_AGENT.filter(
        (capability) =>
          !isSokoBotNewsletterCapability(capability) &&
          !isSokoBotAnnouncementCapability(capability) &&
          // The default v42 predates the opt-in edited video tool.
          capability !== "generate_edited_video" &&
          // v40 replaces legacy chat tools with send_message + list_recipients.
          capability !== "post_chat" &&
          capability !== "open_direct_chat" &&
          capability !== "ask_coworker",
      ),
      "read_skill",
    ]);
  });

  it("refuses a bot-asked turn while the owner has paused unprompted work", async () => {
    // Counting these turns without enforcing would leave a setting the owner
    // can see doing nothing to the turn it is meant to stop.
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    botFindUniqueOrThrowMock.mockResolvedValue({
      userId: "user_1",
      proactivePaused: true,
      proactiveDailyLimit: 20,
      ingestTimezone: "Europe/Berlin",
    });
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotControlPlane(
        runtimeWithReset(vi.fn()),
        {
          build: vi.fn().mockResolvedValue(builtContext()),
        } as ContextPacketBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "client-turn-bot-asked",
        message: "Any update on the launch?",
        chat: {
          mentionId: "mention_2",
          responseMessageId: "message_2",
          askedByUserId: "user_other",
          askedByBot: true,
          chainDepth: 1,
        },
      }),
    ).rejects.toThrow(/paused unprompted work/i);

    expect(turnCreateMock).not.toHaveBeenCalled();
  });

  it("grants another assistant asking a personal bot only the guest tools", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    botFindUniqueOrThrowMock.mockResolvedValue({
      userId: "user_1",
      proactivePaused: false,
      proactiveDailyLimit: 20,
      ingestTimezone: "Europe/Berlin",
    });
    turnCountMock.mockResolvedValue(0);
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "turn_bot_asked",
      leaseToken: "turn_lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session_bot_asked",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });

    await new SokoBotControlPlane(
      runtime,
      {
        build: vi.fn().mockResolvedValue(builtContext()),
      } as ContextPacketBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-bot-asked-2",
      message: "Any update on the launch?",
      chat: {
        mentionId: "mention_3",
        responseMessageId: "message_3",
        askedByUserId: "user_other",
        askedByBot: true,
        chainDepth: 1,
      },
    });

    const data = turnCreateMock.mock.calls[0]?.[0]?.data;
    // Another assistant asking a personal bot is a guest, as a teammate is.
    expect(data?.capabilityNames).toEqual([
      "list_calendar_events",
      "refresh_context",
      "read_skill",
    ]);
    expect(data?.chainDepth).toBe(1);
  });

  it("grants the owner their route ceiling and a full packet", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "turn_owner",
      leaseToken: "turn_lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session_owner",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await new SokoBotControlPlane(
      runtime,
      contextBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "client-turn-owner",
      message: "What did Jane email yesterday?",
      chat: {
        mentionId: "mention_1",
        responseMessageId: "message_1",
        askedByUserId: "user_1",
      },
    });

    const granted = turnCreateMock.mock.calls[0]?.[0]?.data
      ?.capabilityNames as string[];
    expect(granted).toContain("search_inbox");
    expect(contextBuilder.build).toHaveBeenCalledWith(
      expect.objectContaining({ audience: "OWNER" }),
    );
  });

  it("binds a claimed schedule run in the transaction reserving its turn", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "turn_scheduled",
      leaseToken: "turn_lease",
    });
    const runtime = runtimeWithReset(vi.fn());
    const createSession = vi
      .fn<SokoBotRuntime["createSession"]>()
      .mockResolvedValue({
        sessionId: "session_scheduled",
        runtimeVersion: "eve-test",
        acceptedAt: "2026-08-18T12:00:00.000Z",
      });
    runtime.createSession = createSession;
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await new SokoBotControlPlane(
      runtime,
      contextBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "schedule:schedule_1:2026-08-18T12:00:00.000Z",
      message: "Review active work",
      source: "SCHEDULE",
      scheduleReservation: {
        runId: "run_1",
        attempt: 2,
        leaseToken: "run_lease_2",
      },
    });

    expect(scheduleRunUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: "run_1",
        status: "CLAIMED",
        attempt: 2,
        leaseToken: "run_lease_2",
        prompt: "Review active work",
        schedule: {
          sokoBotId: BOT_ID,
          requestedByUserId: "user_1",
          workspaceId: "workspace_1",
        },
        OR: [
          { turnId: "turn_scheduled" },
          {
            turnId: null,
            schedule: { OR: [{ enabled: true }, { runOnce: true }] },
          },
        ],
      },
      data: { turnId: "turn_scheduled" },
    });
    expect(scheduleRunUpdateManyMock.mock.invocationCallOrder[0]).toBeLessThan(
      createSession.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("matches prompt: null when scheduleReservation carries expectedPrompt: null for a legacy pending run", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "turn_legacy_null_prompt",
      leaseToken: "turn_lease_legacy",
    });
    const createSession = vi
      .fn<SokoBotRuntime["createSession"]>()
      .mockResolvedValue({
        sessionId: "session_legacy",
        runtimeVersion: "eve-test",
        acceptedAt: "2026-08-18T12:00:00.000Z",
      });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = createSession;
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await new SokoBotControlPlane(
      runtime,
      contextBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "schedule:schedule_1:2026-08-18T12:00:00.000Z",
      message: "Live schedule prompt used for execution",
      source: "SCHEDULE",
      scheduleReservation: {
        runId: "run_legacy_null",
        attempt: 2,
        leaseToken: "run_lease_legacy",
        expectedPrompt: null,
      },
    });

    expect(scheduleRunUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "run_legacy_null",
          prompt: null,
        }),
        data: { turnId: "turn_legacy_null_prompt" },
      }),
    );
  });

  it("does not start Eve when the schedule reservation lease was replaced", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({ id: "turn_scheduled" });
    scheduleRunUpdateManyMock.mockResolvedValue({ count: 0 });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn();
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await expect(
      new SokoBotControlPlane(
        runtime,
        contextBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "schedule:schedule_1:2026-08-18T12:00:00.000Z",
        message: "Review active work",
        source: "SCHEDULE",
        scheduleReservation: {
          runId: "run_1",
          attempt: 2,
          leaseToken: "replaced_lease",
        },
      }),
    ).rejects.toThrow("schedule occurrence lease was replaced");
    expect(runtime.createSession).not.toHaveBeenCalled();
  });

  it("atomically replaces a terminal schedule run link before admin retry runtime start", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({
      id: "turn_admin_retry",
      leaseToken: "turn_retry_lease",
    });
    const createSession = vi
      .fn<SokoBotRuntime["createSession"]>()
      .mockResolvedValue({
        sessionId: "session_admin_retry",
        runtimeVersion: "eve-test",
        acceptedAt: "2026-08-18T12:00:00.000Z",
      });
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = createSession;
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await new SokoBotControlPlane(
      runtime,
      contextBuilder,
      new JevTurnClassifier(),
    ).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "admin-schedule-retry:run_1:operation_1",
      message: "Original occurrence prompt",
      source: "ADMIN_RETRY",
      adminScheduleReservation: {
        kind: "TERMINAL",
        runId: "run_1",
        expectedStatus: "FAILED",
        expectedAttempt: 2,
        previousTurnId: "turn_original",
        expectedPrompt: "Original occurrence prompt",
      },
    });

    expect(scheduleRunUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: "run_1",
        status: "FAILED",
        attempt: 2,
        turnId: "turn_original",
        prompt: "Original occurrence prompt",
        schedule: {
          sokoBotId: BOT_ID,
          requestedByUserId: "user_1",
          workspaceId: "workspace_1",
        },
      },
      data: {
        status: "RUNNING",
        attempt: { increment: 1 },
        turnId: "turn_admin_retry",
        prompt: "Original occurrence prompt",
        completedAt: null,
        errorKind: null,
        errorDetail: null,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    expect(scheduleRunUpdateManyMock.mock.invocationCallOrder[0]).toBeLessThan(
      createSession.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("rejects a competing admin retry that loses terminal run CAS before runtime start", async () => {
    botFindFirstMock.mockResolvedValue(adminBot());
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue(null);
    turnCreateMock.mockResolvedValue({ id: "turn_loser" });
    scheduleRunUpdateManyMock.mockResolvedValue({ count: 0 });
    const runtime = runtimeWithReset(vi.fn());
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(builtContext()),
    } as ContextPacketBuilder;

    await expect(
      new SokoBotControlPlane(
        runtime,
        contextBuilder,
        new JevTurnClassifier(),
      ).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "admin-schedule-retry:run_1:loser",
        message: "Original occurrence prompt",
        source: "ADMIN_RETRY",
        adminScheduleReservation: {
          kind: "TERMINAL",
          runId: "run_1",
          expectedStatus: "DEAD_LETTER",
          expectedAttempt: 3,
          previousTurnId: "turn_original",
          expectedPrompt: "Original occurrence prompt",
        },
      }),
    ).rejects.toThrow("schedule retry was replaced");

    expect(runtime.createSession).not.toHaveBeenCalled();
  });

  it("accepts an exact bound admin retry replay without reopening a terminal run", async () => {
    const runtime = runtimeWithReset(vi.fn());
    botFindFirstMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue({
      id: "turn_admin_retry",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      source: "ADMIN_RETRY",
      userMessage: "Original occurrence prompt",
      eveSessionId: "session_admin_retry",
      status: "COMPLETED",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: null,
      leaseToken: null,
    });
    scheduleRunFindUniqueMock.mockResolvedValue({
      id: "run_1",
      turnId: "turn_admin_retry",
      status: "COMPLETED",
      attempt: 3,
      prompt: "Original occurrence prompt",
      schedule: {
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        workspaceId: "workspace_1",
        sokoBot: { userId: "user_1" },
      },
    });

    const result = await new SokoBotControlPlane(runtime).startTurn({
      network: "mainnet",
      userId: "user_1",
      workspaceId: "workspace_1",
      clientTurnId: "admin-schedule-retry:run_1:operation_1",
      message: "Original occurrence prompt",
      source: "ADMIN_RETRY",
      adminScheduleReservation: {
        kind: "BOUND_REPLAY",
        runId: "run_1",
        boundTurnId: "turn_admin_retry",
        attempt: 3,
      },
    });

    expect(result).toMatchObject({
      turnId: "turn_admin_retry",
      status: "COMPLETED",
      duplicate: true,
    });
    expect(scheduleRunUpdateManyMock).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
  });

  it("lease-claims and replays a durable STARTING turn after process loss", async () => {
    const turn = {
      id: "turn_abandoned",
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      workspaceId: "workspace_1",
      source: "CHAT",
      userMessage: "Delegate the launch brief",
      eveSessionId: null,
      status: "STARTING",
      route: "DELEGATE_TASK",
      capabilityNames: ["create_task"],
      errorKind: null,
      leaseToken: "lease_from_dead_process",
      deadlineAt: new Date("2099-08-18T12:00:00.000Z"),
      sokoBot: adminBot({ status: "RUNNING" }),
    };
    turnFindFirstMock.mockResolvedValue(turn);
    botFindUniqueOrThrowMock.mockResolvedValue(turn.sokoBot);
    contextSnapshotFindUniqueMock.mockResolvedValue({
      id: "snapshot_1",
      packet: builtContext().packet,
    });
    memoryFindFirstMock.mockResolvedValue(null);
    const runtime = runtimeWithReset(vi.fn());
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session_recovered",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });

    const result = await new SokoBotControlPlane(runtime).recoverStartingTurn(
      turn.id,
    );

    expect(turnUpdateManyMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          id: turn.id,
          status: "STARTING",
          eveSessionId: null,
          leaseToken: "lease_from_dead_process",
        }),
        data: expect.objectContaining({
          leaseToken: expect.not.stringMatching("lease_from_dead_process"),
          errorKind: "runtime_start_ambiguous",
          reconcilerHeartbeatAt: expect.any(Date),
        }),
      }),
    );
    expect(runtime.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        turnId: turn.id,
        sessionId: null,
        message: "Delegate the launch brief",
      }),
    );
    expect(result).toMatchObject({
      turnId: turn.id,
      sessionId: "session_recovered",
      status: "RUNNING",
      duplicate: true,
    });
  });

  it.each([
    ["legacy meeting", "meeting-prep", false],
    ["ordinary schedule", "standup", false],
    ["unavailable origin store", "unavailable", false],
    ["rebuilt meeting", "meeting-prep", true],
  ] as const)(
    "recovers a STARTING admin retry according to its stored origin: %s",
    async (_label, systemKey, rebuilt) => {
      const slot = new Date("2026-11-19T13:30:00.000Z");
      const originalId = "01960001-0001-7001-8001-000000000041";
      const middleId = "01960001-0001-7001-8001-000000000042";
      const turn = {
        id: "01960001-0001-7001-8001-000000000043",
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        workspaceId: "workspace_1",
        source: "ADMIN_RETRY",
        clientTurnId: `admin-retry:${middleId}:latest`,
        userMessage: rebuilt
          ? "Verified calendar evidence"
          : "Historical packet",
        eveSessionId: null,
        status: "STARTING",
        route: "DIRECT_RESPONSE",
        classifierVersion: "soko-bot-system-route-v1",
        classification: rebuilt
          ? { systemKey, meetingPrepSlot: slot.toISOString() }
          : { rationaleSummary: "Operator retry on the failed turn's route." },
        capabilityNames: rebuilt ? [] : ["search_inbox"],
        errorKind: null,
        leaseToken: "expired",
        deadlineAt: new Date("2099-08-18T12:00:00.000Z"),
        sokoBot: adminBot({ status: "RUNNING" }),
      };
      const parent = {
        ...turn,
        id: middleId,
        clientTurnId: `admin-retry:${originalId}:older`,
      };
      const original = {
        ...turn,
        id: originalId,
        source: "SCHEDULE",
        clientTurnId: `schedule:${BOT_ID}:${slot.toISOString()}`,
      };
      turnFindFirstMock.mockImplementation(async ({ where }) =>
        where.id === originalId
          ? original
          : where.id === middleId
            ? parent
            : turn,
      );
      scheduleRunFindFirstMock.mockResolvedValue({
        schedule: { systemKey },
        scheduledFor: slot,
      });
      if (systemKey === "unavailable")
        scheduleRunFindFirstMock.mockRejectedValueOnce(
          new Error("Temporary database error"),
        );
      turnFindUniqueMock.mockImplementation(async () => ({
        ...turn,
        leaseToken: turnUpdateManyMock.mock.calls[0]?.[0].data.leaseToken,
      }));
      botFindUniqueOrThrowMock.mockResolvedValue(turn.sokoBot);
      contextSnapshotFindUniqueMock.mockResolvedValue({
        id: "snapshot",
        packet: builtContext().packet,
      });
      const runtime = runtimeWithReset(vi.fn());
      runtime.createSession = vi.fn().mockResolvedValue({
        sessionId: "recovered",
        runtimeVersion: "eve-test",
        acceptedAt: slot.toISOString(),
      });
      const recovery = new SokoBotControlPlane(runtime).recoverStartingTurn(
        turn.id,
      );
      if (systemKey === "unavailable") {
        await expect(recovery).rejects.toThrow(
          "verify the original occurrence",
        );
        expect(runtime.createSession).not.toHaveBeenCalled();
        expect(turnUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              leaseExpiresAt: null,
              errorKind: "runtime_start_ambiguous",
            }),
          }),
        );
        return;
      }
      if (systemKey === "meeting-prep" && !rebuilt) {
        await expect(recovery).rejects.toThrow("rebuild meeting evidence");
        expect(runtime.createSession).not.toHaveBeenCalled();
        expect(turnUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: "FAILED" }),
          }),
        );
        return;
      }
      await expect(recovery).resolves.toMatchObject({ status: "RUNNING" });
      expect(runtime.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ message: turn.userMessage }),
      );
    },
  );

  it("rolls back replay acknowledgement when administrator pause wins", async () => {
    botFindFirstMock.mockResolvedValue(adminBot({ status: "RUNNING" }));
    const released = {
      id: "turn_existing",
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      workspaceId: "workspace_1",
      source: "CHAT",
      userMessage: "Hello",
      eveSessionId: null,
      status: "STARTING",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: "runtime_start_ambiguous",
      leaseToken: "lease_1",
      deadlineAt: new Date("2099-08-18T12:00:00.000Z"),
    };
    turnFindUniqueMock
      .mockResolvedValueOnce(released)
      .mockImplementation(async () => ({
        ...released,
        leaseToken: turnUpdateManyMock.mock.calls[0]?.[0].data.leaseToken,
      }));
    turnFindFirstMock.mockResolvedValue(released);
    botFindUniqueOrThrowMock.mockResolvedValue(adminBot({ status: "RUNNING" }));
    contextSnapshotFindUniqueMock.mockResolvedValue({
      id: "snapshot_1",
      packet: builtContext().packet,
    });
    memoryFindFirstMock.mockResolvedValue(null);
    botUpdateManyMock.mockResolvedValueOnce({ count: 0 });
    turnUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const resetSession = vi.fn<SokoBotRuntime["resetSession"]>();
    const runtime = runtimeWithReset(resetSession);
    runtime.createSession = vi.fn().mockResolvedValue({
      sessionId: "session_accepted",
      runtimeVersion: "eve-test",
      acceptedAt: "2026-08-18T12:00:00.000Z",
    });

    await expect(
      new SokoBotControlPlane(runtime).startTurn({
        network: "mainnet",
        userId: "user_1",
        workspaceId: "workspace_1",
        clientTurnId: "client-turn-1",
        message: "Hello",
      }),
    ).rejects.toThrow("stopped before replay acknowledgement");

    expect(resetSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session_accepted" }),
    );
  });

  it("sets and clears durable pause only through admin actions", async () => {
    let state = adminBot();
    botFindUniqueMock.mockImplementation(async () => state);
    botUpdateMock.mockImplementation(async ({ data }) => {
      state = { ...state, ...data };
      return state;
    });
    turnFindFirstMock.mockResolvedValue(null);

    await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "PAUSE",
      reason: "Investigate unexpected activity",
      requestId: "request-pause",
    });

    expect(state.status).toBe("PAUSED");
    expect(state.adminPausedAt).toBeInstanceOf(Date);

    await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RESUME",
      reason: "Investigation complete",
      requestId: "request-resume",
    });

    expect(state.status).toBe("IDLE");
    expect(state.adminPausedAt).toBeNull();
  });

  it("linearizes pause state and cancellation intent in one locked transaction", async () => {
    const cancellationRequestedAt = new Date("2026-08-18T10:00:00.000Z");
    let state = adminBot({ status: "RUNNING" });
    botFindUniqueMock.mockImplementation(async () => state);
    botUpdateMock.mockImplementation(async ({ data }) => {
      state = { ...state, ...data };
      return state;
    });
    turnFindFirstMock.mockResolvedValue({
      id: "turn_1",
      status: "RUNNING",
      eveSessionId: "session_1",
      eveTurnId: "eve_turn_1",
      cancellationRequestedAt,
      requestedByUserId: "user_1",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
    });
    const cancelTurn = vi.fn<SokoBotRuntime["cancelTurn"]>();
    const runtime = runtimeWithReset(vi.fn());
    runtime.cancelTurn = cancelTurn;

    await new SokoBotControlPlane(runtime).performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "PAUSE",
      reason: "Stop work",
      operationId: "pause-operation-1",
    });

    expect(transactionQueryRawMock).toHaveBeenCalledOnce();
    expect(turnFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ sokoBotId: BOT_ID }),
      }),
    );
    expect(turnUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "turn_1" }),
        data: expect.objectContaining({ status: "CANCEL_REQUESTED" }),
      }),
    );
    expect(state).toMatchObject({ status: "PAUSED" });
    expect(state.adminPausedAt).toBeInstanceOf(Date);
    expect(cancelTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session_1",
        eveTurnId: "eve_turn_1",
      }),
    );
  });

  it("retries delivery for an already requested cancellation", async () => {
    turnFindFirstMock.mockResolvedValue({
      id: "turn_1",
      status: "CANCEL_REQUESTED",
      eveSessionId: "session_1",
      eveTurnId: "eve_turn_1",
      requestedByUserId: "user_1",
      source: "CHAT",
      chainDepth: 0,
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      sokoBot: { userId: "user_1", workspaceId: "workspace_1" },
    });
    turnUpdateManyMock.mockResolvedValue({ count: 0 });
    const cancelTurn = vi.fn<SokoBotRuntime["cancelTurn"]>();
    const runtime = runtimeWithReset(vi.fn());
    runtime.cancelTurn = cancelTurn;

    await new SokoBotControlPlane(runtime).cancelTurn("user_1", "turn_1");

    expect(cancelTurn).toHaveBeenCalledWith(
      expect.objectContaining({ eveTurnId: "eve_turn_1" }),
    );
  });

  it.each([
    {
      label: "another bot's background run",
      sokoBotId: "other_bot",
      parentTurnId: "parent_1",
      requestedByUserId: null,
    },
    {
      label: "its own top-level turn",
      sokoBotId: BOT_ID,
      parentTurnId: null,
      requestedByUserId: null,
    },
    {
      label: "a member's background run",
      sokoBotId: BOT_ID,
      parentTurnId: "parent_1",
      requestedByUserId: "member_1",
    },
  ])(
    "lets a bot acting for nobody stop only its own background runs, not $label",
    async ({ sokoBotId, parentTurnId, requestedByUserId }) => {
      turnFindFirstMock.mockResolvedValue({
        id: "turn_1",
        status: "RUNNING",
        eveSessionId: "session_1",
        eveTurnId: "eve_turn_1",
        requestedByUserId,
        parentTurnId,
        sokoBotId,
        workspaceId: "workspace_1",
        sokoBot: { userId: null, workspaceId: "workspace_1" },
      });
      const cancelTurn = vi.fn<SokoBotRuntime["cancelTurn"]>();
      const runtime = runtimeWithReset(vi.fn());
      runtime.cancelTurn = cancelTurn;

      await expect(
        new SokoBotControlPlane(runtime).cancelTurn(
          { sokoBotId: BOT_ID },
          "turn_1",
        ),
      ).rejects.toThrow("Active turn not found");
      expect(turnUpdateManyMock).not.toHaveBeenCalled();
      expect(cancelTurn).not.toHaveBeenCalled();
    },
  );

  it("lets a bot acting for nobody stop its own background run nobody asked for", async () => {
    turnFindFirstMock.mockResolvedValue({
      id: "turn_1",
      status: "RUNNING",
      eveSessionId: "session_1",
      eveTurnId: "eve_turn_1",
      requestedByUserId: null,
      parentTurnId: "parent_1",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      sokoBot: { userId: null, workspaceId: "workspace_1" },
    });
    turnUpdateManyMock.mockResolvedValue({ count: 1 });
    const runtime = runtimeWithReset(vi.fn());
    runtime.cancelTurn = vi.fn<SokoBotRuntime["cancelTurn"]>();

    await new SokoBotControlPlane(runtime).cancelTurn(
      { sokoBotId: BOT_ID },
      "turn_1",
    );

    expect(turnUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "turn_1" }),
      }),
    );
  });

  it("cancels a member's chat with Cuso but not a run CMO assigned to a member (ADR 0066)", async () => {
    const cusoTurn = (source: string) => ({
      id: "turn_1",
      status: "RUNNING",
      eveSessionId: "session_1",
      eveTurnId: "eve_turn_1",
      requestedByUserId: "user_1",
      source,
      chainDepth: 0,
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      sokoBot: { userId: "user_1", workspaceId: "cuso_workspace" },
    });
    turnUpdateManyMock.mockResolvedValue({ count: 1 });
    const runtime = runtimeWithReset(vi.fn());
    runtime.cancelTurn = vi.fn<SokoBotRuntime["cancelTurn"]>();
    const plane = new SokoBotControlPlane(runtime);

    turnFindFirstMock.mockResolvedValue(cusoTurn("CHAT"));
    await plane.cancelTurn("user_1", "turn_1");
    expect(turnUpdateManyMock).toHaveBeenCalledTimes(1);

    turnFindFirstMock.mockResolvedValue(cusoTurn("SCHEDULE"));
    botFindFirstMock.mockResolvedValueOnce({ id: BOT_ID });
    await expect(plane.cancelTurn("user_1", "turn_1")).rejects.toMatchObject({
      status: 409,
    });
    expect(botFindFirstMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: BOT_ID,
          workspaceId: "cuso_workspace",
        }),
      }),
    );
    expect(turnUpdateManyMock).toHaveBeenCalledTimes(1);
  });

  it("stops a paused month's production runs, cancelling only those whose claim lands", async () => {
    const run = (id: string) => ({
      id,
      requestedByUserId: "user_1",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      eveSessionId: "session_1",
      eveTurnId: `eve_${id}`,
    });
    turnFindManyMock.mockResolvedValue([run("run_1"), run("run_2")]);
    // Another pass already claimed run_2.
    turnUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const runtime = runtimeWithReset(vi.fn());
    const cancelTurn = vi.fn<SokoBotRuntime["cancelTurn"]>();
    runtime.cancelTurn = cancelTurn;
    const plane = new SokoBotControlPlane(runtime);

    expect(await plane.cancelCmoProductionTurns(BOT_ID)).toBe(1);
    expect(turnFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sokoBotId: BOT_ID,
          OR: [
            { clientTurnId: { startsWith: `cmo:production:${BOT_ID}:` } },
            { clientTurnId: { startsWith: "watch:" }, source: { not: "CHAT" } },
          ],
          status: { in: ["STARTING", "RUNNING"] },
        }),
      }),
    );
    // The runs' waiting follow-ups never fire; the owner's own chat ones do.
    expect(watchUpdateManyMock).toHaveBeenCalledWith({
      where: {
        sokoBotId: BOT_ID,
        status: "WAITING",
        turn: { source: { not: "CHAT" } },
      },
      data: { status: "EXPIRED", outcome: "the owner paused the month" },
    });
    expect(cancelTurn).toHaveBeenCalledTimes(1);
    expect(cancelTurn).toHaveBeenCalledWith({
      sessionId: "session_1",
      eveTurnId: "eve_run_1",
    });
  });

  it("never sends a session-wide cancellation before Eve turn binding", async () => {
    turnFindFirstMock.mockResolvedValue({
      id: "turn_1",
      status: "RUNNING",
      eveSessionId: "session_1",
      eveTurnId: null,
      requestedByUserId: "user_1",
      source: "CHAT",
      chainDepth: 0,
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      sokoBot: { userId: "user_1", workspaceId: "workspace_1" },
    });
    const cancelTurn = vi.fn<SokoBotRuntime["cancelTurn"]>();
    const runtime = runtimeWithReset(vi.fn());
    runtime.cancelTurn = cancelTurn;

    await new SokoBotControlPlane(runtime).cancelTurn("user_1", "turn_1");

    expect(cancelTurn).not.toHaveBeenCalled();
  });

  it("archives behind the bot lock and requests cancellation of active work", async () => {
    botFindFirstMock.mockResolvedValue(adminBot({ eveSessionId: "session_1" }));
    turnFindFirstMock.mockResolvedValue({
      id: "turn_1",
      requestedByUserId: "user_1",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      eveSessionId: "session_1",
      eveTurnId: "eve_turn_1",
      status: "RUNNING",
    });
    botUpdateMock.mockResolvedValue({});
    failOpenMentionsMock.mockResolvedValue(["message_1"]);
    publishMentionStatusesMock.mockResolvedValue(undefined);
    const cancelTurn = vi.fn<SokoBotRuntime["cancelTurn"]>();
    const runtime = runtimeWithReset(vi.fn());
    runtime.cancelTurn = cancelTurn;

    await new SokoBotControlPlane(runtime).archive("user_1", "ws_1");

    expect(transactionQueryRawMock).toHaveBeenCalledOnce();
    expect(turnUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CANCEL_REQUESTED" }),
      }),
    );
    expect(botUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PAUSED",
          eveSessionId: null,
        }),
      }),
    );
    expect(failOpenMentionsMock).toHaveBeenCalledWith(
      {
        where: { sokoBotId: BOT_ID },
        error: "Personal assistant is no longer a member of this room",
      },
      expect.any(Object),
    );
    expect(sokoBotMemberDeleteManyMock).toHaveBeenCalledWith({
      where: { sokoBotId: BOT_ID },
    });
    expect(publishMentionStatusesMock).toHaveBeenCalledWith(["message_1"]);
    expect(cancelTurn).toHaveBeenCalledWith(
      expect.objectContaining({ eveTurnId: "eve_turn_1" }),
    );
  });

  describe("who may manage a shared bot", () => {
    const SHARED_ID = { kind: "id", sokoBotId: BOT_ID } as const;
    const ROLES: Record<string, string> = {
      owner_1: "owner",
      admin_1: "admin",
      member_1: "member",
      member_2: "member",
    };
    const sharedBot = (overrides: Record<string, unknown> = {}) => ({
      ...adminBot({ userId: null, workspaceId: "ws_1" }),
      workspace: { organizationId: "org_1" },
      ...overrides,
    });

    beforeEach(() => {
      // Only a Member row of the bot's own workspace's Organization counts.
      memberFindFirstMock.mockImplementation(
        async (args: {
          where: {
            userId: string;
            organization: { workspace: { id: string } };
          };
        }) => {
          const role =
            args.where.organization.workspace.id === "ws_1"
              ? ROLES[args.where.userId]
              : undefined;
          return role ? { role } : null;
        },
      );
      botFindFirstMock.mockResolvedValue(sharedBot());
      turnFindFirstMock.mockResolvedValue(null);
      botUpdateMock.mockResolvedValue({});
      memoryCreateMock.mockResolvedValue({ id: "memory_v2", version: 2 });
    });

    it.each(["owner_1", "admin_1"])("lets %s archive it", async (userId) => {
      await new SokoBotControlPlane().archive(userId, "ws_1", SHARED_ID);
      expect(botUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "PAUSED" }),
        }),
      );
    });

    it("refuses a member the archive", async () => {
      await expect(
        new SokoBotControlPlane().archive("member_1", "ws_1", SHARED_ID),
      ).rejects.toMatchObject({ status: 403 });
      expect(botUpdateMock).not.toHaveBeenCalled();
      expect(sokoBotMemberDeleteManyMock).not.toHaveBeenCalled();
    });

    it("leaves an already archived bot alone after the role check", async () => {
      botFindFirstMock.mockResolvedValue(sharedBot({ archivedAt: new Date() }));
      await expect(
        new SokoBotControlPlane().archive("member_1", "ws_1", SHARED_ID),
      ).rejects.toMatchObject({ status: 403 });
      await new SokoBotControlPlane().archive("admin_1", "ws_1", SHARED_ID);
      expect(botUpdateMock).not.toHaveBeenCalled();
    });

    it("offers the bot to the Cuso write-off before archiving it", async () => {
      await new SokoBotControlPlane().archive("admin_1", "ws_1", SHARED_ID);

      expect(forfeitMock).toHaveBeenCalledExactlyOnceWith(
        BOT_ID,
        expect.any(Object),
      );
      // Before the archive, so the bot still reads as a live Cuso.
      expect(forfeitMock.mock.invocationCallOrder[0]).toBeLessThan(
        botUpdateMock.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it("ends Cuso's subscription at Polar before the write-off", async () => {
      await new SokoBotControlPlane().archive("admin_1", "ws_1", SHARED_ID);

      expect(revokeSubscriptionMock).toHaveBeenCalledExactlyOnceWith(BOT_ID);
      expect(revokeSubscriptionMock.mock.invocationCallOrder[0]).toBeLessThan(
        forfeitMock.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it("archives nothing and writes nothing off when Polar refuses", async () => {
      revokeSubscriptionMock.mockRejectedValueOnce(new Error("polar refused"));

      await expect(
        new SokoBotControlPlane().archive("admin_1", "ws_1", SHARED_ID),
      ).rejects.toThrow("polar refused");

      expect(forfeitMock).not.toHaveBeenCalled();
      expect(botUpdateMock).not.toHaveBeenCalled();
    });

    it("leaves the subscription alone when a member may not archive", async () => {
      await expect(
        new SokoBotControlPlane().archive("member_1", "ws_1", SHARED_ID),
      ).rejects.toMatchObject({ status: 403 });

      expect(revokeSubscriptionMock).not.toHaveBeenCalled();
    });

    it("writes nothing off for an already archived bot", async () => {
      botFindFirstMock.mockResolvedValue(sharedBot({ archivedAt: new Date() }));

      await new SokoBotControlPlane().archive("admin_1", "ws_1", SHARED_ID);

      expect(forfeitMock).not.toHaveBeenCalled();
    });

    it.each(["owner_1", "admin_1"])(
      "lets %s reset its memory",
      async (userId) => {
        await new SokoBotControlPlane().resetMemory(userId, "ws_1", SHARED_ID);
        expect(memoryCreateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ source: "user_reset" }),
          }),
        );
      },
    );

    it("refuses a member the memory reset", async () => {
      await expect(
        new SokoBotControlPlane().resetMemory("member_1", "ws_1", SHARED_ID),
      ).rejects.toMatchObject({ status: 403 });
      expect(memoryCreateMock).not.toHaveBeenCalled();
    });

    it("answers an archived bot's memory reset as not found", async () => {
      botFindFirstMock.mockResolvedValue(sharedBot({ archivedAt: new Date() }));
      await expect(
        new SokoBotControlPlane().resetMemory("admin_1", "ws_1", SHARED_ID),
      ).rejects.toThrow("Soko Bot not found");
    });

    it("keeps the personal bot's archive and reset with its owner, no role read", async () => {
      botFindFirstMock.mockResolvedValue(adminBot());
      await new SokoBotControlPlane().resetMemory("user_1", "ws_1");
      await new SokoBotControlPlane().archive("user_1", "ws_1");
      expect(memoryCreateMock).toHaveBeenCalledOnce();
      expect(botUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "PAUSED" }),
        }),
      );
      expect(memberFindFirstMock).not.toHaveBeenCalled();
    });

    const turnOf = (source: string, userId = "member_1") => ({
      id: "turn_1",
      status: "RUNNING",
      source,
      chainDepth: 0,
      eveSessionId: "session_1",
      eveTurnId: "eve_turn_1",
      requestedByUserId: userId,
      sokoBotId: BOT_ID,
      workspaceId: "ws_1",
      sokoBot: { userId: null, workspaceId: "ws_1" },
    });

    it.each(["member_1", "admin_1", "owner_1"])(
      "lets %s cancel the asking member's chat turn",
      async (userId) => {
        turnFindFirstMock.mockResolvedValue(turnOf("CHAT"));
        await new SokoBotControlPlane(runtimeWithReset(vi.fn())).cancelTurn(
          userId,
          "turn_1",
        );
        expect(turnFindFirstMock).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: "turn_1" } }),
        );
        expect(turnUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: "CANCEL_REQUESTED" }),
          }),
        );
      },
    );

    it.each([
      ["another member's chat turn", "CHAT", "member_2", 403],
      ["a self-started turn", "SCHEDULE", "member_1", 403],
    ])("refuses a member %s", async (_label, source, caller, status) => {
      turnFindFirstMock.mockResolvedValue(turnOf(source));
      await expect(
        new SokoBotControlPlane(runtimeWithReset(vi.fn())).cancelTurn(
          caller,
          "turn_1",
        ),
      ).rejects.toMatchObject({ status });
      expect(turnUpdateManyMock).not.toHaveBeenCalled();
    });

    it("hides a shared turn from a non-member and a personal turn from others", async () => {
      turnFindFirstMock.mockResolvedValue(turnOf("CHAT"));
      const plane = new SokoBotControlPlane(runtimeWithReset(vi.fn()));
      await expect(plane.cancelTurn("outsider", "turn_1")).rejects.toThrow(
        "Active turn not found",
      );
      turnFindFirstMock.mockResolvedValue({
        ...turnOf("CHAT", "user_1"),
        sokoBot: { userId: "user_1", workspaceId: "ws_1" },
      });
      await expect(plane.cancelTurn("admin_1", "turn_1")).rejects.toThrow(
        "Active turn not found",
      );
      expect(turnUpdateManyMock).not.toHaveBeenCalled();
    });

    it.each([
      ["a shared bot", null, "admin_1"],
      ["a personal bot", "user_1", "user_1"],
    ])(
      "audits an admin action on %s against its owner or the operator",
      async (_label, owner, auditedUserId) => {
        let state = adminBot({ userId: owner });
        botFindUniqueMock.mockImplementation(async () => state);
        botUpdateMock.mockImplementation(async ({ data }) => {
          state = { ...state, ...data };
          return state;
        });
        await new SokoBotControlPlane().performAdminAction({
          sokoBotId: BOT_ID,
          operatorId: "admin_1",
          action: "PAUSE",
          reason: "Investigate",
          requestId: "request-shared-pause",
        });
        expect(adminActionCreateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: "ATTEMPTED",
              userId: auditedUserId,
              operatorId: "admin_1",
            }),
          }),
        );
      },
    );
  });

  it("does not let an administrator resume an owner-archived bot", async () => {
    botFindUniqueMock.mockResolvedValue({
      id: BOT_ID,
      userId: "user_1",
      archivedAt: new Date(),
      adminPausedAt: null,
      status: "PAUSED",
      eveSessionId: null,
      memoryVersion: 1,
    });

    await expect(
      new SokoBotControlPlane().performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RESUME",
        reason: "Resume requested by support",
      }),
    ).rejects.toThrow("Archived Soko Bot cannot be resumed");

    expect(botUpdateMock).not.toHaveBeenCalled();
    expect(adminActionCreateMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({ status: "ATTEMPTED" }),
      }),
    );
    expect(adminActionCreateMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          errorKind: "validation",
        }),
      }),
    );
  });

  it("rolls back a local mutation when its success audit cannot commit", async () => {
    let state = adminBot({ status: "PAUSED" });
    const auditEvents: Array<Record<string, unknown>> = [];
    botFindUniqueMock.mockImplementation(async () => state);
    botUpdateMock.mockImplementation(async ({ data }) => {
      state = { ...state, ...data };
      return state;
    });
    adminActionCreateMock.mockImplementation(async ({ data }) => {
      if (data.status === "SUCCEEDED") throw new Error("audit unavailable");
      auditEvents.push(data);
      return data;
    });
    transactionMock.mockImplementation(
      async (
        callback: (tx: ReturnType<typeof transactionClient>) => unknown,
      ) => {
        const snapshot = { ...state };
        try {
          return await callback(transactionClient());
        } catch (error) {
          state = snapshot;
          throw error;
        }
      },
    );

    await expect(
      new SokoBotControlPlane().performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RESUME",
        reason: "Restore service",
        requestId: "request-local-rollback",
      }),
    ).rejects.toThrow("audit unavailable");

    expect(state.status).toBe("PAUSED");
    expect(auditEvents.map((event) => event.status)).toEqual([
      "ATTEMPTED",
      "FAILED",
    ]);
  });

  it("leaves reset intent resumable and bot fenced when Eve reset is uncertain", async () => {
    const auditEvents: Array<Record<string, unknown>> = [];
    const resetSession = vi
      .fn<SokoBotRuntime["resetSession"]>()
      .mockRejectedValue(new Error("secret runtime credential"));
    botFindUniqueMock.mockResolvedValue(
      adminBot({ status: "RUNNING", eveSessionId: "eve-session-secret" }),
    );
    turnFindFirstMock.mockResolvedValue({
      id: "turn_1",
      status: "RUNNING",
      workspaceId: "workspace_1",
      eveSessionId: "eve-session-secret",
      leaseToken: "turn-lease-1",
    });
    turnFindUniqueMock.mockImplementation(async () => ({
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      eveSessionId: "eve-session-secret",
      startedAt: new Date("2026-08-18T12:00:00.000Z"),
      costUsdMicros: 0n,
      status: "CANCEL_REQUESTED",
      leaseToken: turnUpdateManyMock.mock.calls[0]?.[0]?.data?.leaseToken,
      cancellationRequestedAt: new Date("2026-08-18T12:01:00.000Z"),
      scheduleRun: null,
    }));
    adminActionCreateMock.mockImplementation(async ({ data }) => {
      auditEvents.push(data);
      return data;
    });

    await expect(
      new SokoBotControlPlane(
        runtimeWithReset(resetSession),
      ).performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RESET_SESSION",
        reason: "Clear broken runtime session",
        requestId: "request-remote-failure",
        traceId: "11111111111111111111111111111111",
      }),
    ).rejects.toThrow("secret runtime credential");

    expect(auditEvents.map((event) => event.status)).toEqual(["ATTEMPTED"]);
    expect(JSON.stringify(auditEvents)).not.toContain("eve-session-secret");
    expect(JSON.stringify(auditEvents)).not.toContain(
      "secret runtime credential",
    );
    expect(botUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: "PAUSED", eveSessionId: null },
      }),
    );
  });

  it("appends success after Eve reset and commits local state with outcome", async () => {
    const auditEvents: Array<Record<string, unknown>> = [];
    const resetSession = vi.fn<SokoBotRuntime["resetSession"]>();
    const initial = adminBot({
      status: "RUNNING",
      eveSessionId: "eve-session-secret",
    });
    let state = initial;
    botFindUniqueMock.mockImplementation(async () => state);
    botUpdateMock.mockImplementation(async ({ data }) => {
      state = { ...state, ...data };
      return state;
    });
    turnFindFirstMock.mockResolvedValue({
      id: "turn_1",
      status: "RUNNING",
      workspaceId: "workspace_1",
      eveSessionId: "eve-session-secret",
      leaseToken: "turn-lease-1",
    });
    turnFindUniqueMock.mockImplementation(async () => ({
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      eveSessionId: "eve-session-secret",
      startedAt: new Date("2026-08-18T12:00:00.000Z"),
      costUsdMicros: 0n,
      status: "CANCEL_REQUESTED",
      leaseToken: turnUpdateManyMock.mock.calls[0]?.[0]?.data?.leaseToken,
      cancellationRequestedAt: new Date("2026-08-18T12:01:00.000Z"),
      scheduleRun: {
        id: "schedule_run_1",
        scheduleId: "schedule_1",
        status: "RUNNING",
        attempt: 2,
        leaseToken: "schedule-lease-2",
      },
    }));
    adminActionCreateMock.mockImplementation(async ({ data }) => {
      auditEvents.push(data);
      return data;
    });

    await new SokoBotControlPlane(
      runtimeWithReset(resetSession),
    ).performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RESET_SESSION",
      reason: "Clear completed session",
      requestId: "request-remote-success",
    });

    expect(auditEvents.map((event) => event.status)).toEqual([
      "ATTEMPTED",
      "SUCCEEDED",
    ]);
    expect(resetSession).toHaveBeenCalledOnce();
    expect(botUpdateMock.mock.invocationCallOrder[0]).toBeLessThan(
      resetSession.mock.invocationCallOrder[0] ?? 0,
    );
    expect(resetSession.mock.invocationCallOrder[0]).toBeLessThan(
      adminActionCreateMock.mock.invocationCallOrder[1] ?? 0,
    );
    expect(transactionMock).toHaveBeenCalledTimes(3);
    expect(recordUsageMock).toHaveBeenCalledOnce();
    const resetLeaseToken =
      turnUpdateManyMock.mock.calls[0]?.[0]?.data?.leaseToken;
    expect(resetLeaseToken).toEqual(expect.any(String));
    expect(turnUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "turn_1",
          leaseToken: resetLeaseToken,
        }),
        data: expect.objectContaining({
          status: "CANCELLED",
          leaseToken: null,
          leaseExpiresAt: null,
        }),
      }),
    );
    expect(scheduleRunUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: "schedule_run_1",
        status: "RUNNING",
        attempt: 2,
        leaseToken: "schedule-lease-2",
      },
      data: expect.objectContaining({
        status: "FAILED",
        errorKind: "session_reset",
      }),
    });
    expect(scheduleUpdateMock).toHaveBeenCalledWith({
      where: { id: "schedule_1" },
      data: { consecutiveFailures: { increment: 1 } },
    });
    expect(JSON.stringify(auditEvents)).not.toContain("eve-session-secret");
  });

  it("does not reset a stale session target when concurrent start attached another", async () => {
    const original = adminBot({
      status: "IDLE",
      eveSessionId: "session_old",
    });
    const concurrent = adminBot({
      status: "RUNNING",
      eveSessionId: "session_new",
    });
    botFindUniqueMock
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(concurrent)
      .mockResolvedValue(concurrent);
    turnFindFirstMock
      .mockResolvedValueOnce({ id: "turn_old" })
      .mockResolvedValueOnce({
        id: "turn_new",
        status: "RUNNING",
        eveSessionId: "session_new",
      })
      .mockResolvedValueOnce({
        id: "turn_old",
        workspaceId: "workspace_1",
        eveSessionId: "session_old",
      });
    const resetSession = vi.fn<SokoBotRuntime["resetSession"]>();

    await expect(
      new SokoBotControlPlane(
        runtimeWithReset(resetSession),
      ).performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RESET_SESSION",
        reason: "Reset captured session",
        operationId: "stale-session-reset",
      }),
    ).rejects.toThrow("Runtime session changed");

    expect(resetSession).not.toHaveBeenCalled();
    expect(botUpdateMock).not.toHaveBeenCalled();
  });

  it("prefers a caller operation id for resumable admin intent", async () => {
    botFindUniqueMock.mockResolvedValue(adminBot({ status: "PAUSED" }));
    botUpdateMock.mockResolvedValue(adminBot({ status: "IDLE" }));

    await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RESUME",
      reason: "Resume",
      operationId: "admin-operation-123",
      requestId: "request-transport-1",
    });

    expect(adminActionCreateMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          operationId: "admin-operation-123",
          status: "ATTEMPTED",
        }),
      }),
    );
    expect(adminActionCreateMock).toHaveBeenCalledTimes(2);
    for (const [{ data }] of adminActionCreateMock.mock.calls) {
      expect(data).toHaveProperty("requestId", "request-transport-1");
      expect(data).not.toHaveProperty("traceId");
    }
  });

  it("refuses resume while a session-reset outbox entry is unfinished", async () => {
    botFindUniqueMock.mockResolvedValue(adminBot({ status: "PAUSED" }));
    adminActionFindManyMock
      .mockResolvedValueOnce([{ operationId: "reset-operation" }])
      .mockResolvedValueOnce([]);

    await expect(
      new SokoBotControlPlane().performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RESUME",
        reason: "Resume too early",
        operationId: "resume-operation",
      }),
    ).rejects.toThrow("session reset is still in progress");

    expect(botUpdateMock).not.toHaveBeenCalled();
  });

  it("resets schedule failure history when an owner re-enables it", async () => {
    const now = new Date("2026-08-18T12:34:56.000Z");
    vi.setSystemTime(now);
    scheduleFindFirstMock.mockResolvedValue({
      id: "schedule_1",
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      enabled: false,
      consecutiveFailures: 5,
      timezone: "UTC",
      cronExpression: "0 * * * * *",
      nextRunAt: new Date("2026-08-17T12:00:00.000Z"),
    });
    scheduleUpdateMock.mockResolvedValue({ id: "schedule_1", enabled: true });

    await new SokoBotControlPlane().updateSchedule({
      userId: "user_1",
      scheduleId: "schedule_1",
      enabled: true,
    });

    expect(scheduleUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          enabled: true,
          consecutiveFailures: 0,
          nextRunAt: expect.any(Date),
        }),
      }),
    );
    const nextRunAt = scheduleUpdateMock.mock.calls[0]?.[0]?.data?.nextRunAt;
    expect(nextRunAt.getTime()).toBeGreaterThan(now.getTime());
    // Switching it back on is not rewriting it: the run's tools stay.
    expect(
      scheduleUpdateMock.mock.calls[0]?.[0]?.data?.capabilityNames,
    ).toBeUndefined();
  });

  it("gives a schedule a person rewrites their chat tools", async () => {
    scheduleFindFirstMock.mockResolvedValue({
      id: "schedule_1",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      requestedByUserId: "user_1",
      enabled: true,
      consecutiveFailures: 0,
      timezone: "UTC",
      cronExpression: "0 16 * * 5",
      nextRunAt: new Date("2026-11-20T16:00:00.000Z"),
    });
    scheduleUpdateMock.mockResolvedValue({ id: "schedule_1" });

    await new SokoBotControlPlane().updateSchedule({
      userId: "user_1",
      scheduleId: "schedule_1",
      prompt: "Draft this week's announcement",
    });

    const granted = scheduleUpdateMock.mock.calls[0]?.[0]?.data
      ?.capabilityNames as string[];
    expect(granted).toContain("start_background_run");
    expect(granted).not.toContain("delete_schedule");
  });

  it("recursively redacts sensitive admin presentation fields", async () => {
    botFindFirstMock.mockResolvedValue(
      adminBot({
        name: "Soko",
        memoryHash: "hash",
        turns: [
          {
            id: "turn_1",
            userMessage: "password=turn-secret",
            finalAnswer: "token=answer-secret",
            events: [],
            toolCalls: [
              {
                errorKind: "provider_error",
                errorDetail: "Provider rejected the request (HTTP 429)",
                result: { nested: "api_key=tool-secret" },
              },
            ],
            pendingDecisions: [
              {
                proposal: {
                  nested: "secret=proposal-secret",
                  inputData: { password: "hunter2" },
                },
              },
            ],
          },
        ],
        memoryRevisions: [],
        legacyMessages: [{ content: "password=legacy-secret" }],
        pendingDecisions: [],
        schedules: [{ prompt: "token=schedule-secret", runs: [] }],
      }),
    );

    const detail = await new SokoBotControlPlane().getForAdmin(BOT_ID);
    expect(detail.turns[0].toolCalls[0]).toMatchObject({
      errorKind: "provider_error",
      errorDetail: "Provider rejected the request (HTTP 429)",
    });
    const serialized = JSON.stringify(detail);

    for (const secret of [
      "turn-secret",
      "answer-secret",
      "tool-secret",
      "proposal-secret",
      "hunter2",
      "legacy-secret",
      "schedule-secret",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("keeps record ids whose digit groups look like a card number", async () => {
    // A Luhn-valid 16-digit run: blanking it failed the admin response schema.
    const eventId = "33559564-8375-4519-a0f7-535b2860f85f";
    botFindFirstMock.mockResolvedValueOnce(
      adminBot({
        turns: [
          {
            id: "80438387-9191-4703-bd12-c54ee0fb7be9",
            events: [{ id: eventId }],
            toolCalls: [],
            pendingDecisions: [],
          },
        ],
        memoryRevisions: [],
        legacyMessages: [],
        pendingDecisions: [],
        schedules: [],
      }),
    );

    const detail = await new SokoBotControlPlane().getForAdmin(BOT_ID);

    expect(detail.turns[0]?.id).toBe("80438387-9191-4703-bd12-c54ee0fb7be9");
    expect(detail.turns[0]?.events[0]?.id).toBe(eventId);
  });

  it("deduplicates an admin action by request ID without repeating effects", async () => {
    const existingIntent = {
      sokoBotId: BOT_ID,
      userId: "user_1",
      operatorId: "admin_1",
      action: "RESET_SESSION",
      reason: "Retry same request",
    };
    botFindUniqueMock
      .mockResolvedValueOnce(adminBot())
      .mockResolvedValueOnce(adminBot());
    adminActionCreateMock.mockRejectedValue({ code: "P2002" });
    adminActionFindUniqueMock.mockResolvedValue(existingIntent);
    adminActionFindFirstMock.mockResolvedValue({ status: "SUCCEEDED" });
    adminActionFindManyMock.mockResolvedValue([
      { ...existingIntent, status: "ATTEMPTED" },
    ]);
    const resetSession = vi.fn<SokoBotRuntime["resetSession"]>();

    const { detail } = await new SokoBotControlPlane(
      runtimeWithReset(resetSession),
    ).performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RESET_SESSION",
      reason: "Retry same request",
      requestId: "request-duplicate",
    });

    expect(detail.adminActions).toHaveLength(1);
    expect(adminActionFindUniqueMock).toHaveBeenCalledWith({
      where: {
        operationId_status: {
          operationId: expect.any(String),
          status: "ATTEMPTED",
        },
      },
    });
    expect(resetSession).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("resumes an orphaned admin intent and appends its terminal outcome", async () => {
    const existingIntent = {
      sokoBotId: BOT_ID,
      userId: "user_1",
      operatorId: "admin_1",
      action: "RESET_SESSION",
      targetId: null,
      reason: "Resume interrupted reset",
    };
    let state = adminBot({ status: "RUNNING", eveSessionId: null });
    botFindUniqueMock.mockImplementation(async () => state);
    botUpdateMock.mockImplementation(async ({ data }) => {
      state = { ...state, ...data };
      return state;
    });
    adminActionCreateMock.mockResolvedValue({});
    runtimeEventCreateMock.mockReset().mockResolvedValue({});
    adminActionFindUniqueMock.mockResolvedValue(existingIntent);
    adminActionFindFirstMock.mockResolvedValue(null);
    adminActionFindManyMock.mockResolvedValue([
      { ...existingIntent, status: "SUCCEEDED" },
    ]);
    turnFindFirstMock.mockResolvedValue(null);

    const { detail } = await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RESET_SESSION",
      reason: "Resume interrupted reset",
      requestId: "request-orphaned-intent",
    });

    expect(detail.adminActions).toHaveLength(1);
    expect(transactionMock).toHaveBeenCalledTimes(2);
    expect(adminActionCreateMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SUCCEEDED" }),
      }),
    );
  });

  it("returns no drain grant on a successful admin retry replay while its turn has a lease", async () => {
    const failedTurnId = "01960001-0001-7000-8000-000000000011";
    const retry = {
      id: "01960001-0001-7000-8000-000000000012",
      source: "ADMIN_RETRY",
      status: "RUNNING",
      leaseToken: "01960001-0001-7000-8000-000000000013",
    };
    const input = {
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RETRY_LAST_FAILED" as const,
      reason: "Retry failed turn",
      operationId: "successful-retry-replay",
    };
    botFindUniqueMock.mockResolvedValue(adminBot({ status: "RUNNING" }));
    botFindFirstMock.mockResolvedValue(adminBot({ turns: [retry] }));
    adminActionFindUniqueMock.mockResolvedValue({
      ...input,
      userId: "user_1",
      targetId: failedTurnId,
    });
    adminActionFindFirstMock.mockResolvedValue({ status: "SUCCEEDED" });
    const control = new SokoBotControlPlane();
    const startTurn = vi.spyOn(control, "startTurn");

    const { detail, reconciliation } = await control.performAdminAction(input);

    expect(detail.turns).toMatchObject([retry]);
    expect(reconciliation).toBeUndefined();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("binds retry-last operation replay to its originally resolved failed turn", async () => {
    const failedTurnId = "01960001-0001-7001-8001-000000000099";
    const existingIntent = {
      sokoBotId: BOT_ID,
      userId: "user_1",
      operatorId: "admin_1",
      action: "RETRY_LAST_FAILED",
      targetId: failedTurnId,
      reason: "Retry stable target",
    };
    const bot = adminBot({ status: "RUNNING" });
    botFindUniqueMock.mockResolvedValue(bot);
    botFindUniqueOrThrowMock.mockResolvedValue(bot);
    botFindFirstMock.mockResolvedValue(bot);
    adminActionFindUniqueMock.mockResolvedValue(existingIntent);
    adminActionFindFirstMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue({
      id: failedTurnId,
      workspaceId: "workspace_1",
      userMessage: "Original failed request",
    });
    turnFindUniqueMock.mockResolvedValue({
      id: "retry_turn",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      source: "ADMIN_RETRY",
      userMessage: "Original failed request",
      eveSessionId: "retry_session",
      status: "RUNNING",
      route: "DIRECT_RESPONSE",
      capabilityNames: [],
      errorKind: null,
      leaseToken: "retry_lease",
    });

    await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RETRY_LAST_FAILED",
      reason: "Retry stable target",
      operationId: "retry-operation",
    });

    expect(turnFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: failedTurnId,
        sokoBotId: BOT_ID,
        status: "FAILED",
      },
    });
    expect(turnFindUniqueMock).toHaveBeenCalledWith({
      where: {
        sokoBotId_clientTurnId: {
          sokoBotId: BOT_ID,
          clientTurnId: `admin-retry:${failedTurnId}:${adminRetryOperationKey("retry-operation")}`,
        },
      },
    });
    expect(adminActionCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          operationId: "retry-operation",
          status: "SUCCEEDED",
          targetId: failedTurnId,
        }),
      }),
    );
  });

  it("derives distinct retry-last turn IDs from full operation IDs sharing a prefix", async () => {
    const sharedPrefix = "x".repeat(32);
    const operationIds = [`${sharedPrefix}-one`, `${sharedPrefix}-two`];
    const failedTurnId = "01960001-0001-7001-8001-000000000099";
    const controlPlane = new SokoBotControlPlane();
    const startTurn = vi
      .spyOn(controlPlane, "startTurn")
      .mockImplementation(async ({ clientTurnId }) => ({
        turnId: `turn_${clientTurnId}`,
        sokoBotId: BOT_ID,
        sessionId: "session_retry",
        status: "RUNNING",
        route: "DIRECT_RESPONSE",
        capabilities: [],
        duplicate: false,
      }));
    const bot = adminBot();
    botFindUniqueMock.mockResolvedValue(bot);
    botFindUniqueOrThrowMock.mockResolvedValue(bot);
    adminActionFindUniqueMock.mockResolvedValue(null);
    adminActionFindFirstMock.mockResolvedValue(null);
    turnFindFirstMock.mockResolvedValue({
      id: failedTurnId,
      workspaceId: "workspace_1",
      userMessage: "Original failed request",
    });

    for (const operationId of operationIds) {
      await controlPlane.performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RETRY_LAST_FAILED",
        targetId: failedTurnId,
        reason: "Retry stable target",
        operationId,
      });
    }

    const clientTurnIds = startTurn.mock.calls.map(
      ([input]) => input.clientTurnId,
    );
    expect(clientTurnIds).toHaveLength(2);
    expect(clientTurnIds[0]).not.toBe(clientTurnIds[1]);
    expect(clientTurnIds.every((value) => value.length <= 120)).toBe(true);
    const retryTurnIds = adminActionCreateMock.mock.calls
      .map(([argument]) => argument.data)
      .filter(({ status }) => status === "SUCCEEDED")
      .map(({ after }) => after.retryTurnId);
    expect(retryTurnIds).toHaveLength(2);
    expect(retryTurnIds[0]).not.toBe(retryTurnIds[1]);
  });

  it.each(["RETRY_LAST_FAILED", "RETRY_SCHEDULE_RUN"] as const)(
    "blocks %s while Soko Bot kill switch is disabled",
    async (action) => {
      getEnvMock.mockReturnValue({
        SOKO_BOT_PROACTIVE_PAUSED: false,
        SOKO_BOT_ANNOUNCEMENT_BOT_IDS: [],
        SOKO_BOT_ENABLED: false,
      });
      botFindUniqueMock.mockResolvedValue(adminBot());
      adminActionFindUniqueMock.mockResolvedValue(null);
      adminActionFindFirstMock.mockResolvedValue(null);

      await expect(
        new SokoBotControlPlane().performAdminAction({
          sokoBotId: BOT_ID,
          operatorId: "admin_1",
          action,
          targetId: "01960001-0001-7001-8001-000000000099",
          reason: "Retry after operator review",
          operationId: `disabled-${action.toLowerCase()}`,
        }),
      ).rejects.toThrow("Soko Bot is disabled");

      expect(turnCreateMock).not.toHaveBeenCalled();
      expect(
        adminActionCreateMock.mock.calls.map(
          ([argument]) => argument.data.status,
        ),
      ).toEqual(["ATTEMPTED", "FAILED"]);
    },
  );

  it.each([
    {
      action: "RETRY_SCHEDULE_RUN" as const,
      targetId: "run_1",
      member: null,
    },
    {
      action: "RETRY_SCHEDULE_RUN" as const,
      targetId: "run_1",
      systemKey: "meeting-prep",
      member: null,
    },
    {
      action: "RETRY_LAST_FAILED" as const,
      targetId: "01960001-0001-7001-8001-000000000099",
      member: "turn_member",
    },
  ])(
    "replays $action on a shared bot for $member",
    async ({ action, targetId, systemKey = null, member }) => {
      const controlPlane = new SokoBotControlPlane();
      const startTurn = vi.spyOn(controlPlane, "startTurn").mockResolvedValue({
        turnId: "turn_admin_retry",
        sokoBotId: BOT_ID,
        sessionId: "session_admin_retry",
        status: "RUNNING",
        route: "DIRECT_RESPONSE",
        capabilities: [],
        duplicate: false,
      });
      if (systemKey === "meeting-prep") {
        const build = vi
          .spyOn(proactive, "buildSystemBeatMessage")
          .mockResolvedValue({
            message: "Calendar evidence",
            nudgeKeys: [],
          });
        onTestFinished(() => build.mockRestore());
      }
      const sharedBot = adminBot({
        userId: null,
        createdByUserId: "creator_1",
        workspace: { organizationId: "org_1" },
      });
      botFindUniqueMock.mockResolvedValue(sharedBot);
      botFindUniqueOrThrowMock.mockResolvedValue(sharedBot);
      adminActionFindUniqueMock.mockResolvedValue(null);
      turnFindUniqueMock.mockResolvedValue(null);
      scheduleRunFindFirstMock.mockResolvedValue({
        id: "run_1",
        status: "FAILED",
        attempt: 1,
        turnId: null,
        scheduledFor: new Date("2026-11-19T13:30:00.000Z"),
        prompt: "Occurrence prompt",
        schedule: {
          sokoBotId: BOT_ID,
          // A shared bot's schedule acts for nobody, whoever asked for it.
          requestedByUserId: "schedule_member",
          workspaceId: "workspace_1",
          prompt: "Occurrence prompt",
          systemKey,
        },
        turn: null,
      });
      turnFindFirstMock.mockResolvedValue({
        id: targetId,
        workspaceId: "workspace_1",
        userMessage: "Original failed request",
        route: null,
        capabilityNames: [],
        chainDepth: 0,
        requestedByUserId: "turn_member",
      });

      await controlPlane.performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action,
        targetId,
        reason: "Retry for the team",
        operationId: `shared-${action}`,
      });

      const call = startTurn.mock.calls[0]?.[0];
      expect(call).toMatchObject({ userId: member, sokoBotId: BOT_ID });
      // The member asked for it themselves, so it is not a teammate replay.
      expect(call?.chat).toBeUndefined();
      expect(memberFindManyMock).not.toHaveBeenCalled();
    },
  );

  describe("meeting prep retries", () => {
    const slot = new Date("2026-11-19T13:30:00.000Z");
    const originalId = "01960001-0001-7001-8001-000000000041";
    const latestId = "01960001-0001-7001-8001-000000000042";
    const scheduleId = "01960001-0001-7001-8001-000000000043";
    const runId = "01960001-0001-7001-8001-000000000044";
    const freshMessage = "Water cooler talk with Alexa";
    const staleMessage = "Water cooler talk with Tim and Phil's RSVP";
    const schedule = {
      sokoBotId: BOT_ID,
      systemKey: "meeting-prep",
      workspaceId: "workspace_1",
      prompt: staleMessage,
    };
    const run = {
      id: runId,
      status: "FAILED",
      attempt: 2,
      turnId: null,
      prompt: staleMessage,
      scheduledFor: slot,
      schedule,
    };
    const original = {
      id: originalId,
      source: "SCHEDULE",
      workspaceId: "workspace_1",
      clientTurnId: `schedule:${scheduleId}:${slot.toISOString()}`,
      classifierVersion: "soko-bot-system-route-v1",
      classification: {
        rationaleSummary: "Meeting prep: brief the owner, change nothing.",
      },
      userMessage: staleMessage,
      route: "DIRECT_RESPONSE",
      capabilityNames: ["search_inbox"],
    };
    const legacyRetry = {
      ...original,
      id: latestId,
      source: "ADMIN_RETRY",
      clientTurnId: `admin-retry:${originalId}:old-operation`,
      classification: {
        rationaleSummary: "Operator retry on the failed turn's route.",
      },
    };

    function setup() {
      const bot = adminBot({
        workspaceId: "workspace_1",
        ingestTimezone: "Europe/Oslo",
      });
      botFindFirstMock.mockResolvedValue(bot);
      botFindUniqueMock.mockResolvedValue(bot);
      botFindUniqueOrThrowMock.mockResolvedValue(bot);
      adminActionFindUniqueMock.mockResolvedValue(null);
      scheduleRunFindFirstMock.mockResolvedValue(run);
      turnFindFirstMock.mockImplementation(async ({ where }) =>
        where.id === originalId ? original : legacyRetry,
      );
      turnFindUniqueMock.mockResolvedValue(null);
      const build = vi
        .spyOn(proactive, "buildSystemBeatMessage")
        .mockResolvedValue({ message: freshMessage, nudgeKeys: [] });
      onTestFinished(() => build.mockRestore());
      const control = new SokoBotControlPlane();
      const start = vi.spyOn(control, "startTurn").mockResolvedValue({
        turnId: "retry",
        sokoBotId: BOT_ID,
        sessionId: "session",
        status: "RUNNING",
        route: "DIRECT_RESPONSE",
        capabilities: [],
        duplicate: false,
      });
      return {
        start,
        build,
        retry(
          action: "RETRY_LAST_FAILED" | "RETRY_SCHEDULE_RUN",
          targetId: string,
        ) {
          return control.performAdminAction({
            action,
            targetId,
            sokoBotId: BOT_ID,
            operatorId: "admin_1",
            reason: "Recover the brief",
            operationId: "recover-meeting",
          });
        },
      };
    }

    it.each(["RETRY_LAST_FAILED", "RETRY_SCHEDULE_RUN"] as const)(
      "rebuilds %s from its original calendar slot and the current prompt",
      async (action) => {
        const { start, build, retry } = setup();
        await retry(action, action === "RETRY_LAST_FAILED" ? latestId : runId);
        expect(build).toHaveBeenCalledWith(
          expect.objectContaining({
            key: "meeting-prep",
            now: slot,
            prompt: expect.stringContaining("Address the owner as you."),
          }),
        );
        expect(start).toHaveBeenCalledWith(
          expect.objectContaining({
            message: freshMessage,
            presetRoute: expect.objectContaining({
              systemKey: "meeting-prep",
              capabilities: [],
              meetingPrepSlot: slot.toISOString(),
            }),
          }),
        );
      },
    );

    it("resolves a prior schedule-run retry through the bot's original run", async () => {
      const { retry, start } = setup();
      turnFindFirstMock.mockResolvedValue({
        ...legacyRetry,
        clientTurnId: `admin-schedule-retry:${runId}:older-operation`,
      });
      await retry("RETRY_LAST_FAILED", latestId);
      expect(scheduleRunFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: runId, schedule: { sokoBotId: BOT_ID } },
        }),
      );
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({ message: freshMessage }),
      );
    });

    it("refuses to resume a previously bound legacy packet with a generic preset", async () => {
      const { retry, start, build } = setup();
      const id = "older-reservation";
      const bound = {
        ...legacyRetry,
        id,
        clientTurnId: `admin-schedule-retry:${runId}:${adminRetryOperationKey("recover-meeting")}`,
      };
      scheduleRunFindFirstMock.mockResolvedValue({
        ...run,
        status: "RUNNING",
        turnId: id,
        turn: bound,
      });
      turnFindUniqueMock.mockResolvedValue({ id });
      await expect(retry("RETRY_SCHEDULE_RUN", runId)).rejects.toThrow(
        "earlier brief",
      );
      expect(start).not.toHaveBeenCalled();
      expect(build).not.toHaveBeenCalled();
    });

    it("preserves a chat retry even when its client id resembles a schedule", async () => {
      const { retry, start, build } = setup();
      turnFindFirstMock.mockImplementation(async ({ where }) =>
        where.id === originalId ? { ...original, source: "CHAT" } : legacyRetry,
      );
      await retry("RETRY_LAST_FAILED", latestId);
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          message: staleMessage,
          presetRoute: expect.not.objectContaining({
            systemKey: "meeting-prep",
          }),
        }),
      );
      expect(build).not.toHaveBeenCalled();
    });

    it("suppresses a legacy admin retry when its parent no longer exists", async () => {
      const { retry, start } = setup();
      turnFindFirstMock.mockImplementation(async ({ where }) =>
        where.id === originalId ? null : legacyRetry,
      );
      await expect(retry("RETRY_LAST_FAILED", latestId)).rejects.toThrow(
        "original occurrence",
      );
      expect(start).not.toHaveBeenCalled();
    });

    it("suppresses an empty original meeting window instead of replaying the saved text", async () => {
      const { retry, start, build } = setup();
      build.mockResolvedValue({ message: "", nudgeKeys: [], skip: true });
      await expect(retry("RETRY_SCHEDULE_RUN", runId)).rejects.toThrow(
        "meeting evidence",
      );
      expect(start).not.toHaveBeenCalled();
    });

    it("resumes an already rebuilt retry from the same operation without reading the calendar again", async () => {
      const { retry, start, build } = setup();
      const rebuilt = {
        ...legacyRetry,
        userMessage: freshMessage,
        classification: {
          systemKey: "meeting-prep",
          meetingPrepSlot: slot.toISOString(),
        },
      };
      turnFindUniqueMock.mockResolvedValue(rebuilt);
      // The trusted reservation must survive pruning of a legacy parent.
      turnFindFirstMock.mockImplementation(async ({ where }) =>
        where.id === originalId ? null : legacyRetry,
      );
      await retry("RETRY_LAST_FAILED", latestId);
      expect(build).not.toHaveBeenCalled();
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          message: freshMessage,
          presetRoute: expect.objectContaining({ capabilities: [] }),
        }),
      );
    });
  });

  it("uses immutable occurrence prompt and avoids post-start schedule-run mutation for admin retry", async () => {
    const controlPlane = new SokoBotControlPlane();
    const startTurn = vi.spyOn(controlPlane, "startTurn").mockResolvedValue({
      turnId: "turn_admin_retry",
      sokoBotId: BOT_ID,
      sessionId: "session_admin_retry",
      status: "RUNNING",
      route: "DIRECT_RESPONSE",
      capabilities: [],
      duplicate: false,
    });
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    scheduleRunFindFirstMock.mockResolvedValue({
      id: "run_1",
      status: "FAILED",
      attempt: 2,
      turnId: "turn_original",
      prompt: "Original occurrence prompt",
      schedule: {
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        workspaceId: "workspace_1",
        prompt: "Edited future prompt",
      },
      turn: {
        id: "turn_original",
        source: "SCHEDULE",
        clientTurnId: "schedule:schedule_1:original",
        status: "FAILED",
      },
    });

    await controlPlane.performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RETRY_SCHEDULE_RUN",
      targetId: "run_1",
      reason: "Retry original occurrence",
      operationId: "operation_1",
    });

    expect(startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Original occurrence prompt",
        source: "ADMIN_RETRY",
        adminScheduleReservation: {
          kind: "TERMINAL",
          runId: "run_1",
          expectedStatus: "FAILED",
          expectedAttempt: 2,
          previousTurnId: "turn_original",
          expectedPrompt: "Original occurrence prompt",
        },
      }),
    );
    expect(scheduleRunUpdateMock).not.toHaveBeenCalled();
  });

  it("intersects persisted schedule OwnerAuthority on RETRY_SCHEDULE_RUN for schedule_posts and expired grants", async () => {
    const scheduleId = "01960000-0000-7000-8000-000000000701";
    const projectA = "01960000-0000-7000-8000-000000000702";
    const storedCaps = [
      "list_social_posts",
      "create_task",
      "create_social_post",
      "update_social_post",
      "schedule_social_post",
      "publish_social_post",
      "cancel_social_post",
    ];
    const baseAuthority = {
      version: 1,
      grantId: "grant-retry-1",
      origin: "owner_chat",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      ownerUserId: "user_1",
      rootTurnId: "turn-root-retry",
      targetScope: { kind: "project", projectId: projectA },
      scheduleId,
      scope: "owner_writes",
      socialMode: "schedule_posts",
      stopRule: { mode: "never" },
    };

    const runRetryWithAuthority = async (
      operationId: string,
      authority: unknown,
    ) => {
      const controlPlane = new SokoBotControlPlane();
      const startTurn = vi.spyOn(controlPlane, "startTurn").mockResolvedValue({
        turnId: `turn_${operationId}`,
        sokoBotId: BOT_ID,
        sessionId: `session_${operationId}`,
        status: "COMPLETED",
        route: "DELEGATE_TASK",
        capabilities: [],
        duplicate: false,
      });
      botFindUniqueMock.mockResolvedValue({
        ...adminBot(),
        userId: "user_1",
        projectId: null,
        versionId: "v36",
      });
      adminActionFindUniqueMock.mockResolvedValue(null);
      adminActionFindFirstMock.mockResolvedValue(null);
      turnFindUniqueMock.mockResolvedValue(null);
      scheduleRunFindFirstMock.mockResolvedValue({
        id: "run_auth_1",
        status: "FAILED",
        attempt: 1,
        turnId: "turn_failed_1",
        prompt: "Schedule the daily Project A post.",
        schedule: {
          id: scheduleId,
          sokoBotId: BOT_ID,
          requestedByUserId: "user_1",
          workspaceId: "workspace_1",
          systemKey: null,
          prompt: "Schedule the daily Project A post.",
          capabilityNames: storedCaps,
          authority,
        },
        turn: {
          id: "turn_failed_1",
          source: "SCHEDULE",
          clientTurnId: `schedule:${scheduleId}:2026-11-26T12:00:00.000Z`,
          status: "FAILED",
          route: "DELEGATE_TASK",
          capabilityNames: storedCaps,
        },
      });
      await controlPlane.performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RETRY_SCHEDULE_RUN",
        targetId: "run_auth_1",
        reason: "Retry scheduled posting run",
        operationId,
      });
      return startTurn.mock.calls[0]?.[0]?.presetRoute as {
        capabilities?: string[];
        sandbox?: boolean;
      };
    };

    const allowedRoute = await runRetryWithAuthority(
      "op_sched_ok",
      baseAuthority,
    );
    expect(allowedRoute.capabilities).toEqual([
      "list_social_posts",
      "create_task",
      "create_social_post",
      "update_social_post",
      "schedule_social_post",
    ]);
    expect(allowedRoute.capabilities).not.toContain("publish_social_post");
    expect(allowedRoute.capabilities).not.toContain("cancel_social_post");

    const expiredRoute = await runRetryWithAuthority("op_sched_expired", {
      ...baseAuthority,
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
    expect(expiredRoute.capabilities).toEqual(["list_social_posts"]);
    expect(expiredRoute.sandbox).toBe(false);
  });

  it("resumes the same admin operation after its retry turn was atomically bound", async () => {
    const operationId = "operation_replay";
    const clientTurnId = `admin-schedule-retry:run_1:${adminRetryOperationKey(operationId)}`;
    const existingIntent = {
      sokoBotId: BOT_ID,
      userId: "user_1",
      operatorId: "admin_1",
      action: "RETRY_SCHEDULE_RUN",
      targetId: "run_1",
      reason: "Resume retry",
    };
    const controlPlane = new SokoBotControlPlane();
    const startTurn = vi.spyOn(controlPlane, "startTurn").mockResolvedValue({
      turnId: "turn_admin_retry",
      sokoBotId: BOT_ID,
      sessionId: "session_admin_retry",
      status: "COMPLETED",
      route: "DIRECT_RESPONSE",
      capabilities: [],
      duplicate: true,
    });
    botFindUniqueMock.mockResolvedValue(adminBot());
    adminActionFindUniqueMock.mockResolvedValue(existingIntent);
    adminActionFindFirstMock.mockResolvedValue(null);
    turnFindUniqueMock.mockResolvedValue({ id: "turn_admin_retry" });
    scheduleRunFindFirstMock.mockResolvedValue({
      id: "run_1",
      status: "COMPLETED",
      attempt: 3,
      turnId: "turn_admin_retry",
      prompt: "Original occurrence prompt",
      schedule: {
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        workspaceId: "workspace_1",
        prompt: "Edited future prompt",
      },
      turn: {
        id: "turn_admin_retry",
        source: "ADMIN_RETRY",
        clientTurnId,
        status: "COMPLETED",
      },
    });

    await controlPlane.performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RETRY_SCHEDULE_RUN",
      targetId: "run_1",
      reason: "Resume retry",
      operationId,
    });

    expect(scheduleRunFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "run_1",
          schedule: { sokoBotId: BOT_ID },
        },
      }),
    );
    expect(startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        clientTurnId,
        message: "Original occurrence prompt",
        adminScheduleReservation: {
          kind: "BOUND_REPLAY",
          runId: "run_1",
          boundTurnId: "turn_admin_retry",
          attempt: 3,
        },
      }),
    );
    expect(scheduleRunUpdateMock).not.toHaveBeenCalled();
  });

  it("fails stale retry replay after a later operation replaced its bound turn", async () => {
    const operationId = "operation_a";
    const existingIntent = {
      sokoBotId: BOT_ID,
      userId: "user_1",
      operatorId: "admin_1",
      action: "RETRY_SCHEDULE_RUN",
      targetId: "run_1",
      reason: "Resume retry A",
    };
    const controlPlane = new SokoBotControlPlane();
    const startTurn = vi.spyOn(controlPlane, "startTurn").mockResolvedValue({
      turnId: "turn_retry_a",
      sokoBotId: BOT_ID,
      sessionId: "session_retry_a",
      status: "FAILED",
      route: "DIRECT_RESPONSE",
      capabilities: [],
      duplicate: true,
    });
    botFindUniqueMock.mockResolvedValue(adminBot());
    adminActionFindUniqueMock.mockResolvedValue(existingIntent);
    adminActionFindFirstMock.mockResolvedValue(null);
    turnFindUniqueMock.mockResolvedValue({ id: "turn_retry_a" });
    scheduleRunFindFirstMock.mockResolvedValue({
      id: "run_1",
      status: "FAILED",
      attempt: 4,
      turnId: "turn_retry_b",
      prompt: "Original occurrence prompt",
      schedule: {
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        workspaceId: "workspace_1",
        prompt: "Edited future prompt",
      },
      turn: {
        id: "turn_retry_b",
        source: "ADMIN_RETRY",
        clientTurnId: "admin-schedule-retry:run_1:operation_b",
        status: "FAILED",
      },
    });

    await expect(
      controlPlane.performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RETRY_SCHEDULE_RUN",
        targetId: "run_1",
        reason: "Resume retry A",
        operationId,
      }),
    ).rejects.toThrow("superseded by a later retry");

    expect(startTurn).not.toHaveBeenCalled();
    expect(scheduleRunUpdateManyMock).not.toHaveBeenCalled();
    expect(adminActionCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          operationId,
          status: "FAILED",
        }),
      }),
    );
  });

  it("replays an admin retry after crashing between atomic turn binding and success audit", async () => {
    const operationId = "operation_crash_window";
    const clientTurnId = `admin-schedule-retry:run_1:${adminRetryOperationKey(operationId)}`;
    const existingIntent = {
      sokoBotId: BOT_ID,
      userId: "user_1",
      operatorId: "admin_1",
      action: "RETRY_SCHEDULE_RUN",
      targetId: "run_1",
      reason: "Retry after crash",
    };
    let scheduleRun = {
      id: "run_1",
      status: "FAILED",
      attempt: 2,
      turnId: "turn_original",
      prompt: "Original occurrence prompt",
      schedule: {
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        workspaceId: "workspace_1",
        prompt: "Edited future prompt",
      },
      turn: {
        id: "turn_original",
        source: "SCHEDULE",
        clientTurnId: "schedule:schedule_1:original",
        status: "FAILED",
      },
    };
    let durableRetryTurn: { id: string } | null = null;
    scheduleRunFindFirstMock.mockImplementation(async () => scheduleRun);
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockImplementation(async () => durableRetryTurn);
    adminActionFindUniqueMock.mockResolvedValue(null);
    adminActionFindFirstMock.mockResolvedValue(null);
    const controlPlane = new SokoBotControlPlane();
    const startTurn = vi
      .spyOn(controlPlane, "startTurn")
      .mockImplementationOnce(async () => {
        durableRetryTurn = { id: "turn_admin_retry" };
        scheduleRun = {
          ...scheduleRun,
          status: "RUNNING",
          attempt: 3,
          turnId: "turn_admin_retry",
          turn: {
            id: "turn_admin_retry",
            source: "ADMIN_RETRY",
            clientTurnId,
            status: "RUNNING",
          },
        };
        return {
          turnId: "turn_admin_retry",
          sokoBotId: BOT_ID,
          sessionId: "session_admin_retry",
          status: "RUNNING",
          route: "DIRECT_RESPONSE",
          capabilities: [],
          duplicate: false,
        };
      })
      .mockResolvedValueOnce({
        turnId: "turn_admin_retry",
        sokoBotId: BOT_ID,
        sessionId: "session_admin_retry",
        status: "RUNNING",
        route: "DIRECT_RESPONSE",
        capabilities: [],
        duplicate: true,
      });
    let successAuditAttempts = 0;
    adminActionCreateMock.mockImplementation(async ({ data }) => {
      if (data.status === "SUCCEEDED" && successAuditAttempts++ === 0) {
        throw new Error("process crashed before success audit commit");
      }
      return data;
    });

    const actionInput = {
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "RETRY_SCHEDULE_RUN" as const,
      targetId: "run_1",
      reason: "Retry after crash",
      operationId,
    };
    await expect(controlPlane.performAdminAction(actionInput)).rejects.toThrow(
      "process crashed before success audit commit",
    );

    adminActionFindUniqueMock.mockResolvedValue(existingIntent);
    adminActionFindFirstMock.mockResolvedValue(null);
    await controlPlane.performAdminAction(actionInput);

    expect(startTurn).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        clientTurnId,
        adminScheduleReservation: expect.objectContaining({
          kind: "TERMINAL",
          previousTurnId: "turn_original",
        }),
      }),
    );
    expect(startTurn).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        clientTurnId,
        adminScheduleReservation: {
          kind: "BOUND_REPLAY",
          runId: "run_1",
          boundTurnId: "turn_admin_retry",
          attempt: 3,
        },
      }),
    );
    expect(
      adminActionCreateMock.mock.calls.filter(
        ([argument]) => argument.data.status === "FAILED",
      ),
    ).toHaveLength(0);
    expect(scheduleRunUpdateMock).not.toHaveBeenCalled();
  });

  it("records a deterministic admin retry failure when no retry turn was reserved", async () => {
    const controlPlane = new SokoBotControlPlane();
    vi.spyOn(controlPlane, "startTurn").mockRejectedValue(
      new Error("insufficient credits before reservation"),
    );
    botFindUniqueMock.mockResolvedValue(adminBot());
    turnFindUniqueMock.mockResolvedValue(null);
    adminActionFindUniqueMock.mockResolvedValue(null);
    adminActionFindFirstMock.mockResolvedValue(null);
    scheduleRunFindFirstMock.mockResolvedValue({
      id: "run_1",
      status: "FAILED",
      attempt: 2,
      turnId: "turn_original",
      prompt: "Original occurrence prompt",
      schedule: {
        sokoBotId: BOT_ID,
        requestedByUserId: "user_1",
        workspaceId: "workspace_1",
        prompt: "Edited future prompt",
      },
      turn: {
        id: "turn_original",
        source: "SCHEDULE",
        clientTurnId: "schedule:schedule_1:original",
        status: "FAILED",
      },
    });

    await expect(
      controlPlane.performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "RETRY_SCHEDULE_RUN",
        targetId: "run_1",
        reason: "Retry after funding",
        operationId: "operation_prefailure",
      }),
    ).rejects.toThrow("insufficient credits before reservation");

    expect(
      adminActionCreateMock.mock.calls.map(
        ([argument]) => argument.data.status,
      ),
    ).toEqual(["ATTEMPTED", "FAILED"]);
  });

  it("settles an expired turn and its linked schedule run once", async () => {
    turnFindFirstMock.mockResolvedValue({
      id: "turn_1",
      requestedByUserId: "user_1",
      sokoBotId: BOT_ID,
      workspaceId: "01960001-0001-7001-8001-000000000004",
      eveSessionId: null,
      eveTurnId: null,
    });
    turnFindUniqueMock.mockResolvedValue({
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      eveSessionId: "session_1",
      startedAt: new Date(Date.now() - 5_000),
      costUsdMicros: 0n,
      status: "RUNNING",
      leaseToken: "lease_1",
      scheduleRun: {
        id: "01960001-0001-7001-8001-000000000002",
        scheduleId: "01960001-0001-7001-8001-000000000003",
        status: "RUNNING",
        attempt: 2,
        leaseToken: "run_lease_2",
      },
    });
    turnUpdateManyMock.mockResolvedValue({ count: 1 });
    botUpdateManyMock.mockResolvedValue({ count: 1 });
    scheduleRunUpdateManyMock.mockResolvedValue({ count: 1 });
    scheduleUpdateMock.mockResolvedValue({});

    const settled = await new SokoBotControlPlane().expireTurn("turn_1");

    expect(settled).toBe(true);
    expect(turnFindFirstMock.mock.calls[0]?.[0]?.where).toStrictEqual({
      id: "turn_1",
      status: { in: ["QUEUED", "STARTING", "RUNNING", "CANCEL_REQUESTED"] },
    });
    expect(transactionMock).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
    expect(turnUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          errorKind: "turn_deadline_exceeded",
          leaseToken: null,
          leaseExpiresAt: null,
        }),
      }),
    );
    expect(scheduleRunUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "01960001-0001-7001-8001-000000000002",
          status: "RUNNING",
          attempt: 2,
          leaseToken: "run_lease_2",
        },
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    // A turn past its deadline is the platform's failure, not the schedule's.
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
    // The turn cost nothing, so settling it never checks the balance.
    expect(notifyLowBalanceAfterChargeMock).not.toHaveBeenCalled();
  });

  function stubTurnForExpiry() {
    const turn = {
      id: "turn_1",
      sokoBotId: BOT_ID,
      workspaceId: "workspace_1",
      requestedByUserId: "user_1",
      eveSessionId: "session_1",
      startedAt: new Date(Date.now() - 5_000),
      costUsdMicros: 0n,
      status: "RUNNING",
      leaseToken: "lease_1",
      scheduleRun: null,
    };
    turnFindFirstMock.mockResolvedValue(turn);
    turnFindUniqueMock.mockResolvedValue(turn);
  }

  it("checks the owner's wallet for a low balance after a charged turn settled", async () => {
    stubTurnForExpiry();
    turnUpdateManyMock.mockResolvedValue({ count: 1 });
    botUpdateManyMock.mockResolvedValue({ count: 1 });
    recordUsageMock.mockResolvedValue({
      chargedCents: 5n,
      expectedCents: 5n,
      shortfall: false,
      organizationId: null,
      cusoProjectId: null,
    });
    let insideTransaction = false;
    let notifiedInsideTransaction: boolean | null = null;
    transactionMock.mockImplementation(
      async (
        callback: (tx: ReturnType<typeof transactionClient>) => unknown,
      ) => {
        insideTransaction = true;
        try {
          return await callback(transactionClient());
        } finally {
          insideTransaction = false;
        }
      },
    );
    notifyLowBalanceAfterChargeMock.mockImplementationOnce(async () => {
      notifiedInsideTransaction = insideTransaction;
    });

    const settled = await new SokoBotControlPlane().expireTurn("turn_1");

    expect(settled).toBe(true);
    // After the transaction, on the wallet the turn was charged to.
    expect(notifiedInsideTransaction).toBe(false);
    expect(notifyLowBalanceAfterChargeMock).toHaveBeenCalledWith(
      {
        userId: "user_1",
        organizationId: null,
      },
      expect.objectContaining({ network: "mainnet" }),
    );
  });

  it("checks the wallet for a charge that committed even when settlement lost its lease", async () => {
    stubTurnForExpiry();
    turnUpdateManyMock.mockResolvedValue({ count: 0 });
    recordUsageMock.mockResolvedValue({
      chargedCents: 5n,
      expectedCents: 5n,
      shortfall: false,
      organizationId: null,
      cusoProjectId: null,
    });

    const settled = await new SokoBotControlPlane().expireTurn("turn_1");

    expect(settled).toBe(false);
    expect(notifyLowBalanceAfterChargeMock).toHaveBeenCalledWith(
      {
        userId: "user_1",
        organizationId: null,
      },
      expect.objectContaining({ network: "mainnet" }),
    );
  });

  it("checks the Organization wallet a turn in an Organization workspace drew on", async () => {
    stubTurnForExpiry();
    turnUpdateManyMock.mockResolvedValue({ count: 1 });
    botUpdateManyMock.mockResolvedValue({ count: 1 });
    recordUsageMock.mockResolvedValue({
      chargedCents: 5n,
      expectedCents: 5n,
      shortfall: false,
      organizationId: "org_1",
      cusoProjectId: null,
    });

    await new SokoBotControlPlane().expireTurn("turn_1");

    // Not the member's personal wallet: a new Organization owner has none,
    // and was told "0 left" while the Organization held 249 credits.
    expect(notifyLowBalanceAfterChargeMock).toHaveBeenCalledWith(
      {
        userId: "user_1",
        organizationId: "org_1",
      },
      expect.objectContaining({ network: "mainnet" }),
    );
    expect(notifyCusoLowCreditsAfterChargeMock).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty pool and a healthy Project balance", "plenty"],
    ["a low Project balance", "low"],
  ])(
    "sends no pool notice for a Cuso's charge paid from his Project credits, with %s",
    async () => {
      stubTurnForExpiry();
      turnUpdateManyMock.mockResolvedValue({ count: 1 });
      botUpdateManyMock.mockResolvedValue({ count: 1 });
      recordUsageMock.mockResolvedValue({
        chargedCents: 5n,
        expectedCents: 5n,
        shortfall: false,
        organizationId: "org_1",
        cusoProjectId: "01960001-0001-7001-8001-0000000000aa",
      });

      await new SokoBotControlPlane().expireTurn("turn_1");

      // The only low-credit notice sends him to Sokosumi's pool top-up,
      // which CMO does not offer; his Project's notice belongs to CMO.
      expect(notifyLowBalanceAfterChargeMock).not.toHaveBeenCalled();
      // His own notice instead, on his Project, after the charge committed.
      expect(notifyCusoLowCreditsAfterChargeMock).toHaveBeenCalledWith(
        "01960001-0001-7001-8001-0000000000aa",
        expect.objectContaining({ network: "mainnet" }),
      );
    },
  );

  it("sends a Cuso in free hiring no low-credit notice, because nothing was charged", async () => {
    stubTurnForExpiry();
    turnUpdateManyMock.mockResolvedValue({ count: 1 });
    botUpdateManyMock.mockResolvedValue({ count: 1 });
    recordUsageMock.mockResolvedValue({
      chargedCents: 0n,
      expectedCents: 5n,
      shortfall: false,
      organizationId: null,
      cusoProjectId: "01960001-0001-7001-8001-0000000000aa",
    });

    await new SokoBotControlPlane().expireTurn("turn_1");

    expect(notifyCusoLowCreditsAfterChargeMock).not.toHaveBeenCalled();
    expect(notifyLowBalanceAfterChargeMock).not.toHaveBeenCalled();
  });

  it("claims a fresh lease to settle a no-session cancellation", async () => {
    transactionQueryRawMock.mockResolvedValueOnce([
      { network: "mainnet", preprodGeneration: null },
    ]);
    turnFindUniqueMock.mockImplementation(async () => ({
      sokoBotId: BOT_ID,
      requestedByUserId: "user_1",
      eveSessionId: null,
      startedAt: null,
      costUsdMicros: 0n,
      status: "CANCEL_REQUESTED",
      leaseToken: turnUpdateManyMock.mock.calls[0]?.[0].data.leaseToken,
      cancellationRequestedAt: new Date(),
      scheduleRun: null,
    }));

    const settled =
      await new SokoBotControlPlane().settleUndeliverableCancellation(
        "turn_cancelled_before_acceptance",
      );

    expect(settled).toBe(true);
    expect(turnUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "turn_cancelled_before_acceptance",
          leaseToken: expect.any(String),
          eveSessionId: null,
        }),
        data: expect.objectContaining({ status: "CANCELLED" }),
      }),
    );
  });
});

describe("updateVersion", () => {
  it("never lets a member move Cuso off CMO's version", async () => {
    // The member reaches Cuso (a shared bot) by id, like any member may.
    botFindFirstMock.mockResolvedValueOnce(
      adminBot({
        userId: null,
        versionId: CMO_SOKO_BOT_VERSION_ID,
        workspace: { organizationId: "org_1" },
      }),
    );
    await expect(
      new SokoBotControlPlane().updateVersion(
        "member_1",
        "workspace_1",
        "v19",
        { allowUnpromoted: false },
        { kind: "id", sokoBotId: BOT_ID },
      ),
    ).rejects.toThrow("CMO's own version");
  });

  it("writes off Cuso's Project credits when the admin lab moves him off CMO", async () => {
    vi.clearAllMocks();
    botFindFirstMock.mockResolvedValueOnce(
      adminBot({
        userId: null,
        versionId: CMO_SOKO_BOT_VERSION_ID,
        workspace: { organizationId: "org_1" },
      }),
    );
    botUpdateManyMock.mockResolvedValue({ count: 1 });

    await new SokoBotControlPlane().updateVersion(
      "admin_1",
      "workspace_1",
      "v19",
      { allowUnpromoted: true },
      { kind: "id", sokoBotId: BOT_ID },
    );

    expect(forfeitIfLeavingCmoMock).toHaveBeenCalledExactlyOnceWith(
      BOT_ID,
      "v19",
      expect.objectContaining({ sokoBot: expect.any(Object) }),
    );
    expect(forfeitIfLeavingCmoMock.mock.invocationCallOrder[0]).toBeLessThan(
      botUpdateManyMock.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("ends Cuso's subscription before the admin lab's version change, and changes nothing when Polar refuses", async () => {
    vi.clearAllMocks();
    const cuso = adminBot({
      userId: null,
      versionId: CMO_SOKO_BOT_VERSION_ID,
      workspace: { organizationId: "org_1" },
    });
    botFindFirstMock.mockResolvedValue(cuso);
    botUpdateManyMock.mockResolvedValue({ count: 1 });
    const move = () =>
      new SokoBotControlPlane().updateVersion(
        "admin_1",
        "workspace_1",
        "v19",
        { allowUnpromoted: true },
        { kind: "id", sokoBotId: BOT_ID },
      );

    await move();

    expect(revokeSubscriptionIfLeavingCmoMock).toHaveBeenCalledExactlyOnceWith(
      BOT_ID,
      "v19",
    );
    expect(
      revokeSubscriptionIfLeavingCmoMock.mock.invocationCallOrder[0],
    ).toBeLessThan(forfeitIfLeavingCmoMock.mock.invocationCallOrder[0] ?? 0);

    vi.clearAllMocks();
    botFindFirstMock.mockResolvedValue(cuso);
    revokeSubscriptionIfLeavingCmoMock.mockRejectedValueOnce(
      new Error("polar refused"),
    );

    await expect(move()).rejects.toThrow("polar refused");

    expect(forfeitIfLeavingCmoMock).not.toHaveBeenCalled();
    expect(botUpdateManyMock).not.toHaveBeenCalled();
  });
});

describe("SET_VERSION and fleet migration", () => {
  beforeEach(() => {
    getEnvMock.mockReturnValue({
      SOKO_BOT_PROACTIVE_PAUSED: false,
      SOKO_BOT_ANNOUNCEMENT_BOT_IDS: [],
      SOKO_BOT_ENABLED: true,
    });
    adminActionFindUniqueMock.mockResolvedValue(null);
    transactionMock.mockImplementation(
      async (callback: (tx: ReturnType<typeof transactionClient>) => unknown) =>
        callback(transactionClient()),
    );
  });

  it("moves one bot and records where it came from", async () => {
    let state = adminBot({ versionId: "v14" });
    botFindUniqueMock.mockImplementation(async () => state);
    botUpdateMock.mockImplementation(async ({ data }) => {
      state = { ...state, ...data };
      return state;
    });

    await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "SET_VERSION",
      versionId: "v16",
      reason: "Fleet is two versions behind",
      operationId: "fleet-v16",
    });

    expect(state.versionId).toBe("v16");
    // Nothing else on the snapshot changes, so without the version on it the
    // audit row would record a move from and to the same apparent state.
    const audit = adminActionCreateMock.mock.calls.at(-1)?.[0]?.data;
    expect(audit).toMatchObject({ status: "SUCCEEDED", targetId: "v16" });
    expect(audit.before).toMatchObject({ versionId: "v14" });
    expect(audit.after).toMatchObject({ versionId: "v16" });
  });

  it("keeps a note for a Cuso's members on the audit row and changes nothing", async () => {
    botFindUniqueMock.mockResolvedValue(
      adminBot({ userId: null, versionId: CMO_SOKO_BOT_VERSION_ID }),
    );
    const notice = { title: "We updated your plan", lines: ["One line."] };

    await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "NOTIFY_OWNER",
      notice,
      reason: "Tell the owner",
      operationId: "note-1",
    });

    const audit = adminActionCreateMock.mock.calls.at(-1)?.[0]?.data;
    expect(audit).toMatchObject({ status: "SUCCEEDED", after: { notice } });
    expect(botUpdateMock).not.toHaveBeenCalled();
  });

  it("refuses a note for a bot that is not a Cuso", async () => {
    botFindUniqueMock.mockResolvedValue(adminBot({ versionId: "v16" }));
    await expect(
      new SokoBotControlPlane().performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "NOTIFY_OWNER",
        notice: { title: "Hi", lines: ["One line."] },
        reason: "Tell the owner",
        operationId: "note-2",
      }),
    ).rejects.toThrow("Only a Cuso can show a notice");
    const audit = adminActionCreateMock.mock.calls.at(-1)?.[0]?.data;
    expect(audit).toMatchObject({ status: "FAILED" });
  });

  it("writes off Cuso's Project credits when he moves to a version outside CMO", async () => {
    botFindUniqueMock.mockResolvedValue(
      adminBot({ userId: null, versionId: CMO_SOKO_BOT_VERSION_ID }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));

    await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "SET_VERSION",
      versionId: "v16",
      reason: "Move Cuso to the assistant",
      operationId: "cuso-off-cmo",
    });

    // In the version change's transaction, before the write: the helper
    // still reads him as a live Cuso.
    expect(forfeitIfLeavingCmoMock).toHaveBeenCalledExactlyOnceWith(
      BOT_ID,
      "v16",
      expect.objectContaining({ sokoBot: expect.any(Object) }),
    );
    expect(forfeitIfLeavingCmoMock.mock.invocationCallOrder[0]).toBeLessThan(
      botUpdateMock.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("ends Cuso's subscription before SET_VERSION, and changes nothing when Polar refuses", async () => {
    botFindUniqueMock.mockResolvedValue(
      adminBot({ userId: null, versionId: CMO_SOKO_BOT_VERSION_ID }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));
    const move = (operationId: string) =>
      new SokoBotControlPlane().performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "SET_VERSION",
        versionId: "v16",
        reason: "Move Cuso to the assistant",
        operationId,
      });

    await move("cuso-off-cmo-revoke");

    expect(revokeSubscriptionIfLeavingCmoMock).toHaveBeenCalledExactlyOnceWith(
      BOT_ID,
      "v16",
    );
    expect(
      revokeSubscriptionIfLeavingCmoMock.mock.invocationCallOrder[0],
    ).toBeLessThan(forfeitIfLeavingCmoMock.mock.invocationCallOrder[0] ?? 0);

    vi.clearAllMocks();
    revokeSubscriptionIfLeavingCmoMock.mockRejectedValueOnce(
      new Error("polar refused"),
    );

    await expect(move("cuso-off-cmo-refused")).rejects.toThrow("polar refused");

    expect(forfeitIfLeavingCmoMock).not.toHaveBeenCalled();
    expect(botUpdateMock).not.toHaveBeenCalled();
  });

  it("asks the write-off about a move between CMO versions too", async () => {
    botFindUniqueMock.mockResolvedValue(
      adminBot({ userId: null, versionId: CMO_SOKO_BOT_VERSION_ID }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));

    await new SokoBotControlPlane().performAdminAction({
      sokoBotId: BOT_ID,
      operatorId: "admin_1",
      action: "SET_VERSION",
      versionId: CMO_SOKO_BOT_VERSION_IDS.at(-1) as string,
      reason: "Next CMO version",
      operationId: "cuso-cmo-to-cmo",
    });

    expect(botUpdateMock).toHaveBeenCalled();
    // The helper keeps the credits for a CMO version (its own test).
    expect(forfeitIfLeavingCmoMock).toHaveBeenCalledWith(
      BOT_ID,
      CMO_SOKO_BOT_VERSION_IDS.at(-1),
      expect.any(Object),
    );
  });

  it("refuses an unknown version before it writes an intent", async () => {
    // An ATTEMPTED row for a version that does not exist is an outbox entry
    // no retry could ever complete.
    botFindUniqueMock.mockResolvedValue(adminBot({ versionId: "v14" }));
    authoredVersionFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotControlPlane().performAdminAction({
        sokoBotId: BOT_ID,
        operatorId: "admin_1",
        action: "SET_VERSION",
        versionId: "v99-does-not-exist",
        reason: "Typo",
        operationId: "fleet-typo",
      }),
    ).rejects.toThrow(/Unknown Soko Bot version/);
    expect(adminActionCreateMock).not.toHaveBeenCalled();
  });

  it("skips bots already on the version and keeps going past a failure", async () => {
    const stuck = "01960001-0001-7001-8001-0000000000ff";
    botFindManyMock.mockResolvedValue([
      { id: BOT_ID, versionId: "v14" },
      { id: "01960001-0001-7001-8001-0000000000aa", versionId: "v16" },
      { id: stuck, versionId: "v15" },
    ]);
    botFindUniqueMock.mockImplementation(async ({ where }) =>
      where.id === stuck ? null : adminBot({ id: where.id, versionId: "v14" }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));

    const result = await new SokoBotControlPlane().migrateVersions({
      operatorId: "admin_1",
      toVersionId: "v16",
      reason: "Bring the fleet onto the current prompt",
    });

    // One bot that cannot be moved must not strand the other thirty.
    expect(result).toMatchObject({
      total: 3,
      moved: 1,
      alreadyOnVersion: 1,
      failed: 1,
    });
    expect(result.failures[0]?.sokoBotId).toBe(stuck);
  });

  it("tells the owners of moved bots, and only them, what changed", async () => {
    const stuck = "01960001-0001-7001-8001-0000000000ff";
    const moving = "01960001-0001-7001-8001-0000000000aa";
    botFindManyMock.mockResolvedValue([
      { id: BOT_ID, versionId: "v19" },
      { id: moving, versionId: "v16" },
      { id: stuck, versionId: "v15" },
    ]);
    botFindUniqueMock.mockImplementation(async ({ where }) =>
      where.id === stuck ? null : adminBot({ id: where.id, versionId: "v16" }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));
    postOwnerNoticeMock.mockReset().mockResolvedValue({ messageId: "m1" });

    const result = await new SokoBotControlPlane().migrateVersions({
      operatorId: "admin_1",
      toVersionId: "v19",
      reason: "Move the fleet to Luna",
      notifyOwners: true,
    });

    expect(result).toMatchObject({ moved: 1, notified: 1, failed: 1 });
    // Not the bot already on v19, and not the one that failed to move.
    expect(postOwnerNoticeMock).toHaveBeenCalledExactlyOnceWith({
      sokoBotId: moving,
      content: expect.stringMatching(/^I've been updated to version v19\./),
      key: expect.stringMatching(new RegExp(`^version:.+:${moving}$`)),
    });
  });

  it("keeps a move whose notice could not be posted", async () => {
    botFindManyMock.mockResolvedValue([{ id: BOT_ID, versionId: "v16" }]);
    botFindUniqueMock.mockImplementation(async ({ where }) =>
      adminBot({ id: where.id, versionId: "v16" }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));
    postOwnerNoticeMock.mockReset().mockRejectedValue(new Error("Ably down"));
    const warnings = expectCoreLog(
      "warn",
      "Could not tell a Soko Bot's owner about its version move",
    );

    const result = await new SokoBotControlPlane().migrateVersions({
      operatorId: "admin_1",
      toVersionId: "v19",
      reason: "Move the fleet to Luna",
      notifyOwners: true,
    });

    expect(result).toMatchObject({ moved: 1, notified: 0, failed: 0 });
    expect(warnings[0]).toMatchObject({
      why: "Posting the version notice in the owner's chat failed",
    });
    expect(warnings[0]?.event).toMatchObject({
      operation: "soko_bot_turn",
      versionNoticeFailures: [
        { sokoBotId: expect.any(String), errorName: "Error" },
      ],
    });
  });

  it("names every bot whose notice could not be posted", async () => {
    botFindManyMock.mockResolvedValue([
      { id: "bot-a", versionId: "v16" },
      { id: "bot-b", versionId: "v16" },
    ]);
    botFindUniqueMock.mockImplementation(async ({ where }) =>
      adminBot({ id: where.id, versionId: "v16" }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));
    postOwnerNoticeMock.mockReset().mockRejectedValue(new Error("Ably down"));
    const warnings = expectCoreLog(
      "warn",
      "Could not tell a Soko Bot's owner about its version move",
      2,
    );
    // Both warnings sit on one event, the admin's migrate request.
    await inRequest(() =>
      new SokoBotControlPlane().migrateVersions({
        operatorId: "admin_1",
        toVersionId: "v19",
        reason: "Move the fleet to Luna",
        notifyOwners: true,
      }),
    );

    expect(warnings[0]?.event).toBe(warnings[1]?.event);
    expect(warnings[0]?.event.versionNoticeFailures).toEqual([
      { sokoBotId: "bot-a", errorName: "Error" },
      { sokoBotId: "bot-b", errorName: "Error" },
    ]);
  });

  it("rejects bulk migrations across CMO and Soko Bot profiles", async () => {
    await expect(
      new SokoBotControlPlane().migrateVersions({
        operatorId: "admin_1",
        fromVersionId: "cmo-v30",
        toVersionId: "v40",
        reason: "Should fail cross-profile guard",
      }),
    ).rejects.toThrow(/across CMO and Soko Bot profiles/);

    await expect(
      new SokoBotControlPlane().migrateVersions({
        operatorId: "admin_1",
        fromVersionId: "v40",
        toVersionId: "cmo-v32",
        reason: "Should fail cross-profile guard",
      }),
    ).rejects.toThrow(/across CMO and Soko Bot profiles/);
  });

  it("posts nothing unless asked to", async () => {
    botFindManyMock.mockResolvedValue([{ id: BOT_ID, versionId: "v16" }]);
    botFindUniqueMock.mockImplementation(async ({ where }) =>
      adminBot({ id: where.id, versionId: "v16" }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));
    postOwnerNoticeMock.mockReset();

    const result = await new SokoBotControlPlane().migrateVersions({
      operatorId: "admin_1",
      toVersionId: "v20",
      reason: "Quiet fix",
    });

    expect(result).toMatchObject({ moved: 1, notified: 0 });
    expect(postOwnerNoticeMock).not.toHaveBeenCalled();
  });

  it("always tells owners when their bot moves outside the EU", async () => {
    botFindManyMock.mockResolvedValue([{ id: BOT_ID, versionId: "v20" }]);
    botFindUniqueMock.mockImplementation(async ({ where }) =>
      adminBot({ id: where.id, versionId: "v20" }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));
    postOwnerNoticeMock.mockReset().mockResolvedValue({ messageId: "m1" });

    const result = await new SokoBotControlPlane().migrateVersions({
      operatorId: "admin_1",
      toVersionId: "v19",
      reason: "Move to Luna",
      notifyOwners: false,
    });

    expect(result).toMatchObject({ moved: 1, notified: 1 });
    expect(postOwnerNoticeMock.mock.calls[0][0].content).toMatch(
      /outside the EU/,
    );
  });

  it("does not tell owners when the move keeps them outside the EU", async () => {
    botFindManyMock.mockResolvedValue([
      { id: BOT_ID, versionId: "v19" },
      { id: "bot-eu", versionId: "v20" },
    ]);
    botFindUniqueMock.mockImplementation(async ({ where }) =>
      adminBot({ id: where.id, versionId: "v19" }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));
    postOwnerNoticeMock.mockReset().mockResolvedValue({ messageId: "m1" });

    const result = await new SokoBotControlPlane().migrateVersions({
      operatorId: "admin_1",
      toVersionId: "v21",
      reason: "Same models, new prompt",
      notifyOwners: false,
    });

    // v19 already ran outside the EU: only the bot leaving v20 (EU) hears.
    expect(result).toMatchObject({ moved: 2, notified: 1 });
    expect(postOwnerNoticeMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sokoBotId: "bot-eu" }),
    );
  });

  it("gives each bot its own operation id, fresh on every run", async () => {
    // Two rows per bot — the ATTEMPTED intent and the SUCCEEDED outcome —
    // sharing that bot's key, and a different key per bot. Fresh per run
    // matters more than stable: a bot that failed last time has a recorded
    // FAILED outcome, and reusing its key would replay that failure forever
    // instead of trying the bot again.
    botFindManyMock.mockResolvedValue([
      { id: BOT_ID, versionId: "v14" },
      { id: "01960001-0001-7001-8001-0000000000aa", versionId: "v14" },
    ]);
    botFindUniqueMock.mockImplementation(async ({ where }) =>
      adminBot({ id: where.id, versionId: "v14" }),
    );
    botUpdateMock.mockImplementation(async ({ data }) => ({
      ...adminBot(),
      ...data,
    }));

    const migrate = () =>
      new SokoBotControlPlane().migrateVersions({
        operatorId: "admin_1",
        toVersionId: "v16",
        reason: "Bring the fleet onto the current prompt",
      });

    await migrate();
    const firstRun = adminActionCreateMock.mock.calls.map(
      (call) => call[0].data.operationId,
    );
    adminActionCreateMock.mockClear();
    await migrate();
    const secondRun = adminActionCreateMock.mock.calls.map(
      (call) => call[0].data.operationId,
    );

    expect(new Set(firstRun).size).toBe(2);
    expect(new Set(secondRun).size).toBe(2);
    for (const key of secondRun) {
      expect(firstRun).not.toContain(key);
    }
  });

  it("counts every failure but only names a bounded sample", async () => {
    // The response schema caps the list. Without the cap here, a run where
    // everything failed would throw while parsing its own result, after the
    // bots it did move were already committed.
    const bots = Array.from({ length: 150 }, (_, index) => ({
      id: `01960001-0001-7001-8001-${String(index).padStart(12, "0")}`,
      versionId: "v14",
    }));
    botFindManyMock.mockResolvedValue(bots);
    botFindUniqueMock.mockResolvedValue(null);

    const result = await new SokoBotControlPlane().migrateVersions({
      operatorId: "admin_1",
      toVersionId: "v16",
      reason: "Bring the fleet onto the current prompt",
    });

    expect(result.failed).toBe(150);
    expect(result.failures).toHaveLength(100);
  });

  it("counts versions across the fleet, not one page of it", async () => {
    botGroupByMock.mockResolvedValue([
      { versionId: "v14", _count: { _all: 12 } },
      { versionId: "v16", _count: { _all: 19 } },
      { versionId: null, _count: { _all: 3 } },
    ]);

    // Most bots first, and a bot with no pinned version is not a version.
    expect(await new SokoBotControlPlane().versionUsage()).toEqual([
      { versionId: "v16", count: 19 },
      { versionId: "v14", count: 12 },
    ]);
  });

  it("leaves eval lanes out of version counts and fleet moves", async () => {
    const db = (await import("@/lib/db/prisma")).default as unknown as Record<
      string,
      unknown
    >;
    db.evalLane = {
      findMany: vi
        .fn()
        .mockResolvedValue([{ workspaceId: "ws_eval", cusoProjectId: null }]),
    };
    try {
      botGroupByMock.mockResolvedValue([]);
      botFindManyMock.mockResolvedValue([]);

      await new SokoBotControlPlane().versionUsage();
      await new SokoBotControlPlane().migrateVersions({
        operatorId: "admin_1",
        toVersionId: "v16",
        reason: "Move the fleet",
      });

      expect(botGroupByMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            workspaceId: { notIn: ["ws_eval"] },
          }),
        }),
      );
      // The move resolves lanes in its own query, never from a list read
      // earlier (PostgreSQL proof in soko-bot-fleet-move.postgres.test.ts).
      const [strings] = fleetSelectionMock.mock.lastCall ?? [];
      expect((strings as string[]).join("?")).toMatch(
        /NOT EXISTS \(\s*SELECT 1 FROM \?/,
      );
    } finally {
      delete db.evalLane;
    }
  });
});

describe("reading a turn through the caller's own bot", () => {
  it("never returns a shared bot's turn the caller once asked", async () => {
    turnFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotControlPlane(runtimeWithReset(vi.fn())).getTurn(
        "member_1",
        "turn_1",
      ),
    ).rejects.toThrow();
    expect(turnFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "turn_1",
          requestedByUserId: "member_1",
          sokoBot: { userId: "member_1" },
        },
      }),
    );
  });
});

describe("safeEventProjection", () => {
  it("never stores half an emoji or a NUL, which Postgres refuses", () => {
    // The 800-character limit keeps 799: the emoji's first half.
    const cut = safeEventProjection("message.completed", {
      message: `${"a".repeat(798)}🍝 and more`,
    });
    expect(cut.summary.isWellFormed()).toBe(true);
    const nul = safeEventProjection("message.completed", {
      message: "Hiltl\u0000 since 1898",
    });
    expect(nul.summary).toBe("Hiltl since 1898");
  });
});
