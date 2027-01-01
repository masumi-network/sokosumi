/**
 * The per-bot limits hold for parallel requests: installed skills, MCP servers
 * and waiting background checks.
 */
import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { AuthorizedSokoBotRuntime } from "@/services/soko-bot-runtime.service";
import { addSokoBotMcpServer } from "./soko-bot-mcp.service";
import { installSkill } from "./soko-bot-skills.service";
import { registerWatch } from "./soko-bot-watches.service";

vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@/clients/mcp.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/mcp.client")>()),
  listMcpServerTools: async () => [],
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const PARALLEL = 5;

describe.runIf(enabled)("Soko Bot limits on PostgreSQL", () => {
  const userId = randomUUID();
  const organizationId = randomUUID();
  let workspaceId: string;
  let botId: string;
  let roomId: string;
  let turnIds: string[];

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Limits",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
    // A channel belongs to an Organization.
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Limits",
        slug: `limits-${organizationId}`,
        createdAt: new Date(),
      },
    });
    botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId, versionId: "v36", status: "RUNNING" },
      })
    ).id;
    roomId = (
      await prisma.chatRoom.create({
        data: {
          kind: "channel",
          name: "Limits",
          slug: `limits-${userId.slice(0, 8)}`,
          discoverability: "public",
          organizationId,
          createdByUserId: userId,
          sokoBotMembers: { create: { sokoBotId: botId } },
        },
      })
    ).id;
    // One turn each: requests from one turn queue on its runtime-event lock.
    turnIds = Array.from({ length: PARALLEL }, () => randomUUID());
    await prisma.sokoBotTurn.createMany({
      data: turnIds.map((id) => ({
        id,
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        versionId: "v36",
        source: "SCHEDULE",
        status: "RUNNING",
        clientTurnId: `schedule:${randomUUID()}:2026-11-29T18:00:00.000Z`,
        userMessage: "Wait for replies.",
        capabilityNames: ["wait_for"],
        deadlineAt: new Date(Date.now() + 30 * 60_000),
        leaseExpiresAt: new Date(Date.now() + 30 * 60_000),
      })),
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.sokoBotWatch.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.chatRoom.deleteMany({ where: { createdByUserId: userId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
    await prisma.workspace.deleteMany({ where: { userId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  // `FOR UPDATE` on the bot holds back every insert of a child row, so each
  // request counts before any of them can write.
  async function parallel(run: (index: number) => Promise<unknown>) {
    let requests!: Promise<PromiseSettledResult<unknown>[]>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM ${sharedTable("soko_bot")} WHERE "id" = ${botId}::uuid FOR UPDATE`;
      requests = Promise.allSettled(
        Array.from({ length: PARALLEL }, (_, i) => run(i)),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    return requests;
  }

  const fulfilled = (results: PromiseSettledResult<unknown>[]) =>
    results.filter((result) => result.status === "fulfilled").length;

  it("keeps installed skills at 25", async () => {
    await prisma.sokoBotInstalledSkill.createMany({
      data: Array.from({ length: 24 }, (_, i) => ({
        sokoBotId: botId,
        userId,
        slug: `o/r/seed-${i}`,
        name: `seed-${i}`,
        description: "",
        markdown: "",
        sourceUrl: "https://example.test",
        sourceRef: "main",
      })),
    });
    const tree = Array.from({ length: PARALLEL }, (_, i) => ({
      path: `skills/s${i}/SKILL.md`,
      type: "blob",
    }));
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/git/trees/")) return Response.json({ tree });
      if (url.startsWith("https://raw.githubusercontent.com/"))
        return new Response("A skill");
      return Response.json({ default_branch: "main" });
    });

    const results = await parallel((i) =>
      installSkill({ userId, workspaceId, source: "o/r", skillName: `s${i}` }),
    );

    expect(fulfilled(results)).toBe(1);
    await expect(
      prisma.sokoBotInstalledSkill.count({ where: { sokoBotId: botId } }),
    ).resolves.toBe(25);
  });

  it("keeps MCP servers at 5", async () => {
    await prisma.sokoBotMcpServer.createMany({
      data: Array.from({ length: 4 }, (_, i) => ({
        sokoBotId: botId,
        createdByUserId: userId,
        name: `seed-${i}`,
        url: "https://example.test/mcp",
        authKind: "none",
      })),
    });

    const results = await parallel((i) =>
      addSokoBotMcpServer({
        sokoBotId: botId,
        userId,
        name: `server-${i}`,
        url: "https://example.test/mcp",
        auth: { type: "none" },
      }),
    );

    expect(fulfilled(results)).toBe(1);
    await expect(
      prisma.sokoBotMcpServer.count({ where: { sokoBotId: botId } }),
    ).resolves.toBe(5);
  });

  it("keeps waiting background checks at 25", async () => {
    await prisma.sokoBotWatch.createMany({
      data: Array.from({ length: 24 }, () => ({
        sokoBotId: botId,
        turnId: turnIds[0] as string,
        kind: "chat_reply",
        targetId: roomId,
        then: "follow up",
        expiresAt: new Date(Date.now() + 60_000),
      })),
    });
    const nowSeconds = Math.floor(Date.now() / 1_000);
    const authorized = (turnId: string): AuthorizedSokoBotRuntime => ({
      scope: createNetworkScope("mainnet"),
      provenance: { network: "mainnet" },
      askedByKind: "OWNER",
      classificationConfidence: 1,
      toolCallLimit: 40,
      reader: { userId, audience: "OWNER", sharedScope: null },
      grant: {
        issuer: "sokosumi-core",
        audience: "soko-bot-runtime",
        subject: userId,
        jwtId: randomUUID(),
        sokoBotId: botId,
        userId,
        workspaceId,
        sessionId: "sess-limits",
        turnId,
        contextSnapshotId: randomUUID(),
        memoryRevisionId: null,
        memoryVersion: 1,
        capabilities: ["wait_for"],
        issuedAt: nowSeconds,
        expiresAt: nowSeconds + 3_600,
      },
      turn: {
        id: turnId,
        clientTurnId: null,
        sokoBotId: botId,
        workspaceId,
        actingUserId: userId,
        requestedByUserId: userId,
        askedByUserId: null,
        parentTurnId: null,
        botProjectId: null,
        eveSessionId: "sess-limits",
        versionId: "v36",
        modelId: null,
        source: "SCHEDULE",
        chainDepth: 0,
        intentId: null,
        intentRevision: 0,
      },
    });

    const results = await parallel((i) =>
      registerWatch(authorized(turnIds[i] as string), {
        kind: "chat_reply",
        id: roomId,
        then: "follow up",
      }),
    );

    expect(fulfilled(results)).toBe(1);
    for (const result of results) {
      if (result.status === "rejected")
        expect(result.reason.message).toContain("already waiting");
    }
    await expect(
      prisma.sokoBotWatch.count({
        where: { sokoBotId: botId, status: "WAITING" },
      }),
    ).resolves.toBe(25);
  });
});
