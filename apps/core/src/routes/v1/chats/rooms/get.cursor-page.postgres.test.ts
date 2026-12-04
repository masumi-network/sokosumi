import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { expectCursorPageSql, recordCursorPage } from "@/test/cursor-page-sql";
import mountGetRooms from "./get";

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
const firstRoomId = randomUUID();
const secondRoomId = randomUUID();

describe.runIf(enabled)("GET /v1/chats/rooms on PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Reader",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date("2026-11-30"),
        updatedAt: new Date("2026-11-30"),
      },
    });
    for (const [id, updatedAt] of [
      [firstRoomId, new Date("2026-12-02")],
      [secondRoomId, new Date("2026-12-01")],
    ] as const) {
      await prisma.chatRoom.create({
        data: {
          id,
          name: "Room",
          slug: id,
          discoverability: "matched",
          createdByUserId: userId,
          userMembers: { create: { userId } },
          updatedAt,
        },
      });
    }
    await prisma.chatRoomMessage.create({
      data: {
        roomId: secondRoomId,
        content: "Unread",
        createdAt: new Date("2026-12-01"),
      },
    });
  });

  afterAll(async () => {
    await prisma.chatRoom.deleteMany({
      where: { id: { in: [firstRoomId, secondRoomId] } },
    });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("keeps room order independent of the unread count and loads only page members", async () => {
    const app = new OpenAPIHonoWithAuth();
    app.use("*", async (c, next) => {
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId,
        organizationId: null,
        role: "user",
      });
      await next();
    });
    app.onError((error, c) => c.json({ error: error.message }, 500));
    mountGetRooms(app);
    const { body, statements } = await recordCursorPage(() =>
      app.request("http://localhost/?limit=1"),
    );
    expect(body).toMatchObject({
      data: [{ id: firstRoomId, unreadCount: 0 }],
      meta: {
        pagination: {
          cursor: null,
          limit: 1,
          total: 2,
          nextCursor: firstRoomId,
        },
      },
    });
    expectCursorPageSql(statements, "chat_room", 17, {
      retained: firstRoomId,
      lookahead: secondRoomId,
    });

    const next = await app.request(
      `http://localhost/?limit=1&cursor=${firstRoomId}`,
    );
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({
      data: [{ id: secondRoomId, unreadCount: 1 }],
      meta: {
        pagination: {
          cursor: firstRoomId,
          limit: 1,
          total: 2,
          nextCursor: null,
        },
      },
    });
  });
});
