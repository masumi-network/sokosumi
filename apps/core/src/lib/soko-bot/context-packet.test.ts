import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";
import { expectCoreLog } from "@/test/core-log";

const {
  agentCountMock,
  agentFindManyMock,
  billingMock,
  brandBrainFindUniqueMock,
  coworkerCountMock,
  coworkerFindManyMock,
  creditCostFindManyMock,
  jobCountMock,
  jobFindManyMock,
  memoryFindFirstMock,
  networkQueryRawMock,
  pendingDecisionCountMock,
  pendingDecisionFindManyMock,
  projectCountMock,
  projectFindManyMock,
  recentTurnCountMock,
  recentTurnFindManyMock,
  sharedLayout,
  sokoBotFindUniqueMock,
  taskCountMock,
  taskFindManyMock,
  transactionMock,
  userFindUniqueOrThrowMock,
  userFindUniqueMock,
  workspaceFindFirstMock,
} = vi.hoisted(() => ({
  sokoBotFindUniqueMock: vi.fn(),
  agentCountMock: vi.fn(),
  agentFindManyMock: vi.fn(),
  billingMock: vi.fn(),
  brandBrainFindUniqueMock: vi.fn(),
  coworkerCountMock: vi.fn(),
  coworkerFindManyMock: vi.fn(),
  creditCostFindManyMock: vi.fn(),
  jobCountMock: vi.fn(),
  jobFindManyMock: vi.fn(),
  memoryFindFirstMock: vi.fn(),
  networkQueryRawMock: vi.fn(),
  pendingDecisionCountMock: vi.fn(),
  pendingDecisionFindManyMock: vi.fn(),
  projectCountMock: vi.fn(),
  projectFindManyMock: vi.fn(),
  recentTurnCountMock: vi.fn(),
  recentTurnFindManyMock: vi.fn(),
  sharedLayout: { value: true },
  taskCountMock: vi.fn(),
  taskFindManyMock: vi.fn(),
  transactionMock: vi.fn(),
  userFindUniqueOrThrowMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  workspaceFindFirstMock: vi.fn(),
}));

vi.mock("@/lib/db/network-scope", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/db/network-scope")>();
  return {
    ...actual,
    networkUsesSharedSchema: () => sharedLayout.value,
  };
});
vi.mock("@/lib/credits/funding", () => ({
  buildCreditsPayload: billingMock,
}));
vi.mock("@/lib/db/prisma", () => ({
  networkPrisma: () => ({
    $transaction: transactionMock,
    $queryRaw: networkQueryRawMock,
    agent: { count: agentCountMock, findMany: agentFindManyMock },
    creditCost: { findMany: creditCostFindManyMock },
    job: { count: jobCountMock, findMany: jobFindManyMock },
  }),
  default: {
    sokoBot: { findUnique: sokoBotFindUniqueMock },
    sokoBotNudge: { findMany: sokoBotNudgeFindManyMock },
    sokoBotIntegration: {
      findMany: sokoBotIntegrationFindManyMock,
    },
    sokoBotSchedule: { findUnique: sokoBotScheduleFindUniqueMock },
    brandBrain: { findUnique: brandBrainFindUniqueMock },
    coworker: { count: coworkerCountMock, findMany: coworkerFindManyMock },
    project: { count: projectCountMock, findMany: projectFindManyMock },
    sokoBotTurn: {
      count: recentTurnCountMock,
      findMany: recentTurnFindManyMock,
    },
    sokoBotMemoryRevision: { findFirst: memoryFindFirstMock },
    sokoBotPendingDecision: {
      count: pendingDecisionCountMock,
      findMany: pendingDecisionFindManyMock,
    },
    task: { count: taskCountMock, findMany: taskFindManyMock },
    user: {
      findUniqueOrThrow: userFindUniqueOrThrowMock,
      findUnique: userFindUniqueMock,
    },
    workspace: { findFirst: workspaceFindFirstMock },
  },
}));

const { loadCmoMarketingContextMock } = vi.hoisted(() => ({
  loadCmoMarketingContextMock: vi.fn(),
}));
vi.mock("@/services/cmo-context.service", () => ({
  loadCmoMarketingContext: loadCmoMarketingContextMock,
}));
vi.mock("@/services/cmo-strategy.service", () => ({
  cmoTurnExecutesPlan: () => false,
}));

vi.mock("@/services/soko-bot-integrations.service", () => ({
  resolveProvider: (id: string) => ({
    id,
    kinds: id === "gmail" ? ["email"] : [],
  }),
}));

import {
  ContextPacketBuilder,
  SCHEDULED_RUN_OWNER_REPORT_HINT,
  SOKO_BOT_CONTEXT_PACKET_MAX_BYTES,
  scheduledRunOwnerReportHint,
  scheduledRunTaskCapabilityHint,
  triggerHints,
} from "./context-packet";

const {
  sokoBotNudgeFindManyMock,
  sokoBotIntegrationFindManyMock,
  sokoBotScheduleFindUniqueMock,
} = vi.hoisted(() => ({
  sokoBotNudgeFindManyMock: vi.fn(),
  sokoBotIntegrationFindManyMock: vi.fn(),
  sokoBotScheduleFindUniqueMock: vi.fn(),
}));

const NOW = new Date("2026-08-18T10:00:00.000Z");
const EARLIER = new Date("2026-08-17T10:00:00.000Z");
const LATER = new Date("2026-08-19T10:00:00.000Z");

const CLASSIFICATION = {
  schemaVersion: 1 as const,
  route: "MANAGE_WORK" as const,
  confidence: 0.95,
  rationaleSummary: "User asked for status",
  requestedOutcome: "Summarize current work",
  candidateProjectIds: ["project-new"],
  candidateCoworkerIds: ["coworker-1"],
  candidateAgentIds: ["agent-1"],
  requiresClarification: false,
  requiresApproval: false,
};

function billingSummary() {
  return {
    spendable: 50,
    subscription: {
      plan: "starter",
      status: "active",
      credits: { total: 100, remaining: 40, used: 60 },
    },
    extra: {
      credits: { total: 10, remaining: 10, used: 0 },
      buckets: [],
      enterprise: null,
    },
    enterprise: null,
  };
}

function buildInput() {
  return {
    networkScope: createNetworkScope("mainnet"),
    userId: "user-1",
    sokoBotId: "01960001-0001-7001-8001-000000000001",
    workspaceId: "01960001-0001-7001-8001-000000000002",
    source: "CHAT" as const,
    classification: CLASSIFICATION,
    sharedScope: null,
  };
}

function project(id: string, briefing = "Project summary") {
  return {
    id,
    name: `Project ${id}`,
    briefing,
    updatedAt: NOW,
    _count: { tasks: 0, jobs: 0 },
  };
}

function task(id: string, description = "Task summary") {
  return {
    id,
    name: `Task ${id}`,
    description,
    status: "RUNNING",
    projectId: "project-new",
    assigneeId: "coworker-1",
    runAt: LATER,
    scheduleId: "schedule-1",
    updatedAt: NOW,
    events: [{ status: "RUNNING", comment: "Working", createdAt: NOW }],
    linksTo: [],
    _count: { linksTo: 0 },
  };
}

function coworker(id: string, description = "Coworker summary") {
  return {
    id,
    name: `Coworker ${id}`,
    caption: "Project specialist",
    description,
    capabilities: ["tasks", "chat"],
    isWhitelisted: false,
    assignments: [],
    workspaceAccess: [{ status: "GRANTED" }],
    vendor: { vendorGrants: [{ status: "PENDING" }] },
  };
}

