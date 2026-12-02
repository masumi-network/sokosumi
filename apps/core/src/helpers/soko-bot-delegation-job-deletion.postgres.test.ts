import { appendFileSync } from "node:fs";
import type { Prisma } from "@sokosumi/database";
import { ssrfSafeFetch } from "@sokosumi/net";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { deleteSokoBot } from "@/services/soko-bot-deletion.service";
import { onSplitLayout } from "@/test/split-layout";
import { digests, refusal } from "@/test-fixtures/crossing-key-comparison";
import {
  decisionSellerResponse,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import {
  delegation,
  delegationJobGateSql,
  link,
  net,
  shared,
} from "@/test-fixtures/delegation-job";
import {
  delegationRole,
  grantDelegationRole,
} from "@/test-fixtures/delegation-job-reader";
import { deletePersonalWorkspace } from "./personal-workspace";
import { readDelegationReservation } from "./soko-bot-delegation-job";
import { prepareTasksForUserDeletion } from "./user-deletion-tasks";

vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});

const state = vi.hoisted(() => ({
  tx: undefined as Prisma.TransactionClient | undefined,
  counts: [] as unknown[],
}));
vi.mock("@/lib/db/prisma", async (original) => {
  const actual = await original<typeof import("@/lib/db/prisma")>();
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key, receiver) {
        if (state.tx) {
          if (key === "$transaction")
            return (run: (tx: Prisma.TransactionClient) => unknown) =>
              run(state.tx!);
          return Reflect.get(state.tx, key);
        }
        return Reflect.get(target, key, receiver);
      },
    }),
  };
});
vi.mock("./user-deletion-crossing-rules", async (original) => {
  const actual =
    await original<typeof import("./user-deletion-crossing-rules")>();
  return {
    ...actual,
    applyJobRules: async (...args: Parameters<typeof actual.applyJobRules>) => {
      const counts = await actual.applyJobRules(...args);
      state.counts.push(counts);
      return counts;
    },
  };
});
vi.mock("@sokosumi/net", async (original) => ({
  ...(await original<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));
vi.mock("@/helpers/job-purchase-registration", () => ({
  registerJobPurchase: async () => {},
}));
vi.mock("@/helpers/billing-notifications", async (original) => ({
  ...(await original<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: async () => {},
}));
vi.mock("@/services/polar-subscription-end.service", () => ({
  revokeCusoSubscription: vi.fn(),
  revokeSubscriptionsLeftByEnding: vi.fn(),
}));
vi.mock("@/services/soko-bot-integrations.service", () => ({
  revokeSokoBotIntegrationAccounts: async () => ({ failed: [] }),
}));
vi.mock("@/helpers/chat-room-mention-status", async (original) => ({
  ...(await original<typeof import("@/helpers/chat-room-mention-status")>()),
  publishChatRoomMentionStatuses: vi.fn(),
}));

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "deletion after a paid Soko Bot hire",
  () => {
    let db: Client, world: Awaited<ReturnType<typeof seedDecisionJob>>;
    beforeAll(async () => {
      db = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();
    });
    afterAll(async () => {
      await db.end();
      await prisma.$disconnect();
    });
    beforeEach(async () => {
      // The old tagged and untagged delegations share the new hire's turn, with equal split Job IDs.
      world = await seedDecisionJob(db);
      vi.mocked(ssrfSafeFetch).mockImplementation(async (url, init) =>
        decisionSellerResponse(world.ids.agent, url, init.body),
      );
      return world.cleanup;
    }, 60000);
    it.each(["account", "workspace", "bot", "direct turn delete"] as const)(
      "preserves the answer, counts and all other tables for %s",
      async (path) => {
        const hire = await world.decision("hire_agent");
        const result = await hire.resolve();
        const [current] = await hire.links();
        expect(current).toMatchObject({
          jobId: result.resultingEntityId,
          network: "mainnet",
        });
        const role = delegationRole();
        await db.query("BEGIN");
        try {
          await grantDelegationRole(db, role);
          await db.query("COMMIT");
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
        vi.useFakeTimers({ toFake: ["Date"] });
        const txRun = prisma.$transaction.bind(prisma);
        try {
          await txRun(
            async (tx) => {
              await tx.$executeRawUnsafe("SAVEPOINT before_fixture");
              state.tx = tx;
              const peer = {
                user: uuidv7(),
                workspace: uuidv7(),
                bot: uuidv7(),
                turn: uuidv7(),
                delegation: uuidv7(),
              };
              if (onSplitLayout) {
                // An independent owner, Workspace and turn survive deletion of the Mainnet payer.
                await tx.$executeRawUnsafe(
                  `INSERT INTO ${shared("user")}(id,name,email,"updatedAt","createdAt","emailVerified") VALUES ($1,'Peer',$1||'@example.invalid',now(),now(),false)`,
                  peer.user,
                );
                await tx.$executeRawUnsafe(
                  `INSERT INTO ${shared("workspace")}(id,"updatedAt","userId") VALUES ($1,now(),$2)`,
                  peer.workspace,
                  peer.user,
                );
                await tx.$executeRawUnsafe(
                  `INSERT INTO ${shared("soko_bot")}(id,"updatedAt","workspaceId") VALUES ($1,now(),$2)`,
                  peer.bot,
                  peer.workspace,
                );
                await tx.$executeRawUnsafe(
                  `INSERT INTO ${shared("soko_bot_turn")}(id,"updatedAt","workspaceId","sokoBotId",source,"clientTurnId","userMessage","capabilityNames","deadlineAt") VALUES ($1,now(),$2,$3,'CHAT','peer','peer','{}',now())`,
                  peer.turn,
                  peer.workspace,
                  peer.bot,
                );
                await tx.$executeRawUnsafe(
                  `UPDATE ${net("preprod", "Job")} SET id=$1,"workspaceId"=$2 WHERE id=$3`,
                  current.jobId,
                  peer.workspace,
                  world.ids.job,
                );
                await tx.$executeRawUnsafe(
                  `INSERT INTO ${delegation}(id,"updatedAt","turnId","toolCallId",kind,action,network,"jobId") VALUES ($1,now(),$2,'peer','JOB','hire_agent','preprod',$3)`,
                  peer.delegation,
                  peer.turn,
                  current.jobId,
                );
                await tx.$executeRawUnsafe(
                  `INSERT INTO ${link("preprod")}("delegationId",network,"jobId") VALUES ($1,'preprod',$2)`,
                  peer.delegation,
                  current.jobId,
                );
              }
              if (path === "workspace") {
                await tx.organization.create({
                  data: {
                    name: "Remaining",
                    slug: world.ids.user,
                    members: {
                      create: { userId: world.ids.user, role: "member" },
                    },
                  },
                });
              }
              await tx.$executeRawUnsafe("SAVEPOINT before_deletion");
              async function remove() {
                const { user, bot, turn } = world.ids;
                if (path === "account")
                  return prepareTasksForUserDeletion(user, prisma);
                if (path === "workspace") return deletePersonalWorkspace(user);
                if (path === "bot") return deleteSokoBot(bot);
                // No current periodic retention caller deletes a completed paid turn.
                return tx.sokoBotTurn.delete({
                  where: { id: turn },
                  select: { id: true },
                });
              }
              async function observe() {
                state.counts = [];
                await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
                const answer = await remove().catch((error) => ({
                  refusal: refusal(error),
                }));
                await tx.$executeRawUnsafe("RESET ROLE");
                const tables = (await digests(tx)).filter(
                  ({ name }) => !name.endsWith(".soko_bot_delegation_job"),
                );
                return { answer, tables, counts: state.counts };
              }
              try {
                await tx.$executeRawUnsafe(
                  `DELETE FROM ${link("mainnet")} WHERE "delegationId"=$1`,
                  current.delegationId,
                );
                const control = await observe();
                await tx.$executeRawUnsafe(
                  "ROLLBACK TO SAVEPOINT before_deletion",
                );
                const observed = await observe();
                expect(observed).toEqual(control);
                if (
                  process.env.DECISION_GATE_OUT &&
                  onSplitLayout &&
                  path === "account"
                ) {
                  appendFileSync(
                    process.env.DECISION_GATE_OUT,
                    JSON.stringify({ path, control, observed }) + "\n",
                  );
                }
                const [remaining] = await tx.$queryRawUnsafe<{ n: number }[]>(
                  `SELECT count(*)::int AS n FROM ${link("mainnet")} WHERE "delegationId"=$1`,
                  current.delegationId,
                );
                if (onSplitLayout) {
                  const [peerState] = await tx.$queryRawUnsafe<
                    { linkJob: string; columnJob: string | null }[]
                  >(
                    `SELECT l."jobId" AS "linkJob",d."jobId" AS "columnJob" FROM ${link("preprod")} l JOIN ${delegation} d ON d.id=l."delegationId" WHERE d.id=$1`,
                    peer.delegation,
                  );
                  expect(peerState.linkJob).toBe(current.jobId);
                  if (path === "account") {
                    expect(
                      await readDelegationReservation(
                        createNetworkScope("preprod"),
                        { turnId: peer.turn, toolCallId: "peer" },
                        "hireRecovery",
                      ),
                    ).toMatchObject({ jobId: current.jobId });
                    const counts = await tx.$queryRawUnsafe(
                      delegationJobGateSql("preprod", "id"),
                      "-infinity",
                      peer.delegation,
                    );
                    expect(counts).toEqual([
                      {
                        job_without_link: 0,
                        link_differs_from_column: 1,
                        link_differs_from_tag: 0,
                        column_names_missing_job: 0,
                      },
                    ]);
                    if (process.env.DECISION_GATE_OUT)
                      appendFileSync(
                        process.env.DECISION_GATE_OUT,
                        JSON.stringify({
                          network: "preprod",
                          after: "account deletion",
                          counts,
                        }) + "\n",
                      );
                  }
                  // The old shared FK points to Mainnet until slice 54-13.
                  expect(peerState.columnJob).toBe(
                    path === "account" ? null : current.jobId,
                  );
                }
                expect(remaining.n).toBe(path === "workspace" ? 1 : 0);
                await tx.$executeRawUnsafe(
                  "ROLLBACK TO SAVEPOINT before_fixture",
                );
              } finally {
                state.tx = undefined;
              }
            },
            { timeout: 120000, isolationLevel: "RepeatableRead" },
          );
        } finally {
          state.tx = undefined;
          vi.useRealTimers();
          await db.query(`DROP OWNED BY ${role}`);
          await db.query(`DROP ROLE ${role}`);
        }
      },
      120000,
    );
  },
);
