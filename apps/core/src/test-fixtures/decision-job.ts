import type { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { vi } from "vitest";
import * as control from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { sokoBotRuntimeService } from "@/services/soko-bot-runtime.service";
import { onSplitLayout } from "@/test/split-layout";
import {
  delegation,
  link,
  markHistoricalDelegations,
  net,
  networks,
  seed,
  shared,
} from "./delegation-job";

export async function seedDecisionJob(db: Client) {
  const ids = await seed(db);
  const scope = createNetworkScope("mainnet");
  const mainnet = scope.networkDb;
  const future = new Date(Date.now() + 86400000);
  await prisma.sokoBot.update({
    where: { id: ids.bot },
    data: { userId: ids.user },
  });
  await prisma.sokoBotTurn.update({
    where: { id: ids.turn },
    data: {
      status: "RUNNING",
      network: "mainnet",
      requestedByUserId: ids.user,
      capabilityNames: ["hire_agent", "provide_job_input"],
      deadlineAt: future,
      leaseExpiresAt: future,
      contextSnapshot: {
        create: {
          generatedAt: new Date(),
          schemaVersion: 1,
          hash: "decision-fixture",
          packet: {
            trigger: { askedBy: { kind: "OWNER" } },
            memory: { version: 0 },
          },
          byteSize: 0,
          tokenEstimate: 0,
          counts: {},
          omissions: {},
        },
      },
    },
  });
  await mainnet.job.update({
    where: { id: ids.job },
    data: { ownerId: ids.user },
  });
  await markHistoricalDelegations(db, ids.turn);
  await mainnet.agent.update({
    where: { id: ids.agent },
    data: {
      apiBaseUrl: `https://seller.example.invalid/${ids.agent}/`,
      paymentType: "WEB3_CARDANO_V1",
    },
  });
  // A distinct native asset per family avoids sharing a price between concurrent fixtures.
  const unit = ids.agent.replaceAll("-", "").padEnd(56, "0");
  const fixed = await mainnet.agentPricing.update({
    where: { id: ids.agent },
    data: {
      pricingType: "FIXED",
      fixedPricing: {
        create: { amounts: { create: { unit, amount: 3000000n } } },
      },
    },
    select: { agentFixedPricingId: true },
  });
  const costId = uuidv7();
  await scope.netTransaction(async (tx) => {
    // The test split still moves canonical_credit_cost_unit out of public.
    if (onSplitLayout)
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    await tx.creditCost.create({
      data: { id: costId, unit, centsPerUnit: 10000n },
    });
  }, "Fixture cost");
  const amount = 100000000000n;
  await mainnet.transaction.create({
    data: {
      userId: ids.user,
      amount,
      sourceCreditBucket: {
        create: { userId: ids.user, amount, expiresAt: future },
      },
    },
  });
  const event = await mainnet.jobEvent.create({
    data: {
      jobId: ids.job,
      status: "AWAITING_INPUT",
      inputSchema: '{"input_data":[]}',
    },
  });
  async function decision(
    tool: "hire_agent" | "provide_job_input",
    status: "PENDING" | "PROCESSING" = "PENDING",
  ) {
    const row = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: ids.turn,
        sokoBotId: ids.bot,
        workspaceId: ids.workspace,
        requestedByUserId: ids.user,
        toolName: tool,
        status,
        reason: "Decision link fixture",
        expiresAt: future,
        proposal:
          tool === "hire_agent"
            ? {
                agentId: ids.agent,
                name: "Decision hire",
                inputSchema: { input_data: [] },
                inputData: {},
                maxCredits: 10,
              }
            : { eventId: event.id, jobId: ids.job, inputData: {} },
      },
    });
    const toolCallId = `decision:${row.id}`;
    const key = { turnId: ids.turn, toolCallId };
    return {
      id: row.id,
      key,
      resolve: () =>
        sokoBotRuntimeService.resolveDecision(ids.user, row.id, true),
      read: () =>
        prisma.sokoBotPendingDecision.findUniqueOrThrow({
          where: { id: row.id },
        }),
      reservation: async () =>
        (
          await db.query<
            import("@sokosumi/database").SokoBotDelegation & {
              jobId?: string | null;
            }
          >(
            `SELECT * FROM ${delegation} WHERE "turnId"=$1 AND "toolCallId"=$2`,
            [ids.turn, toolCallId],
          )
        ).rows[0] ?? null,
      links: async () =>
        (
          await db.query(
            `SELECT l."delegationId",l.network,l."jobId" FROM ${link("mainnet")} l JOIN ${delegation} d ON d.id=l."delegationId" WHERE d."turnId"=$1 AND d."toolCallId"=$2`,
            [ids.turn, toolCallId],
          )
        ).rows,
    };
  }
  async function cleanup() {
    for (const network of networks) {
      await db.query(
        `DELETE FROM ${net(network, "Job")} WHERE "workspaceId"=$1`,
        [ids.workspace],
      );
      await db.query(`DELETE FROM ${net(network, "Agent")} WHERE id=$1`, [
        ids.agent,
      ]);
      await db.query(
        `DELETE FROM ${net(network, "AgentPricing")} WHERE id=$1`,
        [ids.agent],
      );
    }
    await db.query(`DELETE FROM ${shared("soko_bot")} WHERE id=$1`, [ids.bot]);
    await db.query(`DELETE FROM ${shared("workspace")} WHERE id=$1`, [
      ids.workspace,
    ]);
    await db.query(`DELETE FROM ${shared("user")} WHERE id=$1`, [ids.user]);
    if (fixed.agentFixedPricingId) {
      await mainnet.unitValue.deleteMany({
        where: { agentFixedPricingId: fixed.agentFixedPricingId },
      });
      await mainnet.agentFixedPricing.delete({
        where: { id: fixed.agentFixedPricingId },
      });
    }
    await mainnet.creditCost.deleteMany({ where: { id: costId } });
  }
  return { ids, scope, eventId: event.id, decision, cleanup };
}

