/**
 * Matched Channels on a real PostgreSQL: who is let in and removed, and what
 * archive, restore and delete decide on the row their raw SQL locks.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/routes/v1/admin/matched-channels/matched-channels.postgres.test.ts
 */

import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureMatchedChannelParticipant } from "@/helpers/chat-room-matched-membership";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountArchive from "./[roomId]/archive/post";
import mountDelete from "./[roomId]/delete";
import mountRemove from "./[roomId]/participants/[userId]/delete";
import mountAdd from "./[roomId]/participants/post";
import mountRestore from "./[roomId]/restore/post";

vi.mock("@/lib/ably/publish");
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const organizationId = randomUUID();

async function send(method: string, path: string, body?: unknown) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  for (const mount of [
    mountArchive,
    mountDelete,
    mountRemove,
    mountAdd,
    mountRestore,
  ])
    mount(app);
  const response = await app.request(`http://localhost${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const text = await response.text();
  return {
    status: response.status,
    data: text ? (JSON.parse(text) as { data?: unknown }).data : undefined,
  };
}

async function channel(
  data: Partial<Prisma.ChatRoomUncheckedCreateInput> = {},
): Promise<string> {
  const id = randomUUID();
  await prisma.chatRoom.create({
    data: {
      id,
      name: "Matched",
      slug: `matched-${id}`,
      discoverability: "matched",
      createdByUserId: userId,
      ...data,
    },
  });
  return id;
}

const members = async (roomId: string) =>
  (await prisma.chatRoomUserMember.findMany({ where: { roomId } })).map(
    (row) => [row.userId, row.access],
  );
const stored = (id: string) => prisma.chatRoom.findUnique({ where: { id } });

describe.skipIf(!enabled)("matched Channels", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Matched fixture",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Matched fixture",
        slug: organizationId,
      },
    });
  });

  afterAll(async () => {
    await prisma.chatRoom.deleteMany({ where: { createdByUserId: userId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("adds a person once and removes them", async () => {
    const id = await channel();
    const add = () => send("POST", `/${id}/participants`, { userId });
    expect((await add()).data).toMatchObject({ outcome: "joined" });
    expect((await add()).data).toMatchObject({ outcome: "already_member" });
    expect(await members(id)).toEqual([[userId, "member"]]);

    const remove = () => send("DELETE", `/${id}/participants/${userId}`);
    expect((await remove()).status).toBeLessThan(300);
    expect(await members(id)).toEqual([]);
    expect((await remove()).status).toBe(404);
  });

  it.each([
    ["an organization's", { organizationId, discoverability: "public" }],
    ["an archived", { archivedAt: new Date() }],
  ])("lets nobody into %s Channel", async (_name, data) => {
    const id = await channel(data);
    expect((await send("POST", `/${id}/participants`, { userId })).status).toBe(
      400,
    );
    expect(await members(id)).toEqual([]);
  });

  it("keeps its transaction usable when the person was added in between", async () => {
    const id = await channel();
    await prisma.$transaction(async (tx) => {
      await tx.chatRoomUserMember.create({ data: { roomId: id, userId } });
      // The first read misses the row, as it would for a concurrent add.
      const findUnique = vi
        .spyOn(tx.chatRoomUserMember, "findUnique")
        .mockResolvedValueOnce(null);
      try {
        const { result } = await ensureMatchedChannelParticipant(tx, {
          userId,
          roomId: id,
        });
        expect(result.outcome).toBe("already_member");
        expect(findUnique).toHaveBeenCalledTimes(2);
      } finally {
        findUnique.mockRestore();
      }
      await tx.chatRoom.update({ where: { id }, data: { topic: "after" } });
    });
    expect((await stored(id))?.topic).toBe("after");
    expect(await members(id)).toEqual([[userId, "member"]]);
  });

  it("archives a live Channel, then restores or deletes the archived one", async () => {
    const id = await channel();
    expect((await send("POST", `/${id}/restore`)).status).toBe(404);
    expect((await send("DELETE", `/${id}`)).status).toBe(404);
    expect((await send("POST", `/${id}/archive`)).status).toBe(200);
    expect((await stored(id))?.archivedAt).toBeInstanceOf(Date);
    expect((await send("POST", `/${id}/archive`)).status).toBe(404);

    const restored = await send("POST", `/${id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.data).toMatchObject({
      id,
      name: "Matched",
      slug: `matched-${id}`,
    });
    expect((await stored(id))?.archivedAt).toBeNull();

    await send("POST", `/${id}/archive`);
    expect((await send("DELETE", `/${id}`)).status).toBeLessThan(300);
    expect(await stored(id)).toBeNull();
  });

  it("leaves an organization's Channel alone", async () => {
    const data = { organizationId, discoverability: "public" };
    const live = await channel(data);
    const archived = await channel({ ...data, archivedAt: new Date() });
    expect((await send("POST", `/${live}/archive`)).status).toBe(404);
    expect((await send("POST", `/${archived}/restore`)).status).toBe(404);
    expect((await send("DELETE", `/${archived}`)).status).toBe(404);
    expect((await stored(live))?.archivedAt).toBeNull();
    expect((await stored(archived))?.archivedAt).toBeInstanceOf(Date);
  });
});
