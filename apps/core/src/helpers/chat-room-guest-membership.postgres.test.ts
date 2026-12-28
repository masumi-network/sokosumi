import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { joinExternalChannelAsGuest } from "@/helpers/chat-room-guest-membership";
import prisma from "@/lib/db/prisma";
import { backendPid, untilBlockedBy } from "@/test/lock-wait";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const hostId = randomUUID();
const guestId = randomUUID();
const organizationId = randomUUID();
const otherOrganizationId = randomUUID();

type JoinArgs = Parameters<typeof joinExternalChannelAsGuest>[1];

function join(roomId: string, args: Partial<JoinArgs> = {}) {
  return prisma.$transaction((tx) =>
    joinExternalChannelAsGuest(tx, { userId: guestId, roomId, ...args }),
  );
}

async function createRoom(
  data: { discoverability?: string; archivedAt?: Date } = {},
) {
  const id = randomUUID();
  await prisma.chatRoom.create({
    data: {
      id,
      organizationId,
      name: "Partners",
      slug: `partners-${id}`,
      kind: "channel",
      discoverability: "external",
      createdByUserId: hostId,
      ...data,
    },
  });
  return id;
}

/** Everything a join writes to the room. */
async function joinedRows(roomId: string) {
  const [members, readStates, messages] = await Promise.all([
    prisma.chatRoomUserMember.findMany({
      where: { roomId },
      select: { userId: true, access: true },
    }),
    prisma.chatRoomReadState.count({ where: { roomId } }),
    prisma.chatRoomMessage.count({ where: { roomId } }),
  ]);
  return { members, readStates, messages };
}

const NOTHING = { members: [], readStates: 0, messages: 0 };
const ONE_GUEST = {
  members: [{ userId: guestId, access: "guest" }],
  readStates: 1,
  messages: 1,
};

describe.skipIf(!enabled)("guest membership against PostgreSQL", () => {
  beforeAll(async () => {
    for (const id of [hostId, guestId]) {
      await prisma.user.create({
        data: {
          id,
          name: "Guest fixture",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    }
    for (const id of [organizationId, otherOrganizationId]) {
      await prisma.organization.create({
        data: { id, name: "Guest fixture", slug: `guest-${id}` },
      });
    }
    await prisma.member.create({
      data: { userId: hostId, organizationId, role: "member" },
    });
  });

  afterAll(async () => {
    await prisma.chatRoom.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({
      where: { id: { in: [organizationId, otherOrganizationId] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [hostId, guestId] } } });
    await prisma.$disconnect();
  });

  it("joins an outsider once, as a guest without an Organization seat", async () => {
    const roomId = await createRoom();

    expect((await join(roomId, { organizationId })).result.outcome).toBe(
      "joined",
    );
    expect(await joinedRows(roomId)).toEqual(ONE_GUEST);

    expect((await join(roomId)).result.outcome).toBe("already_guest");
    expect(await joinedRows(roomId)).toEqual(ONE_GUEST);
    expect(await prisma.member.count({ where: { userId: guestId } })).toBe(0);
  });

  it.each([
    ["private", { discoverability: "private" }],
    ["public", { discoverability: "public" }],
    ["archived", { archivedAt: new Date() }],
  ])("refuses a guest on a channel that is %s", async (_, data) => {
    const roomId = await createRoom(data);

    await expect(join(roomId)).rejects.toThrow(
      "Room is not available for guests.",
    );
    expect(await joinedRows(roomId)).toEqual(NOTHING);
  });

  it("refuses a channel of another Organization than the one asked for", async () => {
    const roomId = await createRoom();

    await expect(
      join(roomId, { organizationId: otherOrganizationId }),
    ).rejects.toThrow("Room not found");
    expect(await joinedRows(roomId)).toEqual(NOTHING);
  });

  it("never makes a guest of the host Organization's own member", async () => {
    const roomId = await createRoom();

    await expect(join(roomId, { userId: hostId })).rejects.toThrow(
      "User is already an organization member",
    );
    expect(await joinedRows(roomId)).toEqual(NOTHING);

    await prisma.chatRoomUserMember.create({
      data: { roomId, userId: hostId, access: "member" },
    });
    await expect(join(roomId, { userId: hostId })).rejects.toThrow(
      "Already a member of this room.",
    );
    expect((await joinedRows(roomId)).members).toEqual([
      { userId: hostId, access: "member" },
    ]);
  });

  it("adds nobody when the invite is already used up", async () => {
    const roomId = await createRoom();

    const { result } = await join(roomId, {
      beforeCreate: async () => "abort",
    });
    expect(result.outcome).toBe("aborted");
    expect(await joinedRows(roomId)).toEqual(NOTHING);
  });

  it("refuses a guest whose join waited for the channel's archive", async () => {
    const roomId = await createRoom();
    let joining: Promise<unknown> | undefined;

    await prisma.$transaction(
      async (tx) => {
        await tx.chatRoom.update({
          where: { id: roomId },
          data: { archivedAt: new Date() },
        });
        const pid = await backendPid(tx);
        joining = join(roomId).catch((error: unknown) => error);
        await untilBlockedBy(pid);
      },
      { timeout: 20_000 },
    );

    expect(await joining).toMatchObject({
      message: "Room is not available for guests.",
    });
    expect(await joinedRows(roomId)).toEqual(NOTHING);
  });
});
