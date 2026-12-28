import {
  buildAvatarSvg,
  formatAvatarCode,
  originalAvatarLook,
  parseAvatarCode,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordCoreError } from "@/lib/evlog";
import { expectCoreLog } from "@/test/core-log";
import { inRequest } from "@/test/in-request";

const m = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  put: vi.fn(),
  sharp: vi.fn(),
  toBuffer: vi.fn(),
  token: "token" as string | undefined,
  txFindFirst: vi.fn(),
  txUpdate: vi.fn(),
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({ BLOB_READ_WRITE_TOKEN: m.token }),
}));
vi.mock("@vercel/blob", () => ({ put: m.put }));
vi.mock("sharp", () => ({ default: m.sharp }));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBot: { findFirst: m.findFirst, update: m.update },
  },
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: (operation: (tx: unknown) => unknown) =>
    operation({ sokoBot: { findFirst: m.txFindFirst, update: m.txUpdate } }),
}));

import {
  assignRandomAvatarCode,
  giveNewSokoBotAvatar,
  renderAvatarCode,
  setSokoBotAvatarCode,
} from "./soko-bot-avatar-code.service";

const CODE = formatAvatarCode(originalAvatarLook("owl"));
const URL = "https://blob.example/code.webp";
const AVATAR_FIX =
  "The bot shows the orb until its owner picks a look in the studio. If it repeats, check that Vercel Blob is up and BLOB_READ_WRITE_TOKEN is valid for the store.";

beforeEach(() => {
  vi.clearAllMocks();
  m.token = "token";
  m.findFirst.mockResolvedValue(null);
  m.update.mockResolvedValue({ id: "bot" });
  m.txFindFirst.mockResolvedValue(null);
  m.txUpdate.mockResolvedValue({ id: "bot" });
  m.put.mockResolvedValue({ url: URL });
  m.toBuffer.mockResolvedValue(Buffer.from("webp"));
  const chain = { resize: vi.fn(), webp: vi.fn(), toBuffer: m.toBuffer };
  chain.resize.mockReturnValue(chain);
  chain.webp.mockReturnValue(chain);
  m.sharp.mockReturnValue(chain);
});

const kindOf = (error: unknown) =>
  (error as { cause?: { kind?: string } }).cause?.kind;

describe("setSokoBotAvatarCode", () => {
  it("renders the built SVG and writes code and image together", async () => {
    const result = await setSokoBotAvatarCode("bot", CODE);

    expect(m.sharp).toHaveBeenCalledWith(
      Buffer.from(buildAvatarSvg(parseAvatarCode(CODE)!)),
    );
    expect(m.put).toHaveBeenCalledWith(
      `soko-bots/avatars/code/${CODE}.webp`,
      expect.any(Buffer),
      expect.objectContaining({ access: "public", allowOverwrite: true }),
    );
    expect(m.update).toHaveBeenCalledWith({
      where: { id: "bot" },
      data: { avatarCode: CODE, avatarImageUrl: URL },
      select: { id: true },
    });
    expect(result).toEqual({ avatarCode: CODE, avatarImageUrl: URL });
  });

  it("answers 422 for an invalid code without rendering", async () => {
    const error = await setSokoBotAvatarCode("bot", "nope").catch((e) => e);

    expect(error.status).toBe(422);
    expect(kindOf(error)).toBe("avatar_code_invalid");
    expect(m.put).not.toHaveBeenCalled();
  });

  it("answers 409 when another bot holds the code", async () => {
    m.findFirst.mockResolvedValue({ id: "other" });

    const error = await setSokoBotAvatarCode("bot", CODE).catch((e) => e);

    expect(error.status).toBe(409);
    expect(kindOf(error)).toBe("avatar_code_taken");
    expect(m.put).not.toHaveBeenCalled();
  });

  it("answers 409 when the unique index loses a race", async () => {
    m.update.mockRejectedValue({ code: "P2002" });

    const error = await setSokoBotAvatarCode("bot", CODE).catch((e) => e);

    expect(error.status).toBe(409);
  });
});