function agent(id: string, description = "Agent summary") {
  return {
    id,
    name: `Agent ${id}`,
    summary: description,
    description: null,
    capabilityName: "Research",
    paymentType: "WEB3_CARDANO_V1",
    riskClassification: "MINIMAL",
    pricing: {
      pricingType: "FIXED",
      fixedPricing: { amounts: [{ amount: 2n, unit: "lovelace" }] },
    },
  };
}

function job(id: string, inputSchema = null as string | null) {
  return {
    id,
    name: `Job ${id}`,
    agentId: "agent-1",
    jobType: "PAID",
    projectId: "project-new",
    updatedAt: NOW,
    transaction: { amount: -30_000_000_000n },
    refundedTransactionId: null as string | null,
    createdAt: EARLIER,
    payByTime: null,
    submitResultTime: null,
    externalDisputeUnlockTime: null,
    purchase: { onChainStatus: "FUNDS_LOCKED", nextAction: "NONE" } as {
      onChainStatus: string | null;
      nextAction: string;
    } | null,
    events: [
      {
        status: "AWAITING_INPUT",
        input: null,
        inputSchema,
        createdAt: EARLIER,
      },
    ],
  };
}

function pendingDecision(id: string, reason = "Approval needed") {
  return {
    id,
    toolName: "hire_agent",
    reason,
    expiresAt: LATER,
    createdAt: NOW,
  };
}

function recentTurn(
  id: string,
  userMessage = "What changed?",
  finalAnswer = "Project shipped",
) {
  return {
    id,
    source: "CHAT",
    status: "COMPLETED",
    route: "DIRECT_RESPONSE",
    userMessage,
    finalAnswer,
    createdAt: EARLIER,
    completedAt: NOW,
  };
}

