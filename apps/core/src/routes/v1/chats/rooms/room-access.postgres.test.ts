/**
 * Who may join, leave, archive, restore, delete and open a Channel, on a real
 * PostgreSQL: each route locks the room with raw SQL and decides on what it
 * reads under that lock.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/routes/v1/chats/rooms/room-access.postgres.test.ts
 */

import { randomUUID } from "node:crypto";
import { MemberRole, type Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LIMITS } from "@/config/constants";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { backendPid, untilAllWaitOn } from "@/test/lock-wait";
import mountArchive from "./[id]/archive/post";
import mountDelete from "./[id]/delete";
import mountInvite from "./[id]/invitations/post";
import mountInviteLink from "./[id]/invite-links/post";
import mountLeave from "./[id]/members/me/delete";
import mountJoin from "./[id]/members/me/post";
import mountAddMembers from "./[id]/members/post";
import mountPatch from "./[id]/patch";
import mountRestore from "./[id]/restore/post";

vi.mock("@/lib/ably/publish");
vi.mock("@/helpers/background-email");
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

const organizationId = randomUUID();
const owner = randomUUID();
const member = randomUUID();
const colleague = randomUUID();
const outsider = randomUUID();
const everyone = [owner, member, colleague, outsider];

function send(
  userId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId,
      organizationId,
      role: "user",
      authenticationMethod: "session",
    });
    await next();
  });
  app.onError(errorHandler);
  for (const mount of [
    mountArchive,
    mountDelete,
    mountInvite,
    mountInviteLink,
    mountLeave,
    mountJoin,
    mountAddMembers,
    mountPatch,
    mountRestore,
  ])
    mount(app);
  return Promise.resolve(
    app.request(`http://localhost${path}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    }),
  );
}

async function room(
  members: Record<string, "member" | "guest">,
  data: Partial<Prisma.ChatRoomUncheckedCreateInput> = {},
): Promise<string> {
  const id = randomUUID();
  await prisma.chatRoom.create({
    data: {
      id,
      name: "Room access",
      slug: `room-access-${id}`,
      organizationId,
      createdByUserId: owner,
      discoverability: "public",
      ...data,
      userMembers: {
        create: Object.entries(members).map(([userId, access]) => ({
          userId,
          access,
        })),
      },
    },
  });
  return id;
}

async function roster(roomId: string) {
  const rows = await prisma.chatRoomUserMember.findMany({ where: { roomId } });
  return Object.fromEntries(rows.map((row) => [row.userId, row.access]));
}

const archivedAt = async (id: string) =>
  (await prisma.chatRoom.findUniqueOrThrow({ where: { id } })).archivedAt;

const ROOM_LOCK =
  /^\s*SELECT [^()]*\sFROM \S*"chat_room"\s+WHERE "id" = \$1::uuid\s+FOR UPDATE\s*$/;
const MEMBER_LOCK = /^\s*SELECT "member"\."id"\s[^]*FOR SHARE OF "member"\s*$/;

/**
 * Holds the room's row, starts `requests`, waits until every one of them waits
 * in its own lock on it, then applies `change` and commits: the requests decided to go ahead
 * before the change and must notice it under their own lock.
 */
async function changedWhileWaiting(
  roomId: string,
  change: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ...requests: Array<() => Promise<Response>>
): Promise<number[]> {
  let responses: Promise<Response[]> | undefined;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM ${sharedTable("chat_room")} WHERE "id" = ${roomId}::uuid FOR UPDATE`;
      responses = Promise.all(requests.map((request) => request()));
      await untilAllWaitOn(await backendPid(tx), ROOM_LOCK, requests.length);
      await change(tx);
    },
    { timeout: 20_000 },
  );
  return ((await responses) ?? []).map((response) => response.status);
}