describe("setSokoBotAvatarCode for an admin (ADR 0066)", () => {
  /** A live-Cuso lookup asks for his version; the holder lookup for a code. */
  const cusoLookup = (args: { where: { versionId?: unknown } }) =>
    args.where.versionId ? { id: "bot" } : null;

  it("refuses a live Cuso before rendering", async () => {
    m.findFirst.mockImplementation(async (args) => cusoLookup(args));

    const error = await setSokoBotAvatarCode("bot", CODE, {
      refuseLiveCuso: true,
    }).catch((e) => e);

    expect(error.status).toBe(409);
    expect(kindOf(error)).toBe("cmo_project_read_only");
    expect(m.put).not.toHaveBeenCalled();
  });

  it("refuses a live Cuso before validating the code or its holder", async () => {
    m.findFirst.mockImplementation(async (args) =>
      args.where.versionId ? { id: "bot" } : { id: "other" },
    );

    for (const code of ["nope", CODE]) {
      const error = await setSokoBotAvatarCode("bot", code, {
        refuseLiveCuso: true,
      }).catch((e) => e);
      expect(kindOf(error)).toBe("cmo_project_read_only");
    }
  });

  it("refuses a bot that became Cuso before the write", async () => {
    m.txFindFirst.mockImplementation(async (args) => cusoLookup(args));

    const error = await setSokoBotAvatarCode("bot", CODE, {
      refuseLiveCuso: true,
    }).catch((e) => e);

    expect(error.status).toBe(409);
    expect(m.txUpdate).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });

  it("writes another bot's look in the checked transaction", async () => {
    await setSokoBotAvatarCode("bot", CODE, { refuseLiveCuso: true });

    expect(m.txUpdate).toHaveBeenCalledOnce();
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe("assignRandomAvatarCode", () => {
  it("draws again when a code is taken", async () => {
    m.findFirst.mockResolvedValueOnce({ id: "other" }).mockResolvedValue(null);

    const result = await assignRandomAvatarCode("bot");

    expect(m.findFirst).toHaveBeenCalledTimes(2);
    expect(parseAvatarCode(result.avatarCode)).not.toBeNull();
  });

  it("gives up after repeated conflicts", async () => {
    m.findFirst.mockResolvedValue({ id: "other" });

    await expect(assignRandomAvatarCode("bot")).rejects.toThrow(
      "No free avatar look",
    );
    expect(m.findFirst).toHaveBeenCalledTimes(8);
  });

  it("rethrows errors that are not conflicts", async () => {
    m.put.mockRejectedValue(new Error("blob down"));

    await expect(assignRandomAvatarCode("bot")).rejects.toThrow("blob down");
  });
});

describe("giveNewSokoBotAvatar", () => {
  it("saves the picked look", async () => {
    await expect(giveNewSokoBotAvatar("bot", CODE)).resolves.toEqual({
      avatarCode: CODE,
      avatarImageUrl: URL,
    });
  });

  it("falls back to a random look when the picked one is taken", async () => {
    m.findFirst.mockResolvedValueOnce({ id: "other" }).mockResolvedValue(null);
    const saved = await giveNewSokoBotAvatar("bot", CODE);
    expect(saved?.avatarCode).not.toBe(CODE);
    expect(parseAvatarCode(saved?.avatarCode ?? "")).not.toBeNull();
  });

  it("skips the look quietly where Blob is not configured (tests, local)", async () => {
    m.token = undefined;
    await expect(giveNewSokoBotAvatar("bot", CODE)).resolves.toBeNull();
    expect(m.put).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });

  it("leaves the bot faceless instead of failing the create, without the provider's text", async () => {
    // Vercel Blob copies its response's message into the error it throws.
    m.put.mockRejectedValue(new Error("private-marker-7413 from Blob"));
    const warnings = expectCoreLog(
      "warn",
      "Could not give a new Soko Bot its avatar",
    );
    await expect(giveNewSokoBotAvatar("bot", CODE)).resolves.toBeNull();
    expect(warnings[0]).toMatchObject({
      why: "Rendering or saving the avatar look failed",
      fix: AVATAR_FIX,
      event: {
        operation: "soko_bot_avatar",
        warnings: [
          {
            details: {
              sokoBot: { id: "bot" },
              failure: { errorName: "Error" },
            },
          },
        ],
      },
    });
    expect(warnings[0]?.cause).toBeUndefined();
    expect(JSON.stringify(warnings[0]?.event)).not.toContain("private-marker");
  });

  it("keeps the avatar failure next to a later error on the same create request", async () => {
    m.put.mockRejectedValue(new Error("blob down"));
    const warnings = expectCoreLog(
      "warn",
      "Could not give a new Soko Bot its avatar",
    );
    const errors = expectCoreLog("error", "Could not set up system schedules");
    await inRequest(async () => {
      await giveNewSokoBotAvatar("bot", CODE);
      // What ensureSystemSchedules records when it fails after the avatar.
      recordCoreError(
        { operation: "soko_bot_system_schedules" },
        {
          message: "Could not set up system schedules",
          why: "Reading the schedules failed",
        },
      );
    });
    expect(warnings[0]?.event).toBe(errors[0]?.event);
    expect(warnings[0]?.event).not.toHaveProperty("failure");
    expect(warnings[0]?.event.warnings).toEqual([
      expect.objectContaining({
        message: "Could not give a new Soko Bot its avatar",
        details: { sokoBot: { id: "bot" }, failure: { errorName: "Error" } },
      }),
    ]);
  });
});

describe("renderAvatarCode", () => {
  it("refuses an invalid code", async () => {
    await expect(renderAvatarCode("nope")).rejects.toThrow("Invalid");
  });
});