export function decisionSellerResponse(
  agentId: string,
  url: string | URL,
  body: unknown,
) {
  const request = new URL(url);
  if (request.hostname !== "seller.example.invalid")
    throw new Error("Unexpected seller host");
  if (request.pathname.endsWith("/provide_input"))
    return Response.json({ input_hash: "input", signature: "fixture" });
  if (!request.pathname.endsWith("/start_job") || typeof body !== "string")
    throw new Error("Unexpected seller request");
  const nonce = JSON.parse(body).identifier_from_purchaser;
  const now = Date.now();
  return Response.json({
    id: `seller-${nonce}`,
    input_hash: "input",
    identifierFromPurchaser: nonce,
    blockchainIdentifier: `purchase-${nonce}`,
    agentIdentifier: agentId,
    sellerVKey: "fixture",
    payByTime: now + 1000,
    submitResultTime: now + 2000,
    unlockTime: now + 3000,
    externalDisputeUnlockTime: now + 4000,
  });
}

/**
 * Commits `change` once the reservation is committed: before the last access
 * decision's first read, or right after that read.
 */
export function atLastAccessDecision(
  hire: { reservation: () => Promise<{ outcome: string | null } | null> },
  change: () => Promise<unknown>,
  when: "before" | "after its first read" = "before",
) {
  const gate = control.requirePreprodTurnMayProceed;
  let done = false;
  vi.spyOn(control, "requirePreprodTurnMayProceed").mockImplementation(
    async (...args) => {
      if (done || (await hire.reservation())?.outcome !== "processing")
        return gate(...args);
      done = true;
      if (when === "before") await change();
      const admitted = await gate(...args);
      if (when !== "before") await change();
      return admitted;
    },
  );
}
/**
 * Makes a write that records a refusal fail in the database, and counts the
 * tries: the receipt's or the reservation's write, every time or only the
 * first `failures` times, as a constraint or as a serialization failure.
 */
export async function refusalSettlementFault(
  db: Client,
  {
    failures = 2 ** 31 - 1,
    on = "receipt" as "receipt" | "reservation",
    serialization = false,
  } = {},
) {
  const counter = shared("refusal_settlement_fault_seq");
  const passes = shared("refusal_settlement_fault");
  const [table, untouched] =
    on === "receipt"
      ? [shared("soko_bot_tool_call"), `"disposition"::text <> 'REJECTED'`]
      : [shared("soko_bot_delegation"), `"outcome"::text = 'processing'`];
  await db.query(`CREATE SEQUENCE ${counter}`);
  await db.query(
    `CREATE FUNCTION ${passes}() RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN
      IF nextval('${counter}') > ${failures} THEN RETURN true; END IF;
      ${serialization ? "RAISE EXCEPTION 'injected' USING ERRCODE = '40001';" : "RETURN false;"}
    END $$`,
  );
  await db.query(
    `ALTER TABLE ${table} ADD CONSTRAINT "refusal_settlement_fault" CHECK (${untouched} OR ${passes}()) NOT VALID`,
  );
  return {
    tries: async () => {
      const { rows } = await db.query(
        `SELECT last_value::int AS n, is_called FROM ${counter}`,
      );
      return rows[0].is_called ? rows[0].n : 0;
    },
    clear: async () => {
      await db.query(
        `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS "refusal_settlement_fault"`,
      );
      await db.query(`DROP FUNCTION IF EXISTS ${passes}()`);
      await db.query(`DROP SEQUENCE IF EXISTS ${counter}`);
    },
  };
}

export async function decisionOrganization(ids: {
  user: string;
  workspace: string;
}) {
  const org = await prisma.organization.create({
    data: {
      name: "Hire workspace",
      slug: ids.workspace,
      preprodEnabled: true,
      members: {
        create: {
          userId: ids.user,
          role: "owner",
          seatAssignedAt: new Date(),
        },
      },
    },
  });
  await prisma.workspace.update({
    where: { id: ids.workspace },
    data: { userId: null, organizationId: org.id },
  });
  return org;
}