beforeEach(() => {
  loadCmoMarketingContextMock.mockResolvedValue(null);
  sokoBotNudgeFindManyMock.mockResolvedValue([]);
  sokoBotIntegrationFindManyMock.mockResolvedValue([{ provider: "gmail" }]);
  sokoBotScheduleFindUniqueMock.mockResolvedValue(null);
  vi.clearAllMocks();
  sharedLayout.value = true;
  networkQueryRawMock.mockResolvedValue([]);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);

  transactionMock.mockImplementation(
    async (queries: readonly Promise<unknown>[]) => await Promise.all(queries),
  );
  workspaceFindFirstMock.mockResolvedValue({
    id: buildInput().workspaceId,
    userId: null,
    organizationId: "organization-1",
    organization: {
      name: "Example Org",
      members: [{ role: "owner" }],
    },
  });
  userFindUniqueMock.mockResolvedValue({ name: "Patrick Tobler" });
  userFindUniqueOrThrowMock.mockResolvedValue({
    id: "user-1",
    name: "Ada",
    metadata: JSON.stringify({ locale: "de-CH", timezone: "Europe/Zurich" }),
  });
  sokoBotFindUniqueMock.mockResolvedValue({
    ingestTimezone: "America/Los_Angeles",
  });
  projectFindManyMock.mockResolvedValue([]);
  taskFindManyMock.mockResolvedValue([]);
  coworkerFindManyMock.mockResolvedValue([]);
  agentFindManyMock.mockResolvedValue([]);
  jobFindManyMock.mockResolvedValue([]);
  pendingDecisionFindManyMock.mockResolvedValue([]);
  recentTurnFindManyMock.mockResolvedValue([]);
  memoryFindFirstMock.mockResolvedValue(null);
  billingMock.mockResolvedValue(billingSummary());
  creditCostFindManyMock.mockResolvedValue([
    {
      id: "cost-1",
      createdAt: EARLIER,
      updatedAt: NOW,
      unit: "lovelace",
      centsPerUnit: 5_000_000_000n,
    },
  ]);
  projectCountMock.mockResolvedValue(0);
  taskCountMock.mockResolvedValue(0);
  coworkerCountMock.mockResolvedValue(0);
  agentCountMock.mockResolvedValue(0);
  jobCountMock.mockResolvedValue(0);
  pendingDecisionCountMock.mockResolvedValue(0);
  recentTurnCountMock.mockResolvedValue(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ContextPacketBuilder", () => {
  it("keeps Job reads on Prisma on today's layout", async () => {
    const input = buildInput();
    const networkTable = vi
      .spyOn(input.networkScope, "networkTable")
      .mockImplementation(() => {
        throw new Error("Split packet SQL called on today's layout");
      });

    await new ContextPacketBuilder().build(input);

    // Legacy (non-onDemand) packets run a single Prisma Job read.
    expect(jobFindManyMock).toHaveBeenCalledOnce();
    expect(jobCountMock).toHaveBeenCalledOnce();
    expect(networkTable).not.toHaveBeenCalled();
  });

  it("prioritizes exact referents while retaining recent related tasks within the cap", async () => {
    taskFindManyMock
      .mockResolvedValueOnce([task("referenced")])
      .mockResolvedValueOnce([
        task("referenced"),
        ...Array.from({ length: 24 }, (_, i) => task(`recent-${i}`)),
      ]);
    taskCountMock.mockResolvedValue(25);
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      referencedTaskIds: ["referenced"],
      audience: "TEAMMATE",
    });
    expect(result.packet.tasks).toHaveLength(24);
    expect(result.packet.tasks[0].id).toBe("referenced");
    expect(result.packet.tasks.some((task) => task.id === "recent-0")).toBe(
      true,
    );
    expect(taskFindManyMock).toHaveBeenCalledTimes(3);
    for (const [query] of taskFindManyMock.mock.calls)
      expect(query.where).toEqual(
        expect.objectContaining({
          workspaceId: buildInput().workspaceId,
          archivedAt: null,
          visibility: "PUBLIC",
        }),
      );
    expect(taskFindManyMock.mock.calls[1][0].where.id).toBeUndefined();
  });

  it("puts open work before this week's finished Tasks", async () => {
    taskFindManyMock
      .mockResolvedValueOnce([task("open")])
      .mockResolvedValueOnce([{ ...task("done"), status: "COMPLETED" }]);
    const result = await new ContextPacketBuilder().build(buildInput());
    expect(result.packet.tasks.map((item) => item.id)).toEqual([
      "open",
      "done",
    ]);
    const [openQuery, finishedQuery] = taskFindManyMock.mock.calls.map(
      ([query]) => query,
    );
    expect(openQuery.where.status).toEqual({
      notIn: ["COMPLETED", "FAILED", "CANCELED"],
    });
    expect(finishedQuery.where.status).toEqual({
      in: ["COMPLETED", "FAILED", "CANCELED"],
    });
    expect(finishedQuery.where.updatedAt.gte).toEqual(
      new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1_000),
    );
    expect(openQuery.take + finishedQuery.take).toBe(24);
  });

  it("gives the owner the bot's zone, from their browser at setup, when they saved none", async () => {
    userFindUniqueOrThrowMock.mockResolvedValue({
      id: "user-1",
      name: "Ada",
      metadata: null,
    });

    const result = await new ContextPacketBuilder().build(buildInput());

    expect(result.packet.actor.timezone).toBe("America/Los_Angeles");
    expect(sokoBotFindUniqueMock).toHaveBeenCalledWith({
      where: { id: buildInput().sokoBotId },
      select: { ingestTimezone: true },
    });
  });

  it("drops a bot zone that is not a real time zone", async () => {
    userFindUniqueOrThrowMock.mockResolvedValue({
      id: "user-1",
      name: "Ada",
      metadata: null,
    });
    sokoBotFindUniqueMock.mockResolvedValue({ ingestTimezone: "Mars/Base" });

    const result = await new ContextPacketBuilder().build(buildInput());

    expect(result.packet.actor.timezone).toBeNull();
  });

  it("leaves the marketplace out of turns that cannot hire", async () => {
    agentFindManyMock.mockResolvedValue([agent("agent-1")]);
    agentCountMock.mockResolvedValue(1);
    const result = await new ContextPacketBuilder().build(buildInput());
    expect(result.packet.agents).toEqual([]);
    expect(result.packet.counts.agents).toBe(1);
    expect(result.omissions.agents).toBe(1);
  });

  it("gives up the marketplace and old turns before the owner's Tasks", async () => {
    const longText = "x".repeat(1_900);
    taskFindManyMock.mockResolvedValue(
      Array.from({ length: 24 }, (_, index) => ({
        ...task(`task-${index}`, longText),
        events: [{ status: "RUNNING", comment: longText, createdAt: NOW }],
      })),
    );
    agentFindManyMock.mockResolvedValue(
      Array.from({ length: 24 }, (_, index) =>
        agent(`agent-${index}`, longText),
      ),
    );
    recentTurnFindManyMock.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) =>
        recentTurn(`turn-${index}`, longText, longText),
      ),
    );
    jobFindManyMock.mockResolvedValue(
      Array.from({ length: 24 }, (_, index) => job(`job-${index}`, longText)),
    );
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      classification: { ...CLASSIFICATION, route: "HIRE_AGENT" },
    });
    expect(result.byteSize).toBeLessThanOrEqual(
      SOKO_BOT_CONTEXT_PACKET_MAX_BYTES,
    );
    expect(result.packet.tasks).toHaveLength(24);
    expect(result.packet.agents.length).toBeLessThan(24);
    // Turns arrive newest first and are shown oldest first; the newest stays.
    const turns = result.packet.recentTurns;
    if (turns.length > 0) expect(turns.at(-1)?.id).toBe("turn-0");
  });

  it("fits Cuso's oversized marketing context instead of failing the turn (SOKOSUMI-CORE-5Y)", async () => {
    // A strategy request for one project failed every time: its marketing
    // context alone was past the packet's hard limit, and nothing shrank it.
    const shedLogs = expectCoreLog(
      "warn",
      "Soko Bot packet shed Cuso's marketing context to fit",
    );
    loadCmoMarketingContextMock.mockResolvedValue({
      brandBrain: { summary: "A shop", voice: "v".repeat(30_000) },
      strategy: {
        summary: "Plan",
        goals: Array.from({ length: 40 }, () => "g".repeat(800)),
      },
      organizer: { kind: "strategy", coreBytes: 1, pickedBytes: 1 },
    });
    const result = await new ContextPacketBuilder().build(buildInput());
    expect(result.byteSize).toBeLessThanOrEqual(
      SOKO_BOT_CONTEXT_PACKET_MAX_BYTES,
    );
    const marketing = result.packet.workspace.marketing as Record<
      string,
      unknown
    >;
    // What steers the turn stays; what went is named for a read tool.
    expect(marketing.organizer).toEqual({
      kind: "strategy",
      coreBytes: 1,
      pickedBytes: 1,
    });
    // Only the largest part had to go: the voice still fits.
    expect(marketing.storedNotShown).toEqual(["strategy.goals"]);
    expect(shedLogs[0]?.event).toMatchObject({
      operation: "soko_bot_packet_marketing_shed",
      shedSections: "strategy.goals",
    });
    expect(marketing.brandBrain).toEqual({
      summary: "A shop",
      voice: "v".repeat(30_000),
    });
  });

  it("keeps the last eight turns of the conversation even when Tasks must give way", async () => {
    const longText = "x".repeat(3_000);
    const blockers = Array.from({ length: 5 }, (_, index) => ({
      fromTask: { id: `blocker-${index}`, name: longText, status: "RUNNING" },
    }));
    taskFindManyMock.mockResolvedValue(
      Array.from({ length: 24 }, (_, index) => ({
        ...task(`task-${index}`, longText),
        events: [{ status: "RUNNING", comment: longText, createdAt: NOW }],
        linksTo: blockers,
        _count: { linksTo: 5 },
      })),
    );
    recentTurnFindManyMock.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) =>
        recentTurn(`turn-${index}`, longText, longText),
      ),
    );
    const result = await new ContextPacketBuilder().build(buildInput());
    expect(result.byteSize).toBeLessThanOrEqual(
      SOKO_BOT_CONTEXT_PACKET_MAX_BYTES,
    );
    // The bot can list Tasks again; it cannot read the conversation back.
    expect(result.packet.tasks.length).toBeLessThan(24);
    expect(result.packet.recentTurns.map((turn) => turn.id)).toEqual(
      Array.from({ length: 8 }, (_, index) => `turn-${7 - index}`),
    );
  });

  it("keeps the newest reply long enough to hold the question it ended with", async () => {
    const long = `${"Research. ".repeat(150)}Want me to replace the row?`;
    // Newest first, as the query returns them.
    recentTurnFindManyMock.mockResolvedValue([
      recentTurn("turn-new", "Update the file", long),
      recentTurn("turn-old", "Earlier", long),
    ]);
    const result = await new ContextPacketBuilder().build(buildInput());
    const [older, newest] = result.packet.recentTurns;
    expect(newest?.finalAnswer).toContain("Want me to replace the row?");
    expect(String(older?.finalAnswer).length).toBeLessThanOrEqual(600);
  });

  it("adds bounded operational, availability, pricing, input, and billing context", async () => {
    const blocker = {
      id: "blocker-1",
      name: "Dependency task",
      status: "RUNNING",
    };
    const runningTask = {
      ...task("task-running"),
      linksTo: [{ fromTask: blocker }],
      _count: { linksTo: 2 },
    };
    const completedTask = {
      ...task("task-completed"),
      status: "COMPLETED",
      events: [{ status: "COMPLETED", comment: "Done", createdAt: EARLIER }],
    };
    const currentProject = {
      ...project("project-new"),
      _count: { tasks: 2, jobs: 1 },
    };

    projectFindManyMock.mockResolvedValue([
      currentProject,
      project("project-old"),
    ]);
    taskFindManyMock.mockResolvedValue([runningTask, completedTask]);
    coworkerFindManyMock.mockResolvedValue([
      {
        ...coworker("coworker-1"),
        assignments: [{ id: "assignment-1" }],
      },
    ]);
    agentFindManyMock.mockResolvedValue([agent("agent-1")]);
    jobFindManyMock.mockResolvedValue([
      job("job-1", '{"input_data":[{"id":"brief","type":"string"}]}'),
    ]);
    pendingDecisionFindManyMock.mockResolvedValue([
      pendingDecision("decision-1"),
    ]);
    recentTurnFindManyMock.mockResolvedValue([
      recentTurn("turn-new", "Latest request", "Latest answer"),
      recentTurn("turn-old", "Earlier request", "Earlier answer"),
    ]);
    memoryFindFirstMock.mockResolvedValue({
      id: "memory-1",
      version: 3,
      hash: "memory-hash",
      markdown: "# Soko Bot memory\n\n## Active goals\n- Ship project",
    });
    projectCountMock.mockResolvedValue(2);
    taskCountMock.mockResolvedValue(2);
    coworkerCountMock.mockResolvedValue(1);
    agentCountMock.mockResolvedValue(1);
    jobCountMock.mockResolvedValue(1);
    pendingDecisionCountMock.mockResolvedValue(1);
    recentTurnCountMock.mockResolvedValue(2);

    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      classification: { ...CLASSIFICATION, route: "HIRE_AGENT" },
    });

    expect(result.packet.actor).toMatchObject({
      locale: "de-CH",
      timezone: "Europe/Zurich",
      workspaceId: buildInput().workspaceId,
    });
    expect(result.packet.workspace).toMatchObject({
      scope: "organization",
      plan: "starter",
      availableCredits: 50,
      bufferCredits: 10,
      subscriptionRemainingCredits: 40,
    });
    expect(result.packet.projects.map((item) => item.id)).toEqual([
      "project-new",
      "project-old",
    ]);
    expect(result.packet.projects[0]?.status).toEqual({
      taskCounts: { COMPLETED: 1, RUNNING: 1 },
      jobCounts: { AWAITING_INPUT: 1 },
      totalTasks: 2,
      totalJobs: 1,
      partial: false,
    });
    expect(result.packet.tasks[0]).toMatchObject({
      priority: null,
      dueAt: null,
      runAt: LATER.toISOString(),
      scheduleId: "schedule-1",
      blockedBy: [{ id: "blocker-1", status: "RUNNING" }],
      blockersOmitted: 1,
    });
    expect(result.packet.coworkers[0]).toMatchObject({
      availability: {
        available: true,
        globallyAvailable: false,
        assignedToUser: true,
        workspaceAccessStatus: "GRANTED",
      },
      vendorGrantStatus: "PENDING",
      pricing: null,
    });
    expect(result.packet.agents[0]).toMatchObject({
      inputRequirements: {
        source: "fetch-required",
        availableInContext: false,
      },
      price: {
        pricingType: "FIXED",
        credits: 1,
        maxCreditsRequired: true,
        minimumMaxCredits: 1,
      },
    });
    expect(result.packet.jobs[0]).toMatchObject({
      status: "AWAITING_INPUT",
      pendingInput: {
        required: true,
        schema: expect.stringContaining("brief"),
      },
      spentCredits: 3,
    });
    expect(result.packet.recentTurns).toMatchObject([
      { id: "turn-old", userMessage: "Earlier request" },
      { id: "turn-new", finalAnswer: "Latest answer" },
    ]);
    expect(memoryFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          sokoBotId: buildInput().sokoBotId,
          sokoBot: { userId: "user-1" },
        },
      }),
    );
    expect(jobFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ownerId: "user-1",
          workspaceId: buildInput().workspaceId,
          OR: [
            { taskId: null },
            {
              task: {
                is: {
                  OR: [
                    { visibility: "PUBLIC" },
                    { visibility: "PRIVATE", ownerId: "user-1" },
                  ],
                },
              },
            },
          ],
        },
      }),
    );
  });

  it("keeps an older Job that waits on the owner ahead of newer lapsed payments on v38/v39", async () => {
    const lapsed = Array.from({ length: 6 }, (_, index) => ({
      ...job(`job-lapsed-${index}`),
      purchase: null,
      payByTime: new Date(Date.now() - 86_400_000),
    }));
    const waiting = job("job-waiting");
    jobFindManyMock.mockImplementation(
      async (args: { where?: { id?: { notIn?: string[] } }; take: number }) =>
        args.where?.id?.notIn
          ? lapsed.filter((row) => !args.where?.id?.notIn?.includes(row.id))
          : [...lapsed, waiting].slice(0, args.take),
    );
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      onDemand: true,
    });
    const openWhere = jobFindManyMock.mock.calls[0]?.[0].where;
    expect(openWhere.events).toEqual({
      none: { status: { in: ["COMPLETED", "FAILED"] } },
    });
    expect(openWhere.refundedTransactionId).toBeNull();
    expect(openWhere.NOT.purchase.is.onChainStatus.in).toEqual(
      expect.arrayContaining(["REFUND_WITHDRAWN", "DISPUTED_WITHDRAWN"]),
    );
    const jobs = result.packet.jobs as { id: string; status: string }[];
    expect(jobs[0]).toMatchObject({
      id: "job-waiting",
      status: "input_required",
    });
    expect(
      jobs.slice(1).every((shown) => shown.status === "payment_failed"),
    ).toBe(true);
  });

  it("shows a refunded Job as refunded, never as waiting for input on v38/v39", async () => {
    // Not open, so only the fill-up read returns them.
    jobFindManyMock.mockImplementation(
      async (args: { where?: { id?: { notIn?: string[] } } }) =>
        args.where?.id?.notIn
          ? [
              { ...job("job-refunded"), refundedTransactionId: "tx-refund" },
              {
                ...job("job-withdrawn"),
                purchase: {
                  onChainStatus: "REFUND_WITHDRAWN",
                  nextAction: "NONE",
                },
              },
            ]
          : [],
    );
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      onDemand: true,
    });
    const jobs = result.packet.jobs as {
      status: string;
      pendingInput: unknown;
    }[];
    expect(
      jobs.map((shown) => [shown.status, shown.pendingInput ?? null]),
    ).toEqual([
      ["refund_resolved", null],
      ["refund_resolved", null],
    ]);
  });

  it("reads the workspace membership without a user filter for a self-started turn", async () => {
    const input = buildInput();
    await new ContextPacketBuilder().build({
      ...input,
      userId: null,
      sharedScope: {
        sokoBotId: input.sokoBotId,
        workspaceId: input.workspaceId,
        projectId: null,
      },
    });

    expect(
      workspaceFindFirstMock.mock.lastCall?.[0].select.organization.select
        .members,
    ).toStrictEqual({ select: { role: true }, take: 1 });
  });

  it("builds a shared bot's packet from its scope and never as OWNER", async () => {
    const sharedScope = {
      sokoBotId: buildInput().sokoBotId,
      workspaceId: buildInput().workspaceId,
      projectId: "project-1",
    };
    userFindUniqueMock.mockResolvedValue({ name: "Member Mia" });
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      sharedScope,
      askedByKind: "OWNER",
    });

    expect(result.packet.trigger.askedBy).toMatchObject({
      kind: "TEAMMATE",
      name: "Member Mia",
    });
    expect(userFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "user-1" } }),
    );
    expect(
      workspaceFindFirstMock.mock.lastCall?.[0].select.organization.select
        .members.where,
    ).toStrictEqual({ userId: "user-1" });
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: sharedScope.workspaceId,
          visibility: "PUBLIC",
          projectId: "project-1",
        }),
      }),
    );
    expect(taskFindManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ OR: expect.anything() }),
      }),
    );
    expect(jobFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ ownerId: expect.anything() }),
      }),
    );
    expect(projectFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: sharedScope.workspaceId, id: "project-1" },
      }),
    );
    expect(memoryFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sokoBotId: sharedScope.sokoBotId },
      }),
    );
    // Cuso's credits: his Project's with the pool (ADR 0067).
    expect(billingMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-1" }),
    );
  });

  it("gives a Project bot its Project's Brand Brain", async () => {
    const sharedScope = {
      sokoBotId: buildInput().sokoBotId,
      workspaceId: buildInput().workspaceId,
      projectId: "project-1",
    };
    projectFindManyMock.mockResolvedValue([project("project-1")]);
    brandBrainFindUniqueMock.mockResolvedValue({
      body: {
        summary: "Acme sells rockets.",
        voice: { tone: "Direct", do: [], dont: [], examples: [] },
        audience: ["Founders"],
        products: ["Rockets"],
        competitors: [],
        channels: [],
        questions: [],
      },
    });

    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      sharedScope,
    });

    expect(brandBrainFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { projectId: "project-1" } }),
    );
    expect(result.packet.projects[0]).toMatchObject({
      id: "project-1",
      brandBrain: {
        summary: "Acme sells rockets.",
        audience: ["Founders"],
      },
    });
  });

  it("gives a personal assistant no Brand Brain", async () => {
    await new ContextPacketBuilder().build(buildInput());

    expect(brandBrainFindUniqueMock).not.toHaveBeenCalled();
  });

  it("loads only public Tasks and Jobs for teammate audience packets", async () => {
    await new ContextPacketBuilder().build({
      ...buildInput(),
      audience: "TEAMMATE" as const,
    });

    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          visibility: "PUBLIC",
        }),
      }),
    );
    expect(jobFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ taskId: null }, { task: { is: { visibility: "PUBLIC" } } }],
        }),
      }),
    );
  });

  it("redacts secrets from every untrusted text section", async () => {
    const secretValues = [
      "actor-secret",
      "project-secret",
      "task-secret",
      "event-secret",
      "coworker-secret",
      "agent-secret",
      "schema-secret",
      "decision-secret",
      "recent-turn-secret",
      "memory-secret-value",
      "outcome-secret",
      "billing-secret",
    ];
    userFindUniqueOrThrowMock.mockResolvedValue({
      id: "user-1",
      name: "token=actor-secret",
      metadata: null,
    });
    projectFindManyMock.mockResolvedValue([
      project("project-1", "api_key=project-secret"),
    ]);
    taskFindManyMock.mockResolvedValue([
      {
        ...task("task-1", "password: task-secret"),
        events: [
          {
            status: "RUNNING",
            comment: "token='event-secret'",
            createdAt: NOW,
          },
        ],
      },
    ]);
    coworkerFindManyMock.mockResolvedValue([
      coworker("coworker-1", "Bearer coworker-secret"),
    ]);
    agentFindManyMock.mockResolvedValue([
      agent("agent-1", "secret=agent-secret"),
    ]);
    jobFindManyMock.mockResolvedValue([
      job("job-1", '{"password":"schema-secret"}'),
    ]);
    pendingDecisionFindManyMock.mockResolvedValue([
      pendingDecision("decision-1", "api key: decision-secret"),
    ]);
    recentTurnFindManyMock.mockResolvedValue([
      recentTurn(
        "turn-1",
        "password=recent-turn-secret",
        "token=recent-turn-secret",
      ),
    ]);
    memoryFindFirstMock.mockResolvedValue({
      id: "memory-1",
      version: 1,
      hash: "hash",
      markdown: "# Memory\ntoken: memory-secret-value",
    });
    billingMock.mockResolvedValue({
      ...billingSummary(),
      subscription: {
        ...billingSummary().subscription,
        plan: "token=billing-secret",
      },
    });

    const input = buildInput();
    input.classification = {
      ...CLASSIFICATION,
      requestedOutcome: "password=outcome-secret",
    };
    const result = await new ContextPacketBuilder().build(input);
    const serialized = JSON.stringify(result.packet);

    for (const secret of secretValues) expect(serialized).not.toContain(secret);
    expect(serialized).toContain("[Sensitive value removed]");
  });

  it("names every Project past the detailed ones, so the owner can name any", async () => {
    projectFindManyMock
      .mockResolvedValueOnce([project("project-new")])
      .mockResolvedValueOnce([{ id: "project-quiet", name: "Outreach" }]);
    projectCountMock.mockResolvedValue(2);

    const result = await new ContextPacketBuilder().build(buildInput());

    expect(result.packet.projects).toEqual([
      expect.objectContaining({ id: "project-new", status: expect.anything() }),
      { id: "project-quiet", name: "Outreach", trust: "untrusted-data" },
    ]);
    expect(projectFindManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          AND: [expect.anything(), { id: { notIn: ["project-new"] } }],
        },
        take: 100,
      }),
    );
  });

  it("deterministically drops least-relevant tails under hard byte budget", async () => {
    const longText = "界".repeat(2_000);
    const blockers = Array.from({ length: 5 }, (_, index) => ({
      fromTask: {
        id: `blocker-${index}`,
        name: longText,
        status: "RUNNING",
      },
    }));
    projectFindManyMock.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) =>
        project(`project-${index}`, longText),
      ),
    );
    taskFindManyMock.mockResolvedValue(
      Array.from({ length: 24 }, (_, index) => ({
        ...task(`task-${index}`, longText),
        events: [{ status: "RUNNING", comment: longText, createdAt: NOW }],
        linksTo: blockers,
        _count: { linksTo: 5 },
      })),
    );
    coworkerFindManyMock.mockResolvedValue(
      Array.from({ length: 24 }, (_, index) => ({
        ...coworker(`coworker-${index}`, longText),
        capabilities: Array.from(
          { length: 20 },
          (__, capabilityIndex) => `${capabilityIndex}-${"x".repeat(300)}`,
        ),
      })),
    );
    agentFindManyMock.mockResolvedValue(
      Array.from({ length: 24 }, (_, index) =>
        agent(`agent-${index}`, longText),
      ),
    );
    jobFindManyMock.mockResolvedValue(
      Array.from({ length: 24 }, (_, index) => job(`job-${index}`, longText)),
    );
    pendingDecisionFindManyMock.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) =>
        pendingDecision(`decision-${index}`, longText),
      ),
    );
    memoryFindFirstMock.mockResolvedValue({
      id: "memory-1",
      version: 1,
      hash: "hash",
      markdown: longText.repeat(4),
    });
    projectCountMock.mockResolvedValue(100);
    taskCountMock.mockResolvedValue(100);
    coworkerCountMock.mockResolvedValue(100);
    agentCountMock.mockResolvedValue(100);
    jobCountMock.mockResolvedValue(100);
    pendingDecisionCountMock.mockResolvedValue(100);

    const builder = new ContextPacketBuilder();
    const first = await builder.build(buildInput());
    const second = await builder.build(buildInput());

    expect(first.byteSize).toBeLessThanOrEqual(
      SOKO_BOT_CONTEXT_PACKET_MAX_BYTES,
    );
    expect(Buffer.byteLength(JSON.stringify(first.packet), "utf8")).toBe(
      first.byteSize,
    );
    expect(first.packet.hash).toBe(second.packet.hash);
    expect(first.packet).toEqual(second.packet);
    expect(
      Object.values(first.omissions).reduce((sum, count) => sum + count, 0),
    ).toBeGreaterThan(480);

    for (const key of [
      "projects",
      "tasks",
      "coworkers",
      "agents",
      "jobs",
      "pendingDecisions",
      "recentTurns",
    ] as const) {
      const collection = first.packet[key];
      if (collection.length > 0) expect(collection[0]?.id).toContain("-0");
    }
  });

  it("gives a teammate turn the owner's full context", async () => {
    // A teammate's turn runs as the owner, with the owner's memory, recent
    // turns and credits, like any owner turn.
    pendingDecisionFindManyMock.mockResolvedValue([
      pendingDecision("decision-1"),
    ]);
    recentTurnFindManyMock.mockResolvedValue([
      recentTurn("turn-new", "Private request", "Private answer"),
    ]);
    memoryFindFirstMock.mockResolvedValue({
      id: "memory-1",
      version: 3,
      hash: "memory-hash",
      markdown: "# Soko Bot memory\n\n## Active goals\n- Ship the secret",
    });

    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      audience: "TEAMMATE" as const,
    });
    const serialized = JSON.stringify(result.packet);

    expect(result.packet.memory.version).toBe(3);
    expect(serialized).toContain("Ship the secret");
    expect(serialized).toContain("Private answer");
  });

  it("tells the bot what the owner may want when the route was unsure", async () => {
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      classification: {
        ...CLASSIFICATION,
        route: "DIRECT_RESPONSE",
        unsureRoute: "MANAGE_WORK",
      },
    });

    expect(result.packet.trigger.route).toBe("DIRECT_RESPONSE");
    expect(result.packet.trigger.unsureRoute).toBe("MANAGE_WORK");
  });

  it("names the colleague who asked, not the owner the turn runs as", async () => {
    // `actor` is the owner on every turn, so without this the packet asserts
    // the owner is the one speaking and the bot greets them by name at
    // somebody else.
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      audience: "TEAMMATE" as const,
      askedByKind: "TEAMMATE" as const,
      askedByUserId: "user-2",
    });

    expect(result.packet.trigger.askedBy).toEqual({
      kind: "TEAMMATE",
      name: "Patrick Tobler",
      trust: "untrusted-data",
    });
    expect(result.packet.actor.name).toBe("Ada");
  });

  it("says the turn came by email, so the answer goes back as one (ADR 0093)", async () => {
    const emailed = await new ContextPacketBuilder().build({
      ...buildInput(),
      viaEmail: true,
    });
    const typed = await new ContextPacketBuilder().build(buildInput());

    expect(emailed.packet.trigger.channel).toBe("email");
    expect(typed.packet.trigger).not.toHaveProperty("channel");
  });

  it("names the owner when the owner is the one asking", async () => {
    const result = await new ContextPacketBuilder().build(buildInput());

    expect(result.packet.trigger.askedBy).toEqual({
      kind: "OWNER",
      name: "Ada",
      trust: "untrusted-data",
    });
    expect(userFindUniqueMock).not.toHaveBeenCalled();
  });

  it("treats the owner asking under their own id as the owner", async () => {
    // The dispatch path passes the asker's id even when it is the owner's.
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      askedByUserId: "user-1",
    });

    expect(result.packet.trigger.askedBy.kind).toBe("OWNER");
    expect(result.packet.trigger.askedBy.name).toBe("Ada");
  });

  it("gives no name for a colleague whose account is gone", async () => {
    // Falling back to the owner's name here would say the owner is the one
    // asking, which is the confusion this field exists to end.
    userFindUniqueMock.mockResolvedValue(null);

    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      audience: "TEAMMATE" as const,
      askedByKind: "TEAMMATE" as const,
      askedByUserId: "user-gone",
    });

    expect(result.packet.trigger.askedBy).toEqual({
      kind: "TEAMMATE",
      name: null,
      trust: "untrusted-data",
    });
  });

  it("leaves another assistant nameless rather than naming its owner", async () => {
    // The only id behind a bot-to-bot question is the *sending* bot's owner,
    // who is not in the conversation. Naming them would tell this bot it was
    // talking to a colleague who never said anything.
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      audience: "TEAMMATE" as const,
      askedByKind: "ASSISTANT" as const,
      askedByUserId: "user-2",
    });

    expect(result.packet.trigger.askedBy).toEqual({
      kind: "ASSISTANT",
      name: null,
      trust: "untrusted-data",
    });
    expect(userFindUniqueMock).not.toHaveBeenCalled();
  });

  it("keeps the owner's own turn complete", async () => {
    recentTurnFindManyMock.mockResolvedValue([
      recentTurn("turn-new", "Owner request", "Owner answer"),
    ]);
    memoryFindFirstMock.mockResolvedValue({
      id: "memory-1",
      version: 3,
      hash: "memory-hash",
      markdown: "# Soko Bot memory\n\n## Active goals\n- Ship the project",
    });

    const result = await new ContextPacketBuilder().build(buildInput());

    expect(result.packet.memory.version).toBe(3);
    expect(result.packet.recentTurns).toHaveLength(1);
    expect(result.omissions).not.toHaveProperty("memory");
  });

  it("counts the stored memory a long memory's packet leaves out", async () => {
    const entries = (word: string) =>
      Array.from(
        { length: 12 },
        (_, i) =>
          `- ${word} ${i}: ${"keep the launch plan on track ".repeat(13)}`,
      );
    memoryFindFirstMock.mockResolvedValue({
      id: "memory-1",
      version: 4,
      hash: "memory-hash",
      markdown: [
        "# Soko Bot memory",
        "## Active goals",
        ...entries("Goal"),
        "## Preferences",
        ...entries("Preference"),
        "## Follow-ups",
        ...entries("Follow-up"),
      ].join("\n"),
    });

    const result = await new ContextPacketBuilder().build(buildInput());

    expect(
      Buffer.byteLength(result.packet.memory.markdown),
    ).toBeLessThanOrEqual(8_192);
    expect(result.omissions.memory).toBeGreaterThan(4_000);
    expect(result.packet.omissions.memory).toBe(result.omissions.memory);
  });
  it("scopes pending offers and conversation history to the current room and requester", async () => {
    const result = await new ContextPacketBuilder().build({
      ...buildInput(),
      roomId: "room-one",
      askedByUserId: "user-1",
    });
    expect(recentTurnFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { chatMention: { message: { roomId: "room-one" } } },
            // What a background run reported into this room.
            { parentTurnId: { not: null }, destinationRoomId: "room-one" },
            // What the bot posted here on its own: an inbox check, a schedule.
            {
              chatMentionId: null,
              destinationRoomId: "room-one",
              deliveries: {
                some: {
                  purpose: "FINAL",
                  status: "PUBLISHED",
                  roomId: "room-one",
                },
              },
            },
          ],
        }),
      }),
    );
    expect(pendingDecisionFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sokoBotId: buildInput().sokoBotId,
          expiresAt: { gt: expect.any(Date) },
          turn: expect.objectContaining({
            chatMention: { message: { roomId: "room-one" } },
          }),
        }),
      }),
    );
    expect(result.packet.sourceCoverage?.mail.availability).toBe("NOT_FETCHED");
    expect(result.packet.sourceCoverage?.calendar.availability).toBe(
      "NOT_FETCHED",
    );
  });
});

