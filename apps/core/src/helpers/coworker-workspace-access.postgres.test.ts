import { randomUUID } from "node:crypto";
import type { CoworkerWorkspaceAccessStatus } from "@sokosumi/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  approveCoworkerWorkspaceAccess,
  denyCoworkerWorkspaceAccess,
  forceRevokeCoworkerWorkspaceAccessByPair,
  listCoworkerAccessForWorkspace,
  revokeCoworkerWorkspaceAccess,
} from "@/helpers/coworker-workspace-access";
import prisma from "@/lib/db/prisma";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const vendorId = randomUUID();
const organizationId = randomUUID();
const otherOrganizationId = randomUUID();
let workspaceId: string;
let otherWorkspaceId: string;
let personalWorkspaceId: string;

async function createCoworker(isWhitelisted = false) {
  const id = randomUUID();
  await prisma.coworker.create({
    data: { id, name: "Access fixture", slug: id, vendorId, isWhitelisted },
  });
  return id;
}

function createAccess(
  coworkerId: string,
  status: CoworkerWorkspaceAccessStatus,
  workspace = workspaceId,
) {
  return prisma.coworkerWorkspaceAccess.create({
    data: { coworkerId, workspaceId: workspace, status },
  });
}

/** A channel, or a personal Direct without an Organization, with an open mention. */
async function createRoom(coworkerId: string, organization: string | null) {
  const id = randomUUID();
  await prisma.chatRoom.create({
    data: {
      id,
      organizationId: organization,
      name: "Access fixture",
      createdByUserId: userId,
      ...(organization
        ? { kind: "channel", slug: id, discoverability: "public" }
        : { kind: "direct", directKey: id }),
      userMembers: { create: { userId } },
      coworkerMembers: { create: { coworkerId } },
      messages: {
        create: {
          senderUserId: userId,
          content: "Hello",
          mentionsAsSource: { create: { coworkerId } },
        },
      },
    },
  });
  return id;
}

/** Per room: is the Coworker still in it, and where does its mention stand. */
async function roomStates(coworkerId: string, roomIds: string[]) {
  return Promise.all(
    roomIds.map(async (roomId) => [
      await prisma.chatRoomCoworkerMember.count({
        where: { coworkerId, roomId },
      }),
      (
        await prisma.chatRoomMention.findFirstOrThrow({
          where: { coworkerId, message: { roomId } },
        })
      ).status,
    ]),
  );
}

describe.skipIf(!enabled)("Coworker Workspace access on PostgreSQL", () => {
  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        id: userId,
        name: "Access fixture",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: {} },
      },
      include: { workspace: true },
    });
    personalWorkspaceId = user.workspace?.id ?? "";
    await prisma.vendor.create({
      data: { id: vendorId, name: "Access fixture", slug: vendorId },
    });
    [workspaceId, otherWorkspaceId] = await Promise.all(
      [organizationId, otherOrganizationId].map(async (id) => {
        const organization = await prisma.organization.create({
          data: {
            id,
            name: "Access fixture",
            slug: `access-${id}`,
            workspace: { create: {} },
          },
          include: { workspace: true },
        });
        return organization.workspace?.id ?? "";
      }),
    );
  });

  afterAll(async () => {
    await prisma.chatRoom.deleteMany({ where: { createdByUserId: userId } });
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.organization.deleteMany({
      where: { id: { in: [organizationId, otherOrganizationId] } },
    });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it.each([
    ["approve", approveCoworkerWorkspaceAccess, "PENDING", "GRANTED"],
    ["deny", denyCoworkerWorkspaceAccess, "PENDING", "DENIED"],
    ["revoke", revokeCoworkerWorkspaceAccess, "GRANTED", "REVOKED"],
  ] as const)(
    "lets only the row's own Workspace %s it, and only once",
    async (_, change, from, to) => {
      const { id } = await createAccess(await createCoworker(), from);
      const row = () =>
        prisma.coworkerWorkspaceAccess.findUniqueOrThrow({ where: { id } });
      const attempt = (workspace: string) =>
        prisma.$transaction<unknown>((tx) =>
          change(
            { accessId: id, workspaceId: workspace, resolvedById: userId },
            tx,
          ),
        );

      const untouched = await row();
      await expect(attempt(otherWorkspaceId)).rejects.toThrow(
        "Coworker workspace access not found",
      );
      expect(await row()).toEqual(untouched);

      await attempt(workspaceId);
      const changed = await row();
      expect(changed).toMatchObject({ status: to, resolvedById: userId });

      await expect(attempt(workspaceId)).rejects.toThrow(`Only ${from}`);
      expect(await row()).toEqual(changed);
    },
  );

  it("takes a revoked Coworker out of that Workspace's rooms alone", async () => {
    const coworkerId = await createCoworker();
    const rooms = [
      await createRoom(coworkerId, organizationId),
      await createRoom(coworkerId, otherOrganizationId),
      await createRoom(coworkerId, null),
    ];
    const revoke = async (workspace: string) => {
      await createAccess(coworkerId, "GRANTED", workspace);
      await prisma.$transaction((tx) =>
        forceRevokeCoworkerWorkspaceAccessByPair(
          { coworkerId, workspaceId: workspace, resolvedById: userId },
          tx,
        ),
      );
      return roomStates(coworkerId, rooms);
    };

    expect(await revoke(workspaceId)).toEqual([
      [0, "failed"],
      [1, "pending"],
      [1, "pending"],
    ]);
    expect(await revoke(personalWorkspaceId)).toEqual([
      [0, "failed"],
      [1, "pending"],
      [0, "failed"],
    ]);
  });

  it("leaves a whitelisted Coworker in its rooms after a revoke", async () => {
    const coworkerId = await createCoworker(true);
    const room = await createRoom(coworkerId, organizationId);
    const { id } = await createAccess(coworkerId, "GRANTED");

    await prisma.$transaction((tx) =>
      revokeCoworkerWorkspaceAccess(
        { accessId: id, workspaceId, resolvedById: userId },
        tx,
      ),
    );

    expect(await roomStates(coworkerId, [room])).toEqual([[1, "pending"]]);
  });

  it("force-revokes only a granted access", async () => {
    const coworkerId = await createCoworker();
    const { id } = await createAccess(coworkerId, "PENDING");

    await expect(
      prisma.$transaction((tx) =>
        forceRevokeCoworkerWorkspaceAccessByPair(
          { coworkerId, workspaceId, resolvedById: userId },
          tx,
        ),
      ),
    ).rejects.toThrow("Only GRANTED");
    expect(
      await prisma.coworkerWorkspaceAccess.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({ status: "PENDING", resolvedById: null });
  });

  it("lists only the Workspace's own access rows", async () => {
    const coworkerId = await createCoworker();
    const own = await createAccess(coworkerId, "PENDING");
    const foreign = await createAccess(coworkerId, "GRANTED", otherWorkspaceId);

    const ids = (await listCoworkerAccessForWorkspace(workspaceId)).map(
      ({ id }) => id,
    );
    expect(ids).toContain(own.id);
    expect(ids).not.toContain(foreign.id);
  });
});
