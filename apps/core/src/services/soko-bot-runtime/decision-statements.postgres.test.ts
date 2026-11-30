import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ok } from "neverthrow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import prisma from "@/lib/db/prisma";
import { sokoBotRuntimeService } from "@/services/soko-bot-runtime.service";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

vi.mock("@sokosumi/masumi", async (original) => ({
  ...(await original<typeof import("@sokosumi/masumi")>()),
  createAgentClient: () => ({
    startPaidAgentJob: async (
      agent: { blockchainIdentifier: string },
      identifierFromPurchaser: string,
    ) =>
      ok({
        id: "seller-decision-statements",
        input_hash: "input",
        identifierFromPurchaser,
        blockchainIdentifier: "purchase-fixture",
        agentIdentifier: agent.blockchainIdentifier,
        sellerVKey: "fixture",
        payByTime: 1800000000000,
        submitResultTime: 1800000100000,
        unlockTime: 1800000200000,
        externalDisputeUnlockTime: 1800000300000,
      }),
    provideJobInput: async () =>
      ok({ input_hash: "input", signature: "fixture" }),
  }),
}));
vi.mock("@/helpers/job-purchase-registration", () => ({
  registerJobPurchase: async () => {},
}));
vi.mock("@/helpers/billing-notifications", async (original) => ({
  ...(await original<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: async () => {},
}));

const userId = "decision-statement-owner";
const id = (n: number) =>
  `019ab000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const workspaceId = id(1),
  sokoBotId = id(2),
  turnId = id(3),
  agentId = id(4),
  oldJob = id(5),
  eventId = id(6);
const future = new Date("2028-01-01T00:00:00Z");
const base = {
  workspaceId,
  sokoBotId,
  turnId,
  requestedByUserId: userId,
  expiresAt: future,
  reason: "Decision statements",
};
const out = process.env.DECISION_STATEMENTS_OUT;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && !onSplitLayout;

describe.runIf(enabled)("Mainnet decision statements", () => {
  let previousCost: Awaited<ReturnType<typeof prisma.creditCost.findUnique>>;
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    await prisma.user.create({
      data: {
        id: userId,
        name: "Recorder",
        email: "decision-statement@example.invalid",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.$executeRaw`INSERT INTO public.workspace(id, "updatedAt", "userId") VALUES (${workspaceId}::uuid, now(), ${userId})`;
    await prisma.sokoBot.create({
      data: { id: sokoBotId, userId, workspaceId },
    });
    await prisma.sokoBotTurn.create({
      data: {
        id: turnId,
        sokoBotId,
        workspaceId,
        requestedByUserId: userId,
        network: "mainnet",
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: "decision-statements",
        userMessage: "Hire",
        capabilityNames: ["hire_agent", "provide_job_input"],
        deadlineAt: future,
        leaseExpiresAt: future,
        contextSnapshot: {
          create: {
            generatedAt: new Date(),
            schemaVersion: 1,
            hash: "fixture",
            packet: { memory: { version: 0 } },
            byteSize: 0,
            tokenEstimate: 0,
            counts: {},
            omissions: {},
          },
        },
      },
    });
    previousCost = await prisma.creditCost.findUnique({
      where: { unit: "lovelace" },
    });
    await prisma.creditCost.upsert({
      where: { unit: "lovelace" },
      create: { id: id(15), unit: "lovelace", centsPerUnit: 10000n },
      update: { centsPerUnit: 10000n },
    });
    await prisma.agent.create({
      data: {
        id: agentId,
        name: "Recorder",
        blockchainIdentifier: "decision-recording-agent",
        apiBaseUrl: "https://agent.example.invalid",
        isShown: true,
        lastUptimeCheck: new Date(),
        uptimeCount: 1,
        uptimeCheckCount: 1,
        paymentType: "WEB3_CARDANO_V1",
        pricing: {
          create: {
            id: id(16),
            pricingType: "FIXED",
            fixedPricing: {
              create: {
                id: id(17),
                amounts: { create: { unit: "lovelace", amount: 3000000n } },
              },
            },
          },
        },
      },
    });
    const amount = 100000000000n;
    await prisma.transaction.create({
      data: {
        userId,
        amount,
        sourceCreditBucket: { create: { userId, amount, expiresAt: future } },
      },
    });
    await prisma.job.create({
      data: {
        id: oldJob,
        workspaceId,
        agentId,
        ownerId: userId,
        agentJobId: "old-seller-job",
        jobType: "FREE",
      },
    });
    await prisma.jobEvent.create({
      data: {
        id: eventId,
        jobId: oldJob,
        status: "AWAITING_INPUT",
        inputSchema: '{"input_data":[]}',
      },
    });
    // Old-shape tagged and untagged delegations in the same turn must stay untouched.
    await prisma.sokoBotDelegation.createMany({
      data: [null, "mainnet"].map((network) => ({
        turnId,
        toolCallId: `old-${network}`,
        updatedAt: new Date("2000-01-01"),
        kind: "JOB" as const,
        action: "hire_agent",
        network,
        jobId: oldJob,
      })),
    });
    await prisma.sokoBotPendingDecision.create({
      data: {
        ...base,
        id: id(7),
        toolName: "hire_agent",
        proposal: {
          agentId,
          name: "Decision hire",
          inputSchema: { input_data: [] },
          inputData: {},
          maxCredits: 10,
        },
      },
    });
    await prisma.sokoBotPendingDecision.create({
      data: {
        ...base,
        id: id(8),
        toolName: "provide_job_input",
        proposal: { jobId: oldJob, eventId, inputData: {} },
      },
    });
  }, 60000);

  afterAll(async () => {
    vi.useRealTimers();
    await prisma.job.deleteMany({ where: { workspaceId } });
    await prisma.sokoBot.deleteMany({ where: { id: sokoBotId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.agent.deleteMany({ where: { id: agentId } });
    await prisma.agentPricing.deleteMany({ where: { id: id(16) } });
    await prisma.unitValue.deleteMany({
      where: { agentFixedPricingId: id(17) },
    });
    await prisma.agentFixedPricing.deleteMany({ where: { id: id(17) } });
    if (previousCost)
      await prisma.creditCost.update({
        where: { id: previousCost.id },
        data: {
          centsPerUnit: previousCost.centsPerUnit,
          updatedAt: previousCost.updatedAt,
        },
      });
    else await prisma.creditCost.deleteMany({ where: { id: id(15) } });
    await prisma.$disconnect();
  });

  async function record(name: string, decisionId: string) {
    const trace = recordStatements();
    try {
      const result = await sokoBotRuntimeService.resolveDecision(
        userId,
        decisionId,
        true,
      );
      expect(result.status).toBe("ACCEPTED");
      let begin = -1;
      for (const [i, sql] of trace.texts.entries()) {
        if (sql === "BEGIN") begin = i;
        if (begin >= 0) expect(trace.clients[i]).toBe(trace.clients[begin]);
        if (sql === "COMMIT" || sql === "ROLLBACK") begin = -1;
      }
      expect(begin).toBe(-1);
      if (out) {
        const ids = new Map<string, number>();
        const lines = trace.texts.map((sql, i) =>
          JSON.stringify({
            sql,
            values: trace.statements[i],
          }).replace(
            /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|\b[\da-f]{20}\b/gi,
            (value) => {
              if (!ids.has(value)) ids.set(value, ids.size + 1);
              return `<id ${ids.get(value)}>`;
            },
          ),
        );
        await mkdir(out, { recursive: true });
        await writeFile(join(out, `${name}.jsonl`), lines.join("\n") + "\n");
      }
      return result.resultingEntityId;
    } finally {
      trace.restore();
    }
  }

  it("records the paid hire, input reservation and both recovery batches", async () => {
    const job = await record("W1-hire", id(7));
    expect(job).toBeTruthy();
    const input = await record("W2-input", id(8));
    expect(input).toBeTruthy();
    for (const [decisionId, name, target] of [
      [id(7), "W3-hire", job],
      [id(8), "W3-input", input],
    ] as const) {
      await prisma.sokoBotPendingDecision.update({
        where: { id: decisionId },
        data: { status: "PROCESSING", resultingEntityId: null },
      });
      expect(await record(name, decisionId)).toBe(target);
    }
    if (process.env.DECISION_GATE_OUT) {
      // The same recorder runs on the previous release, where the link is intentionally absent.
      const [counts] = await prisma.$queryRaw<Record<string, number>[]>`SELECT
          count(*) FILTER(WHERE d."jobId" IS NOT NULL AND l."delegationId" IS NULL AND d."updatedAt">=TIMESTAMP '2001-01-01')::int AS job_without_link,
          count(*) FILTER(WHERE l."delegationId" IS NOT NULL AND d."jobId" IS DISTINCT FROM l."jobId")::int AS link_differs_from_column,
          count(*) FILTER(WHERE l."delegationId" IS NOT NULL AND d.network IS DISTINCT FROM l.network)::int AS link_differs_from_tag
          FROM public.soko_bot_delegation d LEFT JOIN public.soko_bot_delegation_job l ON l."delegationId"=d.id WHERE d."turnId"=${turnId}::uuid`;
      await appendFile(
        process.env.DECISION_GATE_OUT,
        JSON.stringify({
          fixture: "decision-statements",
          network: "mainnet",
          counts,
        }) + "\n",
      );
      expect(counts).toEqual({
        job_without_link: 0,
        link_differs_from_column: 0,
        link_differs_from_tag: 0,
      });
    }
  }, 60000);
});