describe("triggerHints", () => {
  const typed = (classification: object, extra: object = {}) =>
    triggerHints({
      ...buildInput(),
      classification: { ...CLASSIFICATION, ...classification },
      personAsked: true,
      ...extra,
    });

  it("leaves an unsure route to the trigger, without telling the bot to act anyway", () => {
    // "every tool is available" on a CLARIFY at 51% made the bot guess the
    // client in the ambiguous-request scenario and create a Task.
    expect(typed({ route: "CLARIFY", confidence: 0.51 })).toEqual([]);
  });

  it("turns likely signals into context, and a saved preference into a note", () => {
    const hints = typed(
      {
        signals: {
          refersToEarlier: 0.9,
          statesPreference: 0.95,
          aboutMail: 0.8,
          aboutTasks: 0.05,
        },
      },
      { capturedPreference: "Do not flag Make scenario errors." },
    );
    expect(hints.join("\n")).toMatch(/points back at earlier messages/);
    expect(hints.join("\n")).toMatch(/about mail/);
    expect(hints.join("\n")).toMatch(
      /Saved to your memory's preferences .*"Do not flag Make scenario errors\."/,
    );
  });

  it("adds nothing for a sure route, or for a turn nobody typed", () => {
    expect(typed({})).toEqual([]);
    expect(
      typed(
        {
          signals: {
            refersToEarlier: 0.9,
            statesPreference: 0,
            aboutMail: 0,
            aboutTasks: 0,
          },
        },
        { personAsked: false },
      ),
    ).toEqual([]);
  });

  it("adds the owner-report hint on personal non-meeting-prep SCHEDULE turns only, skipping shared bots and Cuso CMO", () => {
    expect(scheduledRunOwnerReportHint("SCHEDULE")).toBe(
      SCHEDULED_RUN_OWNER_REPORT_HINT,
    );
    expect(
      scheduledRunOwnerReportHint("SCHEDULE", { meetingPrep: true }),
    ).toBeNull();
    expect(
      scheduledRunOwnerReportHint("SCHEDULE", { shared: true }),
    ).toBeNull();
    expect(scheduledRunOwnerReportHint("SCHEDULE", { cmo: true })).toBeNull();
    expect(scheduledRunOwnerReportHint("CHAT")).toBeNull();
    expect(scheduledRunOwnerReportHint("EVENT")).toBeNull();

    expect(
      triggerHints({
        ...buildInput(),
        source: "SCHEDULE",
        personAsked: false,
      }),
    ).toEqual([SCHEDULED_RUN_OWNER_REPORT_HINT]);

    // Shared workspace/project bots and Cuso CMO have no single owner direct chat.
    expect(
      triggerHints({
        ...buildInput(),
        source: "SCHEDULE",
        personAsked: false,
        sharedScope: {
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          projectId: null,
        },
      }),
    ).toEqual([]);
    expect(
      triggerHints({
        ...buildInput(),
        source: "SCHEDULE",
        personAsked: false,
        userId: null,
      }),
    ).toEqual([]);
    expect(
      triggerHints({
        ...buildInput(),
        source: "SCHEDULE",
        personAsked: false,
        cmo: true,
      }),
    ).toEqual([]);
  });

  it("clarifies scheduled background-run execution on SCHEDULE turns without start_background_run, adding Task tools only when create_task is granted", () => {
    const withTasks = triggerHints({
      ...buildInput(),
      source: "SCHEDULE",
      classification: { ...CLASSIFICATION, route: "DELEGATE_TASK" },
      personAsked: false,
      grantedCapabilities: [
        "find_coworkers",
        "create_task",
        "assign_task",
        "list_tasks",
        "get_task_status",
      ],
    });
    expect(withTasks).toHaveLength(2);
    expect(withTasks[0]).toContain(
      "This turn is already a scheduled background run:",
    );
    expect(withTasks[0]).toContain(
      "This scheduled run can create and manage Tasks directly",
    );
    expect(withTasks[0]).toContain("create_task");
    expect(withTasks[0]).toContain("find_coworkers");
    expect(withTasks[0]).toContain("start_background_run");
    expect(withTasks[1]).toBe(SCHEDULED_RUN_OWNER_REPORT_HINT);

    // Non-Task schedules without start_background_run (e.g. integration + chat digests)
    // still receive the scheduled background-run hint without claiming Task creation.
    const withoutCreateTask = triggerHints({
      ...buildInput(),
      source: "SCHEDULE",
      classification: { ...CLASSIFICATION, route: "MANAGE_WORK" },
      personAsked: false,
      grantedCapabilities: ["read_integration_tool", "post_chat"],
    });
    expect(withoutCreateTask).toHaveLength(2);
    expect(withoutCreateTask[0]).toContain(
      "This turn is already a scheduled background run:",
    );
    expect(withoutCreateTask[0]).toContain(
      "start_background_run is neither needed nor available here",
    );
    expect(withoutCreateTask[0]).not.toContain(
      "This scheduled run can create and manage Tasks directly",
    );
    expect(withoutCreateTask[1]).toBe(SCHEDULED_RUN_OWNER_REPORT_HINT);

    // Schedules that explicitly grant start_background_run or meetingPrep stay silent on task hint.
    expect(
      scheduledRunTaskCapabilityHint("SCHEDULE", [
        "read_integration_tool",
        "start_background_run",
      ]),
    ).toBeNull();
    expect(
      triggerHints({
        ...buildInput(),
        source: "SCHEDULE",
        personAsked: false,
        meetingPrep: true,
        grantedCapabilities: ["list_tasks"],
      }),
    ).toEqual([]);

    // Non-SCHEDULE turns never emit the scheduled-run hint.
    expect(
      scheduledRunTaskCapabilityHint("CHAT", ["create_task", "find_coworkers"]),
    ).toBeNull();
    expect(
      scheduledRunTaskCapabilityHint("EVENT", [
        "create_task",
        "find_coworkers",
      ]),
    ).toBeNull();
  });
});

