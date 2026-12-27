/**
 * An admin removes an organization member on a real PostgreSQL: the member's
 * row is locked with raw SQL, then their rooms and the row go together or not
 * at all.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test "src/routes/v1/admin/organizations/[slug]/members/[memberId]/delete.postgres.test.ts"
 */

import { randomUUID } from "node:crypto";
import { MemberRole } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { backendPid, untilBlockedBy } from "@/test/lock-wait";
import mountDelete from "./delete";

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

const organizationId = randomUUID();
const ownerId = randomUUID();
const memberId = randomUUID();
const roomId = randomUUID();
const membership = { [ownerId]: randomUUID(), [memberId]: randomUUID() };

function remove(userId: string): Promise<Response> {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  mountDelete(app);
  return Promise.resolve(
    app.request(
      `http://localhost/${organizationId}/members/${membership[userId]}`,
      { method: "DELETE" },
    ),
  );
}

async function people() {
  const [members, room] = await Promise.all([
    prisma.member.findMany({ where: { organizationId } }),
    prisma.chatRoomUserMember.findMany({ where: { roomId } }),
  ]);
  return {
    organization: members.map((row) => row.userId).sort(),
    room: room.map((row) => row.userId).sort(),
  };
}

describe.skipIf(!enabled)("removing an organization member", () => {
  beforeAll(async () => {
    await prisma.user.createMany({
      data: [ownerId, memberId].map((id) => ({
        id,
        name: "Removal fixture",
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Removal fixture",
        slug: organizationId,
        workspace: { create: {} },
        members: {
          create: [
            {
              id: membership[ownerId],
              userId: ownerId,
              role: MemberRole.OWNER,
            },
            {
              id: membership[memberId],
              userId: memberId,
              role: MemberRole.MEMBER,
            },
          ],
        },
      },
    });
    await prisma.chatRoom.create({
      data: {
        id: roomId,
        name: "Removal",
        slug: `removal-${roomId}`,
        organizationId,
        discoverability: "public",
        createdByUserId: ownerId,
        userMembers: { create: [{ userId: ownerId }, { userId: memberId }] },
      },
    });
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, memberId] } },
    });
  });

  it("keeps the last owner and their rooms", async () => {
    expect((await remove(ownerId)).status).toBe(400);
    const both = [ownerId, memberId].sort();
    expect(await people()).toEqual({ organization: both, room: both });
  });

  it("waits for the member's row before it touches their rooms", async () => {
    let response: Promise<Response> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM ${sharedTable("member")} WHERE "id" = ${membership[memberId]} FOR SHARE`;
        response = remove(memberId);
        const waiting = await untilBlockedBy(await backendPid(tx));
        const [{ query } = { query: "" }] = await tx.$queryRaw<
          Array<{ query: string }>
        >`SELECT "query" FROM pg_stat_activity WHERE "pid" = ${waiting}`;
        expect(query).toMatch(/FOR UPDATE\s*$/);
      },
      { timeout: 20_000 },
    );
    expect((await response)?.ok).toBe(true);
    expect(await people()).toEqual({
      organization: [ownerId],
      room: [ownerId],
    });
  });
});
