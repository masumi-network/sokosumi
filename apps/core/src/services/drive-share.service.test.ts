import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    BETTER_AUTH_SECRET: "test-secret",
    BLOB_READ_WRITE_TOKEN: "t",
  }),
}));
const blob = vi.hoisted(() => ({ head: vi.fn(), list: vi.fn() }));
vi.mock("@vercel/blob", () => blob);
const db = vi.hoisted(() => ({
  driveShare: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  $queryRaw: vi.fn(),
  dataRoom: { findMany: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ default: db }));

import { forgetDriveRooms } from "@/lib/drive-blob";
import {
  createUnlockProof,
  driveShareDownloadUrl,
  hashSharePassword,
  isUnlocked,
  shareFolderPath,
  unlockDriveShare,
  upsertDriveShare,
  verifySharePassword,
} from "./drive-share.service";

describe("share passwords", () => {
  it("verifies the right password and rejects others", async () => {
    const hash = await hashSharePassword("fundraising-2026");
    expect(hash).toMatch(/^scrypt\$/);
    await expect(verifySharePassword(hash, "fundraising-2026")).resolves.toBe(
      true,
    );
    await expect(verifySharePassword(hash, "fundraising-2025")).resolves.toBe(
      false,
    );
  });
});

describe("unlock proofs", () => {
  const share = { id: "s1", passwordHash: "scrypt$a$b" };

  it("opens a link without a password with no proof", () => {
    expect(isUnlocked({ id: "s1", passwordHash: null }, undefined)).toBe(true);
  });

  it("accepts a fresh proof and rejects a missing, forged or expired one", () => {
    const now = 1_000_000;
    const proof = createUnlockProof(share, now);
    expect(isUnlocked(share, proof, now + 1_000)).toBe(true);
    expect(isUnlocked(share, undefined, now)).toBe(false);
    expect(isUnlocked(share, `${now + 999_999}.forged`, now)).toBe(false);
    expect(isUnlocked(share, proof, now + 13 * 60 * 60 * 1000)).toBe(false);
  });

  it("ends earlier unlocks when the password changes", () => {
    const proof = createUnlockProof(share);
    expect(isUnlocked({ ...share, passwordHash: "scrypt$c$d" }, proof)).toBe(
      false,
    );
  });
});

describe("unlockDriveShare", () => {
  beforeEach(() => vi.clearAllMocks());

  it("checks no password when the try cannot be counted", async () => {
    db.driveShare.findUnique.mockResolvedValue({
      id: "s1",
      passwordHash: await hashSharePassword("right"),
      unlockLockedAt: null,
    });
    db.$queryRaw.mockResolvedValue([]);
    await expect(unlockDriveShare("tok", "right", 5_000)).resolves.toEqual({
      kind: "locked",
      retryAfterSeconds: 900,
    });
    expect(db.driveShare.updateMany).not.toHaveBeenCalled();
  });

  it("refuses even the right password while locked", async () => {
    db.driveShare.findUnique.mockResolvedValue({
      id: "s1",
      passwordHash: await hashSharePassword("right"),
      unlockLockedAt: new Date(5_000),
    });
    const outcome = await unlockDriveShare("tok", "right", 6_000);
    expect(outcome.kind).toBe("locked");
  });

  it("gives a proof for the right password and resets the count", async () => {
    db.driveShare.findUnique.mockResolvedValue({
      id: "s1",
      passwordHash: await hashSharePassword("right"),
      unlockLockedAt: null,
    });
    db.$queryRaw.mockResolvedValue([
      { failedUnlocks: 4, unlockLockedAt: null },
    ]);
    const outcome = await unlockDriveShare("tok", "right");
    expect(outcome.kind).toBe("unlocked");
    expect(db.driveShare.updateMany).toHaveBeenCalledWith({
      where: {
        id: "s1",
        passwordHash: expect.any(String),
        failedUnlocks: 4,
        unlockLockedAt: null,
      },
      data: { failedUnlocks: 0, unlockLockedAt: null },
    });
  });
});

describe("shareFolderPath", () => {
  it("normalizes and refuses the root and dot segments", () => {
    expect(shareFolderPath("/Masumi Fundraising/")).toBe("Masumi Fundraising");
    expect(() => shareFolderPath("")).toThrow();
    expect(() => shareFolderPath("a/../b")).toThrow();
  });
});

describe("driveShareDownloadUrl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forgetDriveRooms();
    db.dataRoom.findMany.mockResolvedValue([]);
    db.driveShare.findUnique.mockResolvedValue({
      id: "s1",
      kind: "FOLDER",
      sourceScope: "ORGANIZATION",
      ownerId: "org_1",
      folderPath: "Masumi Fundraising",
      passwordHash: null,
      resource: null,
    });
    blob.head.mockImplementation(async (pathname: string) => ({
      url: `https://store.public.blob.vercel-storage.com/${pathname}`,
    }));
  });

  it("downloads a file inside the shared folder", async () => {
    const url = await driveShareDownloadUrl({
      token: "tok",
      proof: undefined,
      path: "deck.pdf",
    });
    expect(url).toContain(
      "drive/organizations/org_1/Masumi%20Fundraising/deck.pdf",
    );
    expect(url).toContain("download=1");
  });

  it("never reaches outside the shared folder", async () => {
    await expect(
      driveShareDownloadUrl({
        token: "tok",
        proof: undefined,
        path: "../secret.pdf",
      }),
    ).resolves.toBeNull();
    expect(blob.head).not.toHaveBeenCalled();
  });

  it("never serves a file once its folder is a data room", async () => {
    db.dataRoom.findMany.mockResolvedValue([
      { folderPath: "Masumi Fundraising", storage: "PRIVATE" },
    ]);
    await expect(
      driveShareDownloadUrl({
        token: "tok",
        proof: undefined,
        path: "deck.pdf",
      }),
    ).resolves.toBeNull();
    expect(blob.head).not.toHaveBeenCalled();
  });

  it("never serves a file from a data room inside the shared folder", async () => {
    db.dataRoom.findMany.mockResolvedValue([
      { folderPath: "Masumi Fundraising/Board", storage: "PRIVATE" },
    ]);
    await expect(
      driveShareDownloadUrl({
        token: "tok",
        proof: undefined,
        path: "Board/minutes.pdf",
      }),
    ).resolves.toBeNull();
    expect(blob.head).not.toHaveBeenCalled();
  });

  it("serves nothing once the link is revoked", async () => {
    db.driveShare.findUnique.mockResolvedValue(null);
    await expect(
      driveShareDownloadUrl({
        token: "tok",
        proof: undefined,
        path: "deck.pdf",
      }),
    ).resolves.toBeNull();
    expect(blob.head).not.toHaveBeenCalled();
  });

  it("asks for the password before a download", async () => {
    db.driveShare.findUnique.mockResolvedValue({
      id: "s1",
      kind: "FOLDER",
      sourceScope: "ORGANIZATION",
      ownerId: "org_1",
      folderPath: "Masumi Fundraising",
      passwordHash: "scrypt$a$b",
      resource: null,
    });
    await expect(
      driveShareDownloadUrl({
        token: "tok",
        proof: undefined,
        path: "deck.pdf",
      }),
    ).resolves.toBeNull();
  });
});

describe("share links in a data room", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forgetDriveRooms();
  });

  it("refuses a link with a stable kind the app can translate", async () => {
    db.dataRoom.findMany.mockResolvedValue([
      { folderPath: "Masumi Fundraising", storage: "PRIVATE" },
    ]);
    await expect(
      upsertDriveShare({
        store: { workspaceId: "w1", scope: "organization", ownerId: "org_1" },
        target: { kind: "folder", folderPath: "Masumi Fundraising/Deck" },
        userId: "u1",
      }),
    ).rejects.toMatchObject({ cause: { kind: "drive_share_in_data_room" } });
    expect(db.driveShare.update).not.toHaveBeenCalled();
  });
});