describe("ContextPacketBuilder on demand (v38)", () => {
  const onDemand = (route: string) => ({
    ...buildInput(),
    onDemand: true,
    classification: { ...CLASSIFICATION, route: route as "MANAGE_WORK" },
  });

  it("fetches what waits on the owner and no board for a plain question", async () => {
    taskFindManyMock.mockResolvedValueOnce([
      { ...task("waiting"), status: "INPUT_REQUIRED" },
    ]);
    taskCountMock.mockResolvedValue(1_534);
    const result = await new ContextPacketBuilder().build(
      onDemand("DIRECT_RESPONSE"),
    );
    expect(taskFindManyMock).toHaveBeenCalledTimes(1);
    const [waitingQuery] = taskFindManyMock.mock.calls[0];
    expect(waitingQuery.where.status).toEqual({
      in: expect.arrayContaining(["INPUT_REQUIRED", "APPROVAL_REQUIRED"]),
    });
    expect(waitingQuery.where.ownerId).toBe("user-1");
    expect(result.packet.tasks.map((item) => item.id)).toEqual(["waiting"]);
    expect(result.packet.map).toEqual(
      expect.objectContaining({
        tasks: expect.objectContaining({ total: 1_534, shown: 1 }),
        mail: { connected: ["gmail"], read: "search_inbox, read_email" },
      }),
    );
  });

  it("labels trust once, not on every item, and drops sourceCoverage", async () => {
    taskFindManyMock.mockResolvedValue([task("open")]);
    coworkerFindManyMock.mockResolvedValue([coworker("c1")]);
    recentTurnFindManyMock.mockResolvedValue([recentTurn("turn-1")]);
    const result = await new ContextPacketBuilder().build(
      onDemand("DELEGATE_TASK"),
    );
    const json = JSON.stringify(result.packet);
    expect(json.match(/untrusted-data/g)).toHaveLength(1);
    expect(result.packet.sourceCoverage).toBeUndefined();
    expect(result.packet.coworkers[0]).toEqual({
      id: "c1",
      name: "Coworker c1",
      caption: "Project specialist",
    });
  });

  it("is far smaller than the full packet on the same board", async () => {
    const board = Array.from({ length: 24 }, (_, i) => task(`t-${i}`));
    const upTo =
      <T>(items: T[]) =>
      async ({ take }: { take?: number }) =>
        items.slice(0, take ?? items.length);
    const fill = () => {
      taskFindManyMock.mockImplementation(upTo(board));
      coworkerFindManyMock.mockImplementation(
        upTo(Array.from({ length: 24 }, (_, i) => coworker(`c-${i}`))),
      );
      recentTurnFindManyMock.mockImplementation(
        upTo(Array.from({ length: 12 }, (_, i) => recentTurn(`r-${i}`))),
      );
    };
    fill();
    const full = await new ContextPacketBuilder().build(buildInput());
    fill();
    const small = await new ContextPacketBuilder().build(
      onDemand("DIRECT_RESPONSE"),
    );
    expect(small.byteSize).toBeLessThan(full.byteSize / 2);
  });

  it("ranks open jobs ahead of recent finished jobs via split-layout SQL (openSplitJobsFirst)", async () => {
    sharedLayout.value = false;
    const splitPurchase = (onChainStatus: string) => ({
      id: `purchase-${onChainStatus}`,
      createdAt: "2026-08-18T10:00:00.000",
      updatedAt: "2026-08-18T10:00:00.000",
      externalId: `ext-${onChainStatus}`,
      jobId: `job-${onChainStatus}`,
      onChainStatus,
      onChainTransactionHash: null,
      onChainTransactionStatus: null,
      resultHash: null,
      nextAction: "NONE",
      nextActionErrorType: null,
      nextActionErrorNote: null,
      errorNote: null,
      errorNoteKey: null,
    });
    const splitRow = (overrides: Record<string, unknown>) => ({
      id: "job-1",
      name: "Split Job",
      agentId: "agent-1",
      jobType: "PAID",
      projectId: null,
      updatedAt: NOW,
      createdAt: NOW,
      payByTime: null,
      submitResultTime: null,
      externalDisputeUnlockTime: null,
      refundedTransactionId: null,
      amount: -500_000_000_000n,
      purchase: splitPurchase("FUNDS_LOCKED"),
      eventStatus: "RUNNING",
      eventInputId: null,
      eventInputSchema: null,
      eventCreatedAt: NOW,
      ...overrides,
    });
    const extractSql = (args: readonly unknown[]): string => {
      const [first, ...rest] = args;
      const strings = Array.isArray(first) ? first.map(String) : [];
      return strings
        .map((chunk, idx) => {
          const val = rest[idx];
          if (
            val &&
            typeof val === "object" &&
            "strings" in val &&
            "values" in val &&
            Array.isArray(val.strings) &&
            Array.isArray(val.values)
          ) {
            return chunk + extractSql([val.strings, ...val.values]);
          }
          return idx < rest.length ? `${chunk}?` : chunk;
        })
        .join("");
    };
    const queries: string[] = [];
    networkQueryRawMock.mockImplementation(async (...args: unknown[]) => {
      const sql = extractSql(args);
      queries.push(sql);
      if (sql.includes("SELECT count(*) AS count")) return [{ count: 3n }];
      if (sql.includes('j."refundedTransactionId" IS NULL')) {
        return [
          splitRow({ id: "job-processing", name: "Running job" }),
          splitRow({
            id: "job-waiting",
            name: "Needs owner input",
            eventStatus: "AWAITING_INPUT",
            eventInputSchema: '{"field":"answer"}',
          }),
          splitRow({
            id: "job-lapsed",
            name: "Lapsed payment",
            purchase: null,
            payByTime: new Date("2026-08-01T00:00:00.000Z"),
          }),
        ];
      }
      if (sql.includes("j.id NOT IN")) {
        return [
          splitRow({
            id: "job-completed",
            name: "Finished job",
            eventStatus: "COMPLETED",
          }),
        ];
      }
      return [];
    });

    const result = await new ContextPacketBuilder().build(
      onDemand("HIRE_AGENT"),
    );

    expect(jobFindManyMock).not.toHaveBeenCalled();
    expect(
      queries.some((sql) => sql.includes('j."refundedTransactionId" IS NULL')),
    ).toBe(true);
    expect(queries.some((sql) => sql.includes("j.id NOT IN"))).toBe(true);
    expect(
      result.packet.jobs.map((item) => ({
        id: item.id,
        status: item.status,
        hasPendingInput: Boolean(item.pendingInput),
      })),
    ).toEqual([
      { id: "job-waiting", status: "input_required", hasPendingInput: true },
      { id: "job-processing", status: "processing", hasPendingInput: false },
      { id: "job-completed", status: "completed", hasPendingInput: false },
    ]);
  });

  it("summarizes trigger.requestedOutcome for built-in system rhythms instead of cutting mid-prompt before embedded packet sections", async () => {
    const { presetClassificationResult } = await import("./classifier");
    const { systemScheduleRoute } = await import("./system-routes");
    const longBeat = [
      `Monthly review. ${"x".repeat(900)}`,
      "## Last 31 days in numbers",
      "- Tasks created: 14",
      "- Credits: 82",
    ].join("\n\n");
    const monthly = presetClassificationResult(
      longBeat,
      systemScheduleRoute("monthly-review")!,
    );

    for (const source of ["SCHEDULE", "ADMIN_RETRY"] as const) {
      const result = await new ContextPacketBuilder().build({
        ...buildInput(),
        source,
        classification: monthly.classification,
      });
      expect(result.packet.trigger.requestedOutcome).toBe(
        "Monthly review: summarise and update memory. See the full rhythm prompt and pre-computed packet below.",
      );
      expect(result.packet.trigger.requestedOutcome).not.toContain(
        "## Last 31 days in numbers",
      );
    }

    const systemWithEmptyRationale = await new ContextPacketBuilder().build({
      ...buildInput(),
      source: "SCHEDULE",
      classification: {
        ...monthly.classification,
        rationaleSummary: "",
        requestedOutcome:
          "Monthly review.\n\n## Last 31 days in numbers\n- Tasks: 5",
      },
    });
    expect(systemWithEmptyRationale.packet.trigger.requestedOutcome).toBe(
      "Monthly review. See the full rhythm prompt and pre-computed packet below.",
    );

    const customScheduleWithHeading = await new ContextPacketBuilder().build({
      ...buildInput(),
      source: "SCHEDULE",
      classification: {
        ...CLASSIFICATION,
        rationaleSummary: "Custom schedule",
        requestedOutcome:
          "Run the weekly digest.\n\n## Notes\nInclude action items",
      },
    });
    expect(customScheduleWithHeading.packet.trigger.requestedOutcome).toBe(
      "Run the weekly digest. ## Notes Include action items",
    );

    const chatAdminRetryWithHeading = await new ContextPacketBuilder().build({
      ...buildInput(),
      source: "ADMIN_RETRY",
      classification: {
        ...CLASSIFICATION,
        rationaleSummary: "Operator retry on the failed turn's route.",
        requestedOutcome: "Review this draft.\n\n## Section 1\nDetails",
      },
    });
    expect(chatAdminRetryWithHeading.packet.trigger.requestedOutcome).toBe(
      "Review this draft. ## Section 1 Details",
    );

    const chatWithHeading = await new ContextPacketBuilder().build({
      ...buildInput(),
      source: "CHAT",
      classification: {
        ...CLASSIFICATION,
        requestedOutcome: "Review this draft.\n\n## Section 1\nDetails",
      },
    });
    expect(chatWithHeading.packet.trigger.requestedOutcome).toBe(
      "Review this draft. ## Section 1 Details",
    );
  });
});