describe.skipIf(!enabled)("Channel access under the room lock", () => {
  beforeAll(async () => {
    await prisma.user.createMany({
      data: everyone.map((id) => ({
        id,
        name: "Room access fixture",
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Room access fixture",
        slug: organizationId,
        workspace: { create: {} },
        members: {
          create: [
            { userId: owner, role: MemberRole.OWNER },
            { userId: member, role: MemberRole.MEMBER },
            { userId: colleague, role: MemberRole.MEMBER },
          ],
        },
      },
    });
  });

  afterAll(async () => {
    await prisma.chatRoom.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: { in: everyone } } });
  });

  describe("join", () => {
    const join = (userId: string, id: string) =>
      send(userId, "POST", `/${id}/members/me`);

    it("lets an organization member into a public Channel only", async () => {
      const open = await room({ [owner]: "member" });
      const closed = await room(
        { [owner]: "member" },
        { discoverability: "private" },
      );

      expect((await join(member, open)).status).toBe(200);
      expect((await join(member, closed)).status).toBe(404);
      expect((await join(outsider, open)).status).toBe(403);

      expect(await roster(open)).toEqual({
        [owner]: "member",
        [member]: "member",
      });
      expect(await roster(closed)).toEqual({ [owner]: "member" });
    });

    it.each([
      ["archived", { archivedAt: new Date() }],
      ["made private", { discoverability: "private" }],
    ])("refuses a Channel %s while the join waited", async (_name, data) => {
      const id = await room({ [owner]: "member" });
      expect(
        await changedWhileWaiting(
          id,
          (tx) => tx.chatRoom.update({ where: { id }, data }),
          () => join(member, id),
        ),
      ).toEqual([404]);
      expect(await roster(id)).toEqual({ [owner]: "member" });
    });
  });

  describe("leave", () => {
    const leave = (userId: string, id: string) =>
      send(userId, "DELETE", `/${id}/members/me`);

    it("removes the caller only, and nobody from a Channel they are not in", async () => {
      const id = await room({ [owner]: "member", [member]: "member" });
      expect((await leave(colleague, id)).status).toBe(404);
      expect((await leave(member, id)).ok).toBe(true);
      expect(await roster(id)).toEqual({ [owner]: "member" });
    });

    it("keeps the roster of a Channel archived while the leave waited", async () => {
      const id = await room({ [owner]: "member", [member]: "member" });
      expect(
        await changedWhileWaiting(
          id,
          (tx) =>
            tx.chatRoom.update({
              where: { id },
              data: { archivedAt: new Date() },
            }),
          () => leave(member, id),
        ),
      ).toEqual([404]);
      expect(Object.keys(await roster(id))).toHaveLength(2);
    });

    it("keeps one member when the last two leave together", async () => {
      const id = await room({ [owner]: "member", [member]: "member" });
      const statuses = await changedWhileWaiting(
        id,
        async () => undefined,
        () => leave(owner, id),
        () => leave(member, id),
      );
      expect(statuses.filter((status) => status === 400)).toHaveLength(1);
      expect(Object.keys(await roster(id))).toHaveLength(1);
    });
  });

  describe("lifecycle", () => {
    it("lets only an organization owner or admin archive", async () => {
      const id = await room({ [owner]: "member", [member]: "member" });
      expect((await send(member, "POST", `/${id}/archive`)).status).toBe(403);
      expect(await archivedAt(id)).toBeNull();
      expect((await send(owner, "POST", `/${id}/archive`)).status).toBe(200);
      expect(await archivedAt(id)).toBeInstanceOf(Date);
    });

    it("refuses to archive when the caller's role was taken meanwhile", async () => {
      const id = await room({ [owner]: "member", [member]: "member" });
      const role = (value: string) => ({
        where: { userId_organizationId: { userId: member, organizationId } },
        data: { role: value },
      });
      await prisma.member.update(role(MemberRole.ADMIN));
      expect(
        await changedWhileWaiting(
          id,
          (tx) => tx.member.update(role(MemberRole.MEMBER)),
          () => send(member, "POST", `/${id}/archive`),
        ),
      ).toEqual([403]);
      expect(await archivedAt(id)).toBeNull();
    });

    it("lets only an organization owner or admin restore, once", async () => {
      const id = await room(
        { [owner]: "member", [member]: "member" },
        { archivedAt: new Date() },
      );
      expect((await send(member, "POST", `/${id}/restore`)).status).toBe(403);
      expect(await archivedAt(id)).not.toBeNull();
      expect((await send(owner, "POST", `/${id}/restore`)).status).toBe(200);
      expect(await archivedAt(id)).toBeNull();
      expect((await send(owner, "POST", `/${id}/restore`)).status).toBe(404);
    });

    it("lets only an organization owner or admin delete an archived Channel", async () => {
      const id = await room(
        { [owner]: "member", [member]: "member" },
        { archivedAt: new Date() },
      );
      expect((await send(member, "DELETE", `/${id}`)).status).toBe(403);
      expect(
        await changedWhileWaiting(
          id,
          (tx) =>
            tx.chatRoom.update({ where: { id }, data: { archivedAt: null } }),
          () => send(owner, "DELETE", `/${id}`),
        ),
      ).toEqual([404]);
      expect(await prisma.chatRoom.count({ where: { id } })).toBe(1);

      await prisma.chatRoom.update({
        where: { id },
        data: { archivedAt: new Date() },
      });
      expect((await send(owner, "DELETE", `/${id}`)).ok).toBe(true);
      expect(await prisma.chatRoom.count({ where: { id } })).toBe(0);
    });
  });

  describe("guests", () => {
    const external = { discoverability: "external" };

    it("gives a host member an invite link, a guest none", async () => {
      const id = await room(
        { [owner]: "member", [outsider]: "guest" },
        external,
      );
      const link = (userId: string) =>
        send(userId, "POST", `/${id}/invite-links`, {});
      expect((await link(outsider)).status).toBe(403);
      expect((await link(owner)).ok).toBe(true);
      expect(
        await prisma.chatRoomGuestInviteLink.findMany({
          where: { roomId: id },
          select: { createdByUserId: true },
        }),
      ).toEqual([{ createdByUserId: owner }]);
    });

    it("gives the last free invite link to one of two requests", async () => {
      const id = await room(
        { [owner]: "member", [member]: "member" },
        external,
      );
      const limit = LIMITS.CHAT_ROOM_GUEST_INVITE_LINK_ACTIVE_LIMIT;
      await prisma.chatRoomGuestInviteLink.createMany({
        data: Array.from({ length: limit - 1 }, () => ({
          token: randomUUID(),
          roomId: id,
          createdByUserId: colleague,
        })),
      });
      const statuses = await changedWhileWaiting(
        id,
        async () => undefined,
        () => send(owner, "POST", `/${id}/invite-links`, {}),
        () => send(member, "POST", `/${id}/invite-links`, {}),
      );
      expect(statuses.filter((status) => status === 429)).toHaveLength(1);
      expect(
        await prisma.chatRoomGuestInviteLink.count({ where: { roomId: id } }),
      ).toBe(limit);
    });

    it("lets a host member invite an email address, a guest none", async () => {
      const id = await room(
        { [owner]: "member", [outsider]: "guest" },
        external,
      );
      const email = `${randomUUID()}@example.test`;
      const invite = (userId: string) =>
        send(userId, "POST", `/${id}/invitations`, { email });
      expect((await invite(outsider)).status).toBe(403);
      expect((await invite(owner)).ok).toBe(true);
      expect((await invite(owner)).status).toBe(409);
      expect(
        await prisma.chatRoomGuestInvitation.findMany({
          where: { roomId: id },
          select: { email: true, inviterId: true, status: true },
        }),
      ).toEqual([{ email, inviterId: owner, status: "pending" }]);
    });

    it("keeps a Channel external while it has a guest", async () => {
      const id = await room(
        { [owner]: "member", [outsider]: "guest" },
        external,
      );
      const close = () =>
        send(owner, "PATCH", `/${id}`, { discoverability: "private" });
      const stored = async () =>
        (await prisma.chatRoom.findUniqueOrThrow({ where: { id } }))
          .discoverability;
      expect((await close()).status).toBe(400);
      expect(await stored()).toBe("external");
      await prisma.chatRoomUserMember.deleteMany({
        where: { roomId: id, userId: outsider },
      });
      expect((await close()).status).toBe(200);
      expect(await stored()).toBe("private");
    });
  });

  describe("adding members", () => {
    const add = (userId: string, id: string, ...userIds: string[]) =>
      send(userId, "POST", `/${id}/members`, { userIds });

    it("lets a host member add organization members, a guest nobody", async () => {
      const id = await room(
        { [owner]: "member", [outsider]: "guest" },
        { discoverability: "external" },
      );
      expect((await add(outsider, id, member)).status).toBe(403);
      expect(await roster(id)).toEqual({
        [owner]: "member",
        [outsider]: "guest",
      });
      expect((await add(owner, id, member, colleague)).status).toBe(200);
      expect(await roster(id)).toEqual({
        [owner]: "member",
        [outsider]: "guest",
        [member]: "member",
        [colleague]: "member",
      });
    });

    it("does not add someone who is leaving the organization", async () => {
      const id = await room({ [owner]: "member" });
      const leaver = randomUUID();
      await prisma.user.create({
        data: {
          id: leaver,
          name: "Leaver",
          email: `${leaver}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const { id: membership } = await prisma.member.create({
        data: { userId: leaver, organizationId, role: MemberRole.MEMBER },
      });
      try {
        let response: Promise<Response> | undefined;
        await prisma.$transaction(
          async (tx) => {
            await tx.member.delete({ where: { id: membership } });
            response = add(owner, id, leaver);
            await untilAllWaitOn(await backendPid(tx), MEMBER_LOCK, 1);
          },
          { timeout: 20_000 },
        );
        expect((await response)?.status).toBe(400);
        expect(await roster(id)).toEqual({ [owner]: "member" });
      } finally {
        await prisma.user.delete({ where: { id: leaver } });
      }
    });
  });
});
