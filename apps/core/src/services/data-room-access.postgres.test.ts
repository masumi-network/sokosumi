import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Pass-through, to count the slow checks.
vi.mock("@/services/drive-share.service", { spy: true });

import prisma from "@/lib/db/prisma";
import { verifyDataRoomCode } from "./data-room-access.service";
import { hashSharePassword, verifySharePassword } from "./drive-share.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.runIf(enabled)("data room code attempts on PostgreSQL", () => {
  const userId = randomUUID();
  const token = randomUUID();
  const email = "viewer@example.com";

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Room test",
        email: `${userId}@example.com`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const workspace = await prisma.workspace.create({ data: { userId } });
    await prisma.dataRoom.create({
      data: {
        token,
        workspaceId: workspace.id,
        sourceScope: "USER",
        ownerId: userId,
        folderPath: "room",
        storage: "PRIVATE",
        createdByUserId: userId,
        members: {
          create: {
            email,
            codeHash: await hashSharePassword("123456"),
            codeExpiresAt: new Date(Date.now() + 5 * 60_000),
          },
        },
      },
    });
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("holds the five-try limit for concurrent attempts", async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () =>
        verifyDataRoomCode({ token, email, code: "000000" }),
      ),
    );

    expect(outcomes.every((o) => o.kind === "wrong")).toBe(true);
    expect(verifySharePassword).toHaveBeenCalledTimes(5);
    await expect(
      prisma.dataRoomMember.findFirstOrThrow({
        where: { email, room: { token } },
        select: { codeAttempts: true },
      }),
    ).resolves.toEqual({ codeAttempts: 5 });
  });
});
