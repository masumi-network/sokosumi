import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import prisma from "@/lib/db/prisma";
import { hashSharePassword, unlockDriveShare } from "./drive-share.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.runIf(enabled)("Drive link unlock attempts on PostgreSQL", () => {
  const userId = randomUUID();
  const token = randomUUID();
  const now = Date.parse("2026-11-09T12:00:00.000Z");

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Unlock test",
        email: `${userId}@example.com`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const workspace = await prisma.workspace.create({ data: { userId } });
    await prisma.driveShare.create({
      data: {
        token,
        workspaceId: workspace.id,
        sourceScope: "USER",
        ownerId: userId,
        kind: "FOLDER",
        folderPath: "shared",
        passwordHash: await hashSharePassword("right"),
        createdByUserId: userId,
      },
    });
  });

  beforeEach(async () => {
    await prisma.driveShare.update({
      where: { token },
      data: { failedUnlocks: 0, unlockLockedAt: null },
    });
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  function counter() {
    return prisma.driveShare.findUniqueOrThrow({
      where: { token },
      select: { failedUnlocks: true, unlockLockedAt: true },
    });
  }

  it("holds the ten-try limit for concurrent attempts", async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 30 }, () => unlockDriveShare(token, "wrong", now)),
    );

    expect(outcomes.filter((o) => o.kind === "wrong")).toHaveLength(10);
    expect(outcomes.filter((o) => o.kind === "locked")).toHaveLength(20);
    await expect(counter()).resolves.toEqual({
      failedUnlocks: 0,
      unlockLockedAt: new Date(now),
    });
  });

  it("takes the right password on the tenth try and starts over", async () => {
    for (let i = 0; i < 9; i++) await unlockDriveShare(token, "wrong", now);

    await expect(unlockDriveShare(token, "right", now)).resolves.toMatchObject({
      kind: "unlocked",
    });
    await expect(counter()).resolves.toEqual({
      failedUnlocks: 0,
      unlockLockedAt: null,
    });
  });

  it("takes guesses again once the lock has passed", async () => {
    for (let i = 0; i < 10; i++) await unlockDriveShare(token, "wrong", now);
    await expect(
      unlockDriveShare(token, "right", now + 60_000),
    ).resolves.toEqual({ kind: "locked", retryAfterSeconds: 14 * 60 });

    await expect(
      unlockDriveShare(token, "wrong", now + 15 * 60_000),
    ).resolves.toEqual({ kind: "wrong" });
    await expect(counter()).resolves.toEqual({
      failedUnlocks: 1,
      unlockLockedAt: null,
    });
  });
});
