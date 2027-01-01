import { randomUUID, scrypt } from "node:crypto";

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

// Pass-through, to count the slow checks and to hold one back.
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, scrypt: vi.fn(actual.scrypt) };
});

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
    vi.mocked(scrypt).mockClear();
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

  /** Holds the next `count` password checks; the result releases them. */
  function holdChecks(count: number) {
    const check = vi.mocked(scrypt).getMockImplementation() as (
      ...args: unknown[]
    ) => void;
    const held: (() => void)[] = [];
    for (let i = 0; i < count; i++)
      vi.mocked(scrypt).mockImplementationOnce(((...args: unknown[]) => {
        held.push(() => check(...args));
      }) as typeof scrypt);
    return async () => {
      await vi.waitFor(() => expect(held).toHaveLength(count));
      return () => {
        for (const finish of held) finish();
      };
    };
  }

  /** Runs `change` between the next read of the link and its claim. */
  function changeAfterRead(
    change: Parameters<typeof prisma.driveShare.update>[0]["data"],
  ) {
    const read = prisma.driveShare.findUnique;
    const spy = vi.spyOn(prisma.driveShare, "findUnique");
    spy.mockImplementationOnce((async (args: Parameters<typeof read>[0]) => {
      spy.mockRestore();
      const row = await read(args);
      await prisma.driveShare.update({ where: { token }, data: change });
      return row;
    }) as unknown as typeof read);
  }

  it("holds the ten-try limit for concurrent attempts", async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 30 }, () => unlockDriveShare(token, "wrong", now)),
    );

    expect(outcomes.filter((o) => o.kind === "wrong")).toHaveLength(10);
    expect(outcomes.filter((o) => o.kind === "locked")).toHaveLength(20);
    expect(scrypt).toHaveBeenCalledTimes(10);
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

  it.each([
    { before: 3, later: 1 },
    { before: 0, later: 9 },
  ])(
    "starts over when a right try finishes after $later later ones",
    async ({ before, later }) => {
      for (let i = 0; i < before; i++)
        await unlockDriveShare(token, "wrong", now);
      const held = holdChecks(1);
      const right = unlockDriveShare(token, "right", now);
      const finish = await held();
      for (let i = 0; i < later; i++)
        await unlockDriveShare(token, "wrong", now);
      finish();

      await expect(right).resolves.toMatchObject({ kind: "unlocked" });
      await expect(counter()).resolves.toEqual({
        failedUnlocks: 0,
        unlockLockedAt: null,
      });
      await expect(unlockDriveShare(token, "wrong", now)).resolves.toEqual({
        kind: "wrong",
      });
    },
  );

  it("unlocks every right try held across the tenth", async () => {
    const held = holdChecks(9);
    const rights = Array.from({ length: 9 }, () =>
      unlockDriveShare(token, "right", now),
    );
    const finish = await held();
    await unlockDriveShare(token, "wrong", now);
    finish();

    for (const outcome of await Promise.all(rights))
      expect(outcome.kind).toBe("unlocked");
    await expect(counter()).resolves.toEqual({
      failedUnlocks: 0,
      unlockLockedAt: null,
    });
  });

  it("does not reset the count when the password changed during the check", async () => {
    const { passwordHash } = await prisma.driveShare.findUniqueOrThrow({
      where: { token },
    });
    const held = holdChecks(1);
    const right = unlockDriveShare(token, "right", now);
    const finish = await held();
    await prisma.driveShare.update({
      where: { token },
      data: { passwordHash: await hashSharePassword("new") },
    });
    finish();

    await expect(right).resolves.toMatchObject({ kind: "unlocked" });
    await expect(counter()).resolves.toEqual({
      failedUnlocks: 1,
      unlockLockedAt: null,
    });
    await prisma.driveShare.update({
      where: { token },
      data: { passwordHash },
    });
  });

  describe("a change between the read and the claim", () => {
    let passwordHash: string | null;

    beforeEach(async () => {
      ({ passwordHash } = await prisma.driveShare.findUniqueOrThrow({
        where: { token },
      }));
    });

    afterEach(async () => {
      await prisma.driveShare.update({
        where: { token },
        data: { passwordHash },
      });
    });

    it("checks the new password", async () => {
      changeAfterRead({ passwordHash: await hashSharePassword("new") });
      await expect(unlockDriveShare(token, "new", now)).resolves.toMatchObject({
        kind: "unlocked",
      });
    });

    it("refuses the old password and counts it once", async () => {
      changeAfterRead({ passwordHash: await hashSharePassword("new") });
      await expect(unlockDriveShare(token, "right", now)).resolves.toEqual({
        kind: "wrong",
      });
      await expect(counter()).resolves.toMatchObject({ failedUnlocks: 1 });
    });

    it("finds no password once it was removed", async () => {
      changeAfterRead({ passwordHash: null });
      await expect(unlockDriveShare(token, "right", now)).resolves.toEqual({
        kind: "missing",
      });
    });

    it("gives the time left on a lock", async () => {
      changeAfterRead({ unlockLockedAt: new Date(now - 5 * 60_000) });
      await expect(unlockDriveShare(token, "right", now)).resolves.toEqual({
        kind: "locked",
        retryAfterSeconds: 600,
      });
      expect(scrypt).not.toHaveBeenCalled();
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
