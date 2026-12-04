import "@hono/zod-openapi";
import { ssrfSafeFetch } from "@sokosumi/net";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import * as control from "@/helpers/preprod-control";
import * as delegationJobs from "@/helpers/soko-bot-delegation-job";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";
import {
  NETWORK_HEADER,
  networkScopeMiddleware,
} from "@/middleware/network-scope";
import mountJob from "@/routes/v1/jobs/[id]/get";
import mountInputRequest from "@/routes/v1/jobs/[id]/input-request/get";
import mountDecision from "@/routes/v1/soko-bots/me/decisions/[decisionId]/post";
import { sokoBotRuntimeService as runtime } from "@/services/soko-bot-runtime.service";
import { stubMasumiSyncHttp } from "@/test/masumi-sync-http";
import {
  expectFencedWrites,
  networkStatementInspector,
} from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import {
  atLastAccessDecision,
  decisionOrganization,
  decisionSellerResponse,
  refusalSettlementFault,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import { link, net, shared } from "@/test-fixtures/delegation-job";
import { waiterOn } from "@/test-fixtures/preprod-task-payment";
import { prepareDecision } from "./decision-claim";
import {
  createSellerReservationMarker,
  serializeSellerReservationMarker,
} from "./seller-recovery";

await vi.hoisted(async () => {
  if (process.env.DATABASE_SCHEMA_PREPROD !== "preprod") {
    vi.doMock("@/lib/auth", () => ({ auth: {} }));
    return;
  }
  vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
  await (
    await import("@/test-fixtures/delegation-job-history")
  ).useDelegationTestCopy();
});
vi.mock("@sokosumi/net", async (load) => ({
  ...(await load<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));

const inspect = networkStatementInspector();
type World = Awaited<ReturnType<typeof seedDecisionJob>>;
type Card = Awaited<ReturnType<World["decision"]>>;
const keys = [control.PREPROD_PAUSE_KEY, control.PREPROD_GENERATION_KEY];
const seller = vi.mocked(ssrfSafeFetch);
describe.runIf(
  onSplitLayout && process.env.RUN_DATABASE_INTEGRATION_TESTS === "true",
)("input approved on the turn's Network", () => {
  let world: World;
  let other: World;
  let db: Client;
  let node: ReturnType<typeof stubMasumiSyncHttp>;
  const scope = () => createNetworkScope("preprod");
  const pre = () => scope().networkDb;
  const snapshot = () =>
    `https://seller.example.invalid/preprod/${world.ids.agent}/`;
  async function setControl(key: string, value: string) {
    await prisma.syncMetadata.upsert({
      where: { key },
      update: { cursorId: value },
      create: { key, cursorId: value, lastSyncedAt: new Date() },
    });
  }
  const pause = () => setControl(keys[0], "paused");
  const raise = () => control.raisePreprodGeneration();
  const revoke = () =>
    prisma.user.update({
      where: { id: world.ids.user },
      data: { preprodEnabled: false },
    });
  const receipt = (card: Card) =>
    prisma.sokoBotToolCall.findUnique({
      where: { turnId_toolCallId: card.key },
    });
  async function links(card: Card) {
    const row = await card.reservation();
    if (!row) return [];
    return (
      await db.query(
        `SELECT "jobId" FROM ${link("preprod")} WHERE "delegationId"=$1`,
        [row.id],
      )
    ).rows.map((r) => r.jobId);
  }
  async function storedInput(eventId = world.eventId) {
    return pre().jobInput.findUnique({ where: { eventId } });
  }
  async function effects(
    card: Card,
    status: string,
    outcome?: string,
    disposition?: string,
  ) {
    expect((await card.read()).status).toBe(status);
    const attempt = await card.reservation();
    expect(attempt?.outcome).toBe(outcome);
    expect((await receipt(card))?.disposition).toBe(disposition);
    expect(await card.links()).toEqual([]);
    expect(await links(card)).toEqual(
      disposition && attempt ? [world.ids.job] : [],
    );
    expect(node.requests).toEqual([]);
    for (const network of ["mainnet", "preprod"] as const) {
      const current = createNetworkScope(network).networkDb;
      expect(
        await current.transaction.count({
          where: { userId: world.ids.user, amount: { lt: 0 } },
        }),
      ).toBe(0);
      expect(
        await current.jobPurchase.count({
          where: { job: { workspaceId: world.ids.workspace } },
        }),
      ).toBe(0);
    }
  }
  function routes(userId = world.ids.user) {
    const app = createNestedOpenAPIHono().onError(errorHandler);
    app.use("*", async (c, next) => {
      c.set("requestId", world.ids.turn);
      c.set("authContext", {
        actor: "user",
        userId,
        role: "user",
        organizationId: null,
        authenticationMethod: "session",
      });
      c.set("workspaceContext", {
        userId,
        organizationId: null,
        workspaceId: world.ids.workspace,
      });
      await next();
    });
    app.use("*", networkScopeMiddleware);
    mountDecision(app);
    mountJob(app);
    mountInputRequest(app);
    return app;
  }
  function resolve(
    card: Card,
    resolution = "ACCEPT",
    network = "preprod",
    userId?: string,
  ) {
    return routes(userId).request(`/me/decisions/${card.id}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [NETWORK_HEADER]: network,
      },
      body: JSON.stringify({ resolution }),
    });
  }
  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    other = await seedDecisionJob(db);
  }, 60000);
  beforeEach(async () => {
    world = await seedDecisionJob(db);
    await setControl(keys[0], "open");
    await setControl(keys[1], "3");
    await prisma.user.update({
      where: { id: world.ids.user },
      data: { preprodEnabled: true },
    });
    await prisma.sokoBotTurn.update({
      where: { id: world.ids.turn },
      data: { network: "preprod", preprodGeneration: 3 },
    });
    await pre().job.update({
      where: { id: world.ids.job },
      data: { ownerId: world.ids.user, agentApiBaseUrl: snapshot() },
    });
    await pre().jobEvent.create({
      data: {
        id: world.eventId,
        jobId: world.ids.job,
        status: "AWAITING_INPUT",
        inputSchema: '{"input_data":[]}',
      },
    });
    node = stubMasumiSyncHttp();
    seller
      .mockReset()
      .mockImplementation(async (url, init) =>
        decisionSellerResponse(world.ids.agent, url, init.body),
      );
  }, 60000);
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await world.cleanup();
  });
  afterAll(async () => {
    try {
      await prisma.syncMetadata.deleteMany({ where: { key: { in: keys } } });
      await other?.cleanup();
    } finally {
      await db?.end();
      await prisma.$disconnect();
      vi.unstubAllEnvs();
    }
  });

  async function failed(card: Card) {
    const proposal = (await card.read()).proposal;
    return prisma.sokoBotDelegation.create({
      data: {
        ...card.key,
        kind: "JOB",
        action: "provide_job_input",
        network: "preprod",
        preprodGeneration: 3,
        outcome: "failed",
        error: serializeSellerReservationMarker(
          createSellerReservationMarker("provide_job_input", proposal),
        ),
      },
    });
  }
  const linkTo = (attempt: { id: string }, jobId = world.ids.job) =>
    db.query(
      `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1,'preprod',$2)`,
      [attempt.id, jobId],
    );
  async function retryable(card: Card, jobId?: string) {
    await linkTo(await failed(card), jobId);
  }
  async function dispatched(
    card: Card,
    tool: "hire_agent" | "provide_job_input",
  ) {
    await linkTo(
      await prisma.sokoBotDelegation.create({
        data: {
          ...card.key,
          kind: "JOB",
          action: tool,
          network: "preprod",
          preprodGeneration: 3,
          outcome: "processing",
        },
      }),
    );
    if (tool === "provide_job_input")
      await pre().jobInput.create({
        data: { eventId: world.eventId, input: "{}" },
      });
  }
  /** An Organization admin whose own Network is Preprod, in a Workspace without it. */
  async function approverWithoutWorkspaceAccess() {
    const org = await decisionOrganization(world.ids);
    await prisma.organization.update({
      where: { id: org.id },
      data: { preprodEnabled: false },
    });
    // The acting member keeps Preprod by role.
    await prisma.user.update({
      where: { id: world.ids.user },
      data: { role: "admin" },
    });
    const approver = await prisma.user.create({
      data: {
        name: "Approver",
        email: `${world.ids.user}-answers@example.invalid`,
        emailVerified: true,
        preprodEnabled: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.member.create({
      data: { userId: approver.id, organizationId: org.id, role: "admin" },
    });
    return approver.id;
  }
  const everything = async (card: Card) => [
    await card.read(),
    await card.reservation(),
    await receipt(card),
    await links(card),
    await storedInput(),
  ];
  for (const state of ["PENDING", "PROCESSING"] as const) {
    it.each(["pause", "raise", "revoke", "confirmation"] as const)(
      `checks %s before admitting a ${state} input`,
      async (event) => {
        const card = await world.decision("provide_job_input", state);
        if (state === "PROCESSING") await failed(card);
        const before = await card.reservation();
        if (event !== "confirmation") await { pause, raise, revoke }[event]();
        await expect(
          prepareDecision(
            runtime["operations"],
            world.ids.user,
            card.id,
            true,
            true,
            event === "confirmation"
              ? { id: world.ids.turn, network: "preprod", preprodGeneration: 2 }
              : undefined,
            scope(),
          ),
        ).rejects.toMatchObject({
          kind:
            event === "pause"
              ? "preprod_paused"
              : event === "revoke"
                ? "preprod_access_required"
                : "soko_bot_network_stale",
        });
        await effects(
          card,
          event === "raise" || event === "revoke" ? "EXPIRED" : state,
          before?.outcome ?? undefined,
        );
        expect(await card.reservation()).toEqual(before);
        expect(seller).not.toHaveBeenCalled();
      },
    );
  }
  for (const tool of ["hire_agent", "provide_job_input"] as const) {
    for (const mode of ["reject", "recover"] as const) {
      it.each(["entitlement", "network"] as const)(
        `checks resolver %s before ${mode} for ${tool}`,
        async (gate) => {
          const card = await world.decision(
            tool,
            mode === "reject" ? "PENDING" : "PROCESSING",
          );
          if (mode === "recover") await dispatched(card, tool);
          const before = await card.read();
          const attempt = await card.reservation();
          if (gate === "entitlement") {
            // Asked without a request: only the claim can refuse.
            await revoke();
            await expect(
              runtime.resolveDecision(
                world.ids.user,
                card.id,
                mode !== "reject",
                true,
                undefined,
                scope(),
              ),
            ).rejects.toMatchObject({
              status: 403,
              cause: { kind: "preprod_access_required" },
            });
          } else {
            const response = await resolve(
              card,
              mode === "reject" ? "REJECT" : "ACCEPT",
              "mainnet",
            );
            expect(response.status).toBe(403);
            const body = await response.json();
            expect(body.kind).toBe("network_mismatch");
            expect(body).not.toHaveProperty("data");
          }
          expect(await card.read()).toEqual(before);
          expect(await card.reservation()).toEqual(attempt);
          expect(await receipt(card)).toBeNull();
          expect(seller).not.toHaveBeenCalled();
        },
      );
    }
  }
  for (const tool of ["hire_agent", "provide_job_input"] as const) {
    for (const state of ["PENDING", "PROCESSING"] as const) {
      for (const raised of [false, true]) {
        it.each(["ACCEPT", "REJECT", "confirmation"] as const)(
          `requires the approver's Preprod access in the Workspace before a ${state} ${tool} is read or changed (%s${raised ? ", generation raised" : ""})`,
          async (answer) => {
            const approver = await approverWithoutWorkspaceAccess();
            const card = await world.decision(tool, state);
            if (state === "PROCESSING") await dispatched(card, tool);
            if (raised) await raise();
            const before = await everything(card);
            if (answer === "confirmation") {
              // A confirming chat turn names no request Network.
              await expect(
                runtime.resolveDecision(approver, card.id, true, true, {
                  id: world.ids.turn,
                  network: "preprod",
                  preprodGeneration: 3,
                }),
              ).rejects.toMatchObject({
                status: 403,
                cause: { kind: "preprod_access_required" },
              });
            } else {
              const response = await resolve(card, answer, "preprod", approver);
              expect(response.status).toBe(403);
              const body = await response.json();
              expect(body.kind).toBe("preprod_access_required");
              expect(body).not.toHaveProperty("data");
            }
            expect(await everything(card)).toEqual(before);
            expect(seller).not.toHaveBeenCalled();
          },
        );
      }
    }
    it(
      "requires an entitled approver's request to name the turn's Network before a PENDING " +
        tool +
        " is changed",
      async () => {
        const approver = await approverWithoutWorkspaceAccess();
        await prisma.user.update({
          where: { id: approver },
          data: { role: "admin" },
        });
        const card = await world.decision(tool);
        await prisma.sokoBotPendingDecision.update({
          where: { id: card.id },
          data: { expiresAt: new Date(0) },
        });
        const before = await everything(card);
        const response = await resolve(card, "ACCEPT", "mainnet", approver);
        expect(response.status).toBe(403);
        expect((await response.json()).kind).toBe("network_mismatch");
        expect(await everything(card)).toEqual(before);
      },
    );
    it(`refuses the acting member without access before a dispatched ${tool} is expired`, async () => {
      const card = await world.decision(tool, "PROCESSING");
      await dispatched(card, tool);
      await revoke();
      await raise();
      const before = await everything(card);
      await expect(
        runtime.resolveDecision(
          world.ids.user,
          card.id,
          true,
          true,
          undefined,
          scope(),
        ),
      ).rejects.toMatchObject({
        status: 403,
        cause: { kind: "preprod_access_required" },
      });
      expect(await everything(card)).toEqual(before);
      expect(seller).not.toHaveBeenCalled();
    });
  }
  it.each([
    ["hire_agent", "preprod"],
    ["provide_job_input", "preprod"],
    ["hire_agent", "mainnet"],
  ] as const)(
    "finds no pending decision when a member with access rejects a processing %s on %s",
    async (tool, network) => {
      if (network === "mainnet")
        await prisma.sokoBotTurn.update({
          where: { id: world.ids.turn },
          data: { network, preprodGeneration: null },
        });
      const card = await world.decision(tool, "PROCESSING");
      if (network === "preprod") await dispatched(card, tool);
      const before = await everything(card);
      const response = await resolve(card, "REJECT", network);
      expect(response.status).toBe(422);
      expect((await response.json()).message).toBe(
        "Pending decision not found",
      );
      expect(await everything(card)).toEqual(before);
    },
  );
  /** A shared bot's turn in an Organization: who asked, a member, an admin and a stranger. */
  async function sharedBotCallers() {
    const org = await decisionOrganization(world.ids);
    await prisma.sokoBot.update({
      where: { id: world.ids.bot },
      data: { userId: null },
    });
    await prisma.member.updateMany({
      where: { userId: world.ids.user, organizationId: org.id },
      data: { role: "member" },
    });
    async function person(role?: "member" | "admin") {
      const user = await prisma.user.create({
        data: {
          name: role ?? "stranger",
          email: `${world.ids.user}-${role ?? "stranger"}@example.invalid`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      if (role)
        await prisma.member.create({
          data: { userId: user.id, organizationId: org.id, role },
        });
      return user.id;
    }
    return {
      asker: world.ids.user,
      member: await person("member"),
      admin: await person("admin"),
      stranger: await person(),
    };
  }
  const notFound = [422, "Pending decision not found"] as const;
  const notTheirs = [
    403,
    "Only the member who asked, or an organization owner or admin, can act on this turn",
  ] as const;
  it.each([
    ["asker", "PENDING", 200, undefined],
    ["member", "PENDING", ...notTheirs],
    ["admin", "PENDING", 200, undefined],
    ["stranger", "PENDING", ...notFound],
    ["asker", "PROCESSING", ...notFound],
    ["member", "PROCESSING", ...notFound],
    ["admin", "PROCESSING", ...notFound],
    ["stranger", "PROCESSING", ...notFound],
  ] as const)(
    "answers the %s rejecting a %s Mainnet decision of a shared bot as without Preprod",
    async (who, state, status, message) => {
      const callers = await sharedBotCallers();
      await prisma.sokoBotTurn.update({
        where: { id: world.ids.turn },
        data: { network: "mainnet", preprodGeneration: null },
      });
      const card = await world.decision("hire_agent", state);
      const before = await everything(card);
      const response = await resolve(card, "REJECT", "mainnet", callers[who]);
      expect(response.status).toBe(status);
      expect((await response.json()).message).toBe(message);
      if (status === 200) expect((await card.read()).status).toBe("REJECTED");
      else expect(await everything(card)).toEqual(before);
    },
  );
  it("finds no pending decision when a member rejects a processing decision of another kind on Preprod", async () => {
    const { member } = await sharedBotCallers();
    const card = await world.decision("hire_agent", "PROCESSING");
    await prisma.sokoBotPendingDecision.update({
      where: { id: card.id },
      data: { toolName: "archive_task" },
    });
    const before = await everything(card);
    const response = await resolve(card, "REJECT", "preprod", member);
    expect(response.status).toBe(notFound[0]);
    expect((await response.json()).message).toBe(notFound[1]);
    expect(await everything(card)).toEqual(before);
  });
  it.each(["hire_agent", "provide_job_input"] as const)(
    "finds no pending decision when a caller outside the Workspace rejects a processing %s on Preprod",
    async (tool) => {
      const { stranger } = await sharedBotCallers();
      const card = await world.decision(tool, "PROCESSING");
      await dispatched(card, tool);
      const before = await everything(card);
      const response = await resolve(card, "REJECT", "preprod", stranger);
      expect(response.status).toBe(notFound[0]);
      expect((await response.json()).message).toBe(notFound[1]);
      expect(await everything(card)).toEqual(before);
    },
  );
  it("finds no pending decision when a reject names no decision", async () => {
    const card = await world.decision("hire_agent", "PROCESSING");
    const response = await resolve(
      { ...card, id: world.ids.agent },
      "REJECT",
      "mainnet",
    );
    expect(response.status).toBe(notFound[0]);
    expect((await response.json()).message).toBe(notFound[1]);
  });
  it.each(["generation", "marker"] as const)(
    "refuses a failed input retry whose stored %s differs",
    async (change) => {
      const card = await world.decision("provide_job_input");
      await retryable(card);
      const marker = JSON.parse((await card.reservation())!.error!);
      await prisma.sokoBotDelegation.update({
        where: { turnId_toolCallId: card.key },
        data:
          change === "generation"
            ? { preprodGeneration: 2 }
            : {
                error: JSON.stringify({ ...marker, proposalHash: "different" }),
              },
      });
      const before = await card.reservation();
      await expect(card.resolve()).rejects.toMatchObject(
        change === "marker"
          ? { message: "Agent Job input retry was already reserved" }
          : { kind: "soko_bot_network_stale" },
      );
      expect(await card.reservation()).toEqual(before);
      expect((await card.read()).status).toBe(
        change === "marker" ? "PROCESSING" : "EXPIRED",
      );
      expect(await receipt(card)).toBeNull();
      expect(seller).not.toHaveBeenCalled();
    },
  );
  it.each(["generation", "marker"] as const)(
    "preserves a failed input attempt whose %s changes before it is reserved",
    async (change) => {
      const card = await world.decision("provide_job_input");
      await retryable(card);
      const changed =
        change === "generation"
          ? { preprodGeneration: 4 }
          : {
              error: serializeSellerReservationMarker(
                createSellerReservationMarker(
                  "provide_job_input",
                  (await card.read()).proposal,
                ),
              ),
            };
      const stamp = control.networkStamp;
      vi.spyOn(control, "networkStamp").mockImplementationOnce(
        async (...args) => {
          await prisma.sokoBotDelegation.update({
            where: { turnId_toolCallId: card.key },
            data: changed,
          });
          return stamp(...args);
        },
      );
      await expect(card.resolve()).rejects.toThrow();
      expect(await card.reservation()).toMatchObject({
        ...changed,
        outcome: "failed",
      });
      expect(await receipt(card)).toBeNull();
      expect(seller).not.toHaveBeenCalled();
    },
  );
  it("refuses a resumed input retry whose attempt changed since the claim read it", async () => {
    const card = await world.decision("provide_job_input", "PROCESSING");
    await retryable(card);
    const gate = control.requirePreprodTurnMayProceed;
    let replacement: Awaited<ReturnType<Card["reservation"]>>;
    vi.spyOn(control, "requirePreprodTurnMayProceed").mockImplementationOnce(
      async (...args) => {
        await prisma.sokoBotDelegation.update({
          where: { turnId_toolCallId: card.key },
          data: {
            error: serializeSellerReservationMarker(
              createSellerReservationMarker(
                "provide_job_input",
                (await card.read()).proposal,
              ),
            ),
          },
        });
        replacement = await card.reservation();
        return gate(...args);
      },
    );
    await expect(card.resolve()).rejects.toThrow(
      "Agent Job input retry was already reserved",
    );
    expect(await card.reservation()).toEqual(replacement!);
    expect(await receipt(card)).toBeNull();
    expect(seller).not.toHaveBeenCalled();
  });
  it("reserves no input retry whose attempt is linked to another Job", async () => {
    const card = await world.decision("provide_job_input");
    await retryable(card, other.ids.job);
    const before = await card.reservation();
    await expect(card.resolve()).rejects.toThrow(
      "Job no longer awaits this input",
    );
    expect(await card.reservation()).toEqual(before);
    expect(await links(card)).toEqual([other.ids.job]);
    expect((await card.read()).status).toBe("PENDING");
    expect(await receipt(card)).toBeNull();
    expect(seller).not.toHaveBeenCalled();
  });
  it.each(["owner", "workspace", "job"] as const)(
    "reads the durable input for the proposed %s",
    async (field) => {
      const card = await world.decision("provide_job_input");
      await pre().jobInput.create({
        data: { eventId: world.eventId, input: "{}" },
      });
      if (field === "job") {
        const proposal = (await card.read()).proposal as {
          eventId: string;
          inputData: object;
        };
        await prisma.sokoBotPendingDecision.update({
          where: { id: card.id },
          data: { proposal: { ...proposal, jobId: other.ids.job } },
        });
      } else
        await pre().job.update({
          where: { id: world.ids.job },
          data:
            field === "owner"
              ? { ownerId: other.ids.user }
              : { workspaceId: other.ids.workspace },
        });
      try {
        await expect(card.resolve()).rejects.toThrow(
          "Job no longer awaits this input",
        );
        await effects(card, "PENDING");
        expect(seller).not.toHaveBeenCalled();
      } finally {
        await pre().job.update({
          where: { id: world.ids.job },
          data: { workspaceId: world.ids.workspace },
        });
      }
    },
  );
  it.each(["pause", "raise"] as const)(
    "checks %s inside the input reservation",
    async (event) => {
      const card = await world.decision("provide_job_input");
      const stamp = control.networkStamp;
      vi.spyOn(control, "networkStamp").mockImplementationOnce(
        async (...args) => {
          await { pause, raise }[event]();
          return stamp(...args);
        },
      );
      await expect(card.resolve()).rejects.toMatchObject({
        status: event === "raise" ? 409 : 503,
      });
      await effects(card, event === "pause" ? "PENDING" : "EXPIRED");
      expect(await storedInput()).toBeNull();
      expect(seller).not.toHaveBeenCalled();
    },
  );
  it("reserves no input when access ended after the claim", async () => {
    const card = await world.decision("provide_job_input");
    const read = delegationJobs.readDelegationReservation;
    vi.spyOn(
      delegationJobs,
      "readDelegationReservation",
    ).mockImplementationOnce(async (...args) => {
      await revoke();
      return read(...args);
    });
    await expect(card.resolve()).rejects.toMatchObject({
      kind: "preprod_access_required",
    });
    expect(seller).not.toHaveBeenCalled();
    await effects(card, "EXPIRED");
  });
  it("checks current access after the input reservation commits", async () => {
    const card = await world.decision("provide_job_input");
    const stamp = control.networkStamp;
    vi.spyOn(control, "networkStamp").mockImplementationOnce(
      async (...args) => {
        const current = await stamp(...args);
        await revoke();
        return current;
      },
    );
    await expect(card.resolve()).rejects.toMatchObject({
      kind: "preprod_access_required",
    });
    expect(seller).not.toHaveBeenCalled();
    expect(await card.reservation()).toMatchObject({
      network: "preprod",
      preprodGeneration: 3,
    });
    await effects(card, "EXPIRED", "failed", "REJECTED");
    expect(await storedInput()).toBeNull();
  });
  it.each(["pause", "raise"] as const)(
    "settles a reserved input before dispatch on %s",
    async (event) => {
      const card = await world.decision("provide_job_input");
      atLastAccessDecision(card, { pause, raise }[event]);
      await expect(card.resolve()).rejects.toMatchObject({
        kind: event === "pause" ? "preprod_paused" : "soko_bot_network_stale",
      });
      expect(seller).not.toHaveBeenCalled();
      await effects(
        card,
        event === "pause" ? "PENDING" : "EXPIRED",
        "failed",
        "REJECTED",
      );
      if (event === "raise") return;
      vi.mocked(control.requirePreprodTurnMayProceed).mockRestore();
      await setControl(keys[0], "open");
      expect((await card.resolve()).status).toBe("ACCEPTED");
      expect(seller).toHaveBeenCalledOnce();
      await effects(card, "ACCEPTED", "accepted", "APPLIED");
    },
  );
  it("keeps a concurrent expiry when it settles a refused input", async () => {
    const card = await world.decision("provide_job_input");
    const holder = new Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    const pid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0]
      .pid;
    let expired: Promise<unknown> | undefined;
    atLastAccessDecision(card, async () => {
      await pause();
      await holder.query("BEGIN");
      await holder.query(
        `UPDATE ${shared("soko_bot_pending_decision")} SET status='EXPIRED' WHERE id=$1`,
        [card.id],
      );
      // The expiry commits once the settling transaction waits for it.
      expired = waiterOn(db, pid).finally(() => holder.query("COMMIT"));
    });
    try {
      await expect(card.resolve()).rejects.toMatchObject({
        kind: "preprod_paused",
      });
      expect(expired).toBeDefined();
      await expired;
      expect(seller).not.toHaveBeenCalled();
      await effects(card, "EXPIRED", "failed", "REJECTED");
    } finally {
      await expired?.catch(() => undefined);
      await holder.end();
    }
  });
  type Fault = Awaited<ReturnType<typeof refusalSettlementFault>>;
  it.each([1, 2])(
    "answers the input's refusal when recording it commits after %i failed attempts",
    async (failures) => {
      const card = await world.decision("provide_job_input");
      let fault: Fault | undefined;
      atLastAccessDecision(card, async () => {
        await pause();
        fault = await refusalSettlementFault(db, { failures });
      });
      try {
        await expect(card.resolve()).rejects.toMatchObject({
          kind: "preprod_paused",
        });
      } finally {
        await fault?.clear();
      }
      expect(seller).not.toHaveBeenCalled();
      await effects(card, "PENDING", "failed", "REJECTED");
    },
  );
  it.each([
    ["the receipt cannot be written", { on: "receipt" }, "ambiguous"],
    ["the reservation cannot be written", { on: "reservation" }, "processing"],
    ["every try fails to serialize", { serialization: true }, "ambiguous"],
  ] as const)(
    "keeps a refused input's outcome unresolved after three tries when %s",
    async (_, options, outcome) => {
      const card = await world.decision("provide_job_input");
      let fault: Fault | undefined;
      let tries = 0;
      atLastAccessDecision(card, async () => {
        await pause();
        fault = await refusalSettlementFault(db, options);
      });
      try {
        await expect(card.resolve()).rejects.toThrow(
          "Pending decision processing outcome is ambiguous",
        );
        tries = (await fault?.tries()) ?? 0;
      } finally {
        await fault?.clear();
      }
      // The reservation fault also meets the last write that marks it.
      expect(tries).toBeGreaterThan(0);
      expect(tries).toBeLessThanOrEqual(
        "on" in options && options.on === "reservation" ? 4 : 3,
      );
      expect(seller).not.toHaveBeenCalled();
      await effects(card, "PROCESSING", outcome, "UNKNOWN");
    },
    30_000,
  );
  it("takes the input's last access decision from one moment", async () => {
    const card = await world.decision("provide_job_input");
    atLastAccessDecision(card, revoke, "after its first read");
    await expect(card.resolve()).rejects.toMatchObject({
      kind: "preprod_access_required",
    });
    expect(seller).toHaveBeenCalledOnce();
    await effects(card, "PROCESSING", "ambiguous", "UNKNOWN");
    expect(await storedInput()).toBeNull();
  });
  it.each([false, true])(
    "requires the acting member's Workspace membership before an input is sent (platform role %s)",
    async (platform) => {
      const org = await decisionOrganization(world.ids);
      const card = await world.decision("provide_job_input");
      const actor = await prisma.user.create({
        data: {
          name: "Acting member",
          email: `${world.ids.user}-acts@example.invalid`,
          emailVerified: true,
          preprodEnabled: true,
          ...(platform ? { role: "admin" } : {}),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const membership = { userId: actor.id, organizationId: org.id };
      await prisma.member.create({
        data: { ...membership, role: "member", seatAssignedAt: new Date() },
      });
      await prisma.sokoBot.update({
        where: { id: world.ids.bot },
        data: { userId: null },
      });
      await prisma.sokoBotPendingDecision.update({
        where: { id: card.id },
        data: { requestedByUserId: actor.id },
      });
      await prisma.sokoBotTurn.update({
        where: { id: world.ids.turn },
        data: { askedByUserId: world.ids.user },
      });
      await pre().job.update({
        where: { id: world.ids.job },
        data: { ownerId: actor.id },
      });
      // A shared bot reaches the Jobs its own turns hired.
      await db.query(
        `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1,'preprod',$2)`,
        [world.ids.preprod, world.ids.job],
      );
      atLastAccessDecision(card, () =>
        prisma.member.deleteMany({ where: membership }),
      );
      await expect(card.resolve()).rejects.toMatchObject({
        kind: "preprod_access_required",
      });
      expect(seller).not.toHaveBeenCalled();
      await effects(card, "EXPIRED", "failed", "REJECTED");
    },
  );
  it.each(["access revoked", "membership removed", "role lowered"] as const)(
    "requires that the approving member may still approve before an input is sent (%s)",
    async (change) => {
      const org = await decisionOrganization(world.ids);
      const byOrganization = change === "access revoked";
      if (byOrganization)
        await prisma.user.update({
          where: { id: world.ids.user },
          data: { role: "admin" },
        });
      const approver = await prisma.user.create({
        data: {
          name: "Approver",
          email: `${world.ids.user}-answers@example.invalid`,
          emailVerified: true,
          ...(byOrganization ? {} : { role: "admin" }),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const membership = { userId: approver.id, organizationId: org.id };
      await prisma.member.create({ data: { ...membership, role: "admin" } });
      const card = await world.decision("provide_job_input");
      atLastAccessDecision(card, () =>
        byOrganization
          ? prisma.organization.update({
              where: { id: org.id },
              data: { preprodEnabled: false },
            })
          : change === "role lowered"
            ? prisma.member.updateMany({
                where: membership,
                data: { role: "member" },
              })
            : prisma.member.deleteMany({ where: membership }),
      );
      await expect(
        runtime.resolveDecision(
          approver.id,
          card.id,
          true,
          true,
          undefined,
          scope(),
        ),
      ).rejects.toThrow();
      expect(seller).not.toHaveBeenCalled();
      await effects(card, "PENDING", "failed", "REJECTED");
    },
  );
  it.each(["reservation", "retry"] as const)(
    "rolls the input %s back when its Job is deleted first",
    async (attempt) => {
      const card = await world.decision("provide_job_input");
      if (attempt === "retry") await retryable(card);
      const stamp = control.networkStamp;
      vi.spyOn(control, "networkStamp").mockImplementationOnce(
        async (...args) => {
          await db.query(`DELETE FROM ${net("preprod", "Job")} WHERE id=$1`, [
            world.ids.job,
          ]);
          return stamp(...args);
        },
      );
      await expect(card.resolve()).rejects.toThrow(
        attempt === "retry" ? "Job no longer awaits this input" : "",
      );
      expect(seller).not.toHaveBeenCalled();
      await effects(
        card,
        "PENDING",
        attempt === "retry" ? "failed" : undefined,
      );
    },
  );
  it.each(["reservation", "retry"] as const)(
    "holds a Job deletion until the input %s that locked it commits",
    async (attempt) => {
      const card = await world.decision("provide_job_input");
      if (attempt === "retry") await retryable(card);
      // The statement the transaction sends once it holds its Job lock.
      const next =
        attempt === "retry"
          ? `UPDATE ${shared("soko_bot_delegation")} `
          : `INSERT INTO ${link("preprod")}`;
      const deleting = new Client({
        connectionString: process.env.DATABASE_URL,
      });
      await deleting.connect();
      const pid = (await deleting.query("SELECT pg_backend_pid() AS pid"))
        .rows[0].pid;
      const original = Client.prototype.query;
      const query = (on: Client, ...args: unknown[]) =>
        Reflect.apply(original, on, args) as Promise<{ rows: { n: number }[] }>;
      async function blocked() {
        for (let tries = 0; tries < 400; tries += 1) {
          const { rows } = await query(
            db,
            "SELECT cardinality(pg_blocking_pids($1::int)) AS n",
            [pid],
          );
          if (rows[0].n > 0) return true;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return false;
      }
      let removal: Promise<unknown> | undefined;
      let waited: boolean | undefined;
      const spy = vi
        .spyOn(Client.prototype, "query")
        .mockImplementation(function (this: Client, ...args: unknown[]) {
          const first = args[0] as string | { text?: string };
          const sql = typeof first === "string" ? first : first?.text;
          const send = () => query(this, ...args);
          if (removal || !sql?.includes(next)) return send();
          removal = query(
            deleting,
            `DELETE FROM ${net("preprod", "Job")} WHERE id=$1`,
            [world.ids.job],
          );
          return Promise.race([blocked(), removal.then(() => false)]).then(
            (held) => {
              waited = held;
              return send();
            },
          );
        } as never);
      seller.mockImplementationOnce(async (url, init) => {
        await removal;
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      try {
        await expect(card.resolve()).rejects.toThrow(
          "Job no longer awaits this input",
        );
        expect(waited).toBe(true);
        expect(seller).toHaveBeenCalledOnce();
        expect((await card.read()).status).toBe("PROCESSING");
        expect((await card.reservation())?.outcome).toBe("ambiguous");
        expect(await links(card)).toEqual([]);
        expect((await receipt(card))?.disposition).toBe("UNKNOWN");
      } finally {
        spy.mockRestore();
        await removal?.catch(() => undefined);
        await deleting.end();
      }
    },
  );
  it("serializes the input reservation with the operator pause", async () => {
    const card = await world.decision("provide_job_input");
    const stamp = control.networkStamp;
    const pid = (await db.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    let waited = false;
    vi.spyOn(control, "networkStamp").mockImplementationOnce(
      async (...args) => {
        await db.query("BEGIN");
        await db.query(
          `UPDATE ${shared("sync_metadata")} SET "cursorId"='paused' WHERE key=$1`,
          [keys[0]],
        );
        const pending = stamp(...args);
        try {
          waited = await Promise.race([
            waiterOn(db, pid).then(() => true),
            pending.then(() => false),
          ]);
        } finally {
          await db.query("COMMIT");
        }
        return pending;
      },
    );
    await expect(card.resolve()).rejects.toMatchObject({
      kind: "preprod_paused",
    });
    expect(waited).toBe(true);
    await effects(card, "PENDING");
    expect(seller).not.toHaveBeenCalled();
  });
  it.each(["pause", "raise", "revoke"] as const)(
    "keeps the dispatched input processing after %s",
    async (event) => {
      const card = await world.decision("provide_job_input");
      seller.mockImplementationOnce(async (url, init) => {
        await { pause, raise, revoke }[event]();
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      await expect(card.resolve()).rejects.toMatchObject({
        status: event === "pause" ? 503 : event === "raise" ? 409 : 403,
      });
      await effects(card, "PROCESSING", "ambiguous", "UNKNOWN");
      expect(await storedInput()).toBeNull();
      expect(seller).toHaveBeenCalledOnce();
    },
  );
  it.each([
    ["success", "generation"],
    ["rejection", "generation"],
    ["success", "attempt"],
    ["rejection", "attempt"],
  ] as const)(
    "writes nothing on seller %s when the reservation's %s changed",
    async (result, changed) => {
      const card = await world.decision("provide_job_input");
      let replacement: Awaited<ReturnType<Card["reservation"]>>;
      seller.mockImplementationOnce(async (url, init) => {
        if (changed === "generation") await raise();
        await prisma.sokoBotDelegation.update({
          where: { turnId_toolCallId: card.key },
          data:
            changed === "generation"
              ? { preprodGeneration: 4 }
              : {
                  error: serializeSellerReservationMarker(
                    createSellerReservationMarker(
                      "provide_job_input",
                      (await card.read()).proposal,
                    ),
                  ),
                },
        });
        replacement = await card.reservation();
        return result === "success"
          ? decisionSellerResponse(world.ids.agent, url, init.body)
          : new Response(null, { status: 400 });
      });
      await expect(card.resolve()).rejects.toThrow();
      expect(await card.reservation()).toEqual(replacement!);
      expect(await storedInput()).toBeNull();
      await effects(card, "PROCESSING", "processing", "UNKNOWN");
      expect(seller).toHaveBeenCalledOnce();
    },
  );
  it.each(["owned", "other owner", "other workspace"] as const)(
    "reads an input committed during dispatch for %s",
    async (owner) => {
      const card = await world.decision("provide_job_input");
      let concurrentId: string;
      seller.mockImplementationOnce(async (url, init) => {
        if (owner !== "owned")
          await pre().job.update({
            where: { id: world.ids.job },
            data:
              owner === "other owner"
                ? { ownerId: other.ids.user }
                : { workspaceId: other.ids.workspace },
          });
        concurrentId = (
          await pre().jobInput.create({
            data: { eventId: world.eventId, input: "concurrent" },
          })
        ).id;
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      try {
        if (owner === "owned") {
          const result = await card.resolve();
          expect(result.resultingEntityId).toBe(concurrentId!);
          expect((await receipt(card))?.targetId).toBe(concurrentId!);
          await effects(card, "ACCEPTED", "accepted", "APPLIED");
        } else {
          await expect(card.resolve()).rejects.toThrow(
            "Job no longer awaits this input",
          );
          await effects(card, "PROCESSING", "ambiguous", "UNKNOWN");
        }
        expect(await storedInput()).toMatchObject({
          id: concurrentId!,
          input: "concurrent",
        });
        expect(seller).toHaveBeenCalledOnce();
      } finally {
        await pre().job.update({
          where: { id: world.ids.job },
          data: { workspaceId: world.ids.workspace },
        });
      }
    },
  );
  it("recovers a committed input through a pause on the turn's Network", async () => {
    const card = await world.decision("provide_job_input");
    const twin = await world.scope.networkDb.jobInput.create({
      data: { eventId: world.eventId, input: "mainnet" },
    });
    const trace = recordStatements();
    seller.mockImplementationOnce(async (url, init) => {
      expect(String(url)).toBe(snapshot() + "provide_input");
      const open = new Set<Client>();
      for (const [index, text] of trace.texts.entries()) {
        if (text === "BEGIN") open.add(trace.clients[index]);
        if (text === "COMMIT" || text === "ROLLBACK")
          open.delete(trace.clients[index]);
      }
      expect(open.size).toBe(0);
      expect(await card.reservation()).toMatchObject({
        outcome: "processing",
        network: "preprod",
        preprodGeneration: 3,
      });
      expect(await links(card)).toEqual([world.ids.job]);
      return decisionSellerResponse(world.ids.agent, url, init.body);
    });
    const applied = await card.resolve().finally(trace.restore);
    const entries = await inspect(trace, "preprod");
    expectFencedWrites(entries, "shared.sync_metadata", [
      "preprod.soko_bot_delegation_job",
      "preprod.jobInput",
    ]);
    const stored = await storedInput();
    expect(applied.resultingEntityId).toBe(stored?.id);
    expect(applied.resultingEntityId).not.toBe(twin.id);
    expect((await receipt(card))?.targetId).toBe(stored?.id);
    await prisma.sokoBotPendingDecision.update({
      where: { id: card.id },
      data: { status: "PROCESSING", resultingEntityId: null },
    });
    await pause();
    const recovered = await card.resolve();
    expect(recovered).toMatchObject({
      status: "ACCEPTED",
      resultingEntityId: stored!.id,
    });
    expect(seller).toHaveBeenCalledOnce();
    await effects(card, "ACCEPTED", "accepted", "APPLIED");
  });
  it.each([
    ["rejects", 400, "PENDING", "failed", "REJECTED"],
    ["fails on", 500, "PROCESSING", "ambiguous", "UNKNOWN"],
  ] as const)(
    "records an input the seller %s and retries only a rejection",
    async (_, status, decision, outcome, disposition) => {
      const card = await world.decision("provide_job_input");
      seller.mockResolvedValueOnce(new Response(null, { status }));
      await expect(card.resolve()).rejects.toThrow();
      await effects(card, decision, outcome, disposition);
      expect(await storedInput()).toBeNull();
      if (status === 400) {
        expect((await card.resolve()).status).toBe("ACCEPTED");
        await effects(card, "ACCEPTED", "accepted", "APPLIED");
      } else {
        await expect(card.resolve()).rejects.toThrow(
          "Pending decision processing outcome is ambiguous",
        );
      }
      expect(seller).toHaveBeenCalledTimes(status === 400 ? 2 : 1);
    },
  );
  it("sends one input when approval is repeated during dispatch", async () => {
    const card = await world.decision("provide_job_input");
    seller.mockImplementationOnce(async (url, init) => {
      await expect(card.resolve()).rejects.toThrow(
        "Pending decision processing outcome is ambiguous",
      );
      return decisionSellerResponse(world.ids.agent, url, init.body);
    });
    expect((await card.resolve()).status).toBe("ACCEPTED");
    expect(seller).toHaveBeenCalledOnce();
    await effects(card, "ACCEPTED", "accepted", "APPLIED");
  });
  it.each([false, true])(
    "carries one Preprod turn from hire to input through the routes (Mainnet namesake %s)",
    async (namesake) => {
      const read = async (path: string, network = "preprod") => {
        const response = await routes().request(path, {
          headers: { [NETWORK_HEADER]: network },
        });
        return { status: response.status, body: await response.json() };
      };
      node.purchaseId = (input) => `purchase-${input.identifierFromPurchaser}`;
      await pre().agent.update({
        where: { id: world.ids.agent },
        data: { apiBaseUrl: snapshot(), paymentType: "WEB3_CARDANO_V1" },
      });
      await pre().creditCost.upsert({
        where: { unit: "lovelace" },
        create: { unit: "lovelace", centsPerUnit: 10000n },
        update: { centsPerUnit: 10000n },
      });
      await pre().agentPricing.update({
        where: { id: world.ids.agent },
        data: {
          pricingType: "FIXED",
          fixedPricing: {
            create: {
              amounts: { create: { unit: "lovelace", amount: 5000000n } },
            },
          },
        },
      });
      const hire = await world.decision("hire_agent");
      const hired = await resolve(hire);
      expect(hired.status).toBe(200);
      const jobId: string = (await hired.json()).data.resultingEntityId;
      expect(
        await pre().job.findUnique({ where: { id: jobId } }),
      ).toMatchObject({
        ownerId: world.ids.user,
        workspaceId: world.ids.workspace,
      });
      const event = await pre().jobEvent.create({
        data: {
          jobId,
          status: "AWAITING_INPUT",
          inputSchema: '{"input_data":[]}',
        },
      });
      const mainnet = world.scope.networkDb;
      if (namesake) {
        await db.query(
          `INSERT INTO ${net("mainnet", "Job")}(id,"updatedAt","agentId","agentJobId","jobType","workspaceId","ownerId")
          VALUES ($1,now(),$2,'namesake','FREE',$3,$4)`,
          [jobId, other.ids.agent, other.ids.workspace, other.ids.user],
        );
        await mainnet.jobEvent.create({
          data: {
            id: event.id,
            jobId,
            status: "AWAITING_INPUT",
            inputSchema: '{"input_data":[{"id":"namesake"}]}',
          },
        });
      }
      try {
        expect(await read(`/${jobId}`)).toMatchObject({
          status: 200,
          body: { data: { id: jobId } },
        });
        expect((await read(`/${jobId}`, "mainnet")).status).toBe(404);
        expect(await read(`/${jobId}/input-request`)).toMatchObject({
          status: 200,
          body: {
            data: { eventId: event.id, inputSchema: '{"input_data":[]}' },
          },
        });
        const card = await world.decision("provide_job_input");
        await prisma.sokoBotPendingDecision.update({
          where: { id: card.id },
          data: { proposal: { eventId: event.id, jobId, inputData: {} } },
        });
        const answered = await resolve(card);
        expect(answered.status).toBe(200);
        const inputId: string = (await answered.json()).data.resultingEntityId;
        expect(await storedInput(event.id)).toMatchObject({ id: inputId });
        expect((await receipt(card))?.targetId).toBe(inputId);
        for (const replayed of [hire, card])
          expect((await resolve(replayed)).status).toBeGreaterThanOrEqual(400);
        expect(
          seller.mock.calls.map(([url]) => String(url).replace(snapshot(), "")),
        ).toEqual(["start_job", "provide_input"]);
        expect(node.requests.map(({ url }) => url)).toEqual([
          "https://preprod.example.com/payment/purchase",
        ]);
        expect(
          await mainnet.jobInput.count({ where: { eventId: event.id } }),
        ).toBe(0);
        expect(
          await mainnet.job.count({
            where: { id: jobId, ownerId: world.ids.user },
          }),
        ).toBe(0);
        const ledger = { userId: world.ids.user, amount: { lt: 0 } };
        expect(await mainnet.transaction.count({ where: ledger })).toBe(0);
        expect(await pre().transaction.count({ where: ledger })).toBe(1);
        expect(await mainnet.jobPurchase.count({ where: { jobId } })).toBe(0);
        expect(await pre().jobPurchase.count({ where: { jobId } })).toBe(1);
      } finally {
        if (namesake)
          await db.query(`DELETE FROM ${net("mainnet", "Job")} WHERE id=$1`, [
            jobId,
          ]);
      }
    },
  );
});
