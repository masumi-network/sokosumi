import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  version: vi.fn(),
  seesPlan: vi.fn(),
  findCuso: vi.fn(),
  choices: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  setLogo: vi.fn(),
  clearLogo: vi.fn(),
}));

vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: mocks.version,
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  findCusoForBot: mocks.findCuso,
}));
vi.mock("./cmo-reads", () => ({ turnSeesThePlan: mocks.seesPlan }));
vi.mock("../soko-bot-runtime.service", () => ({
  SokoBotRuntimeAuthorizationError: class extends Error {},
  SokoBotRuntimeValidationError: class extends Error {},
}));
vi.mock("@/services/cmo-brand-picture.service", () => ({
  CmoBrandPictureError: class extends Error {},
  cmoBrandPictureChoices: mocks.choices,
  saveCmoBrandPicture: mocks.save,
  removeCmoBrandPicture: mocks.remove,
  setCmoOwnerLogo: mocks.setLogo,
  clearCmoOwnerLogo: mocks.clearLogo,
}));

import { CmoBrandPictureError } from "@/services/cmo-brand-picture.service";
import {
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { executeCmoBrandPicturesTool } from "./cmo-brand-pictures";

const FILE_ID = "3f0c2a4e-8f7f-4f0e-9d58-2a1f0d6f4b11";
const cuso = { projectId: "project-1", sokoBotId: "bot-1" };

type Context = Parameters<typeof executeCmoBrandPicturesTool>[1];

function run(input: unknown, context: Partial<Context["turn"]> & object = {}) {
  return executeCmoBrandPicturesTool(
    {
      capability: "manage_brand_pictures",
      input,
      toolCallId: "call-1",
      turnId: "turn-1",
      sessionId: "session-1",
    },
    {
      askedByKind: "TEAMMATE",
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        versionId: "cmo-v43",
        source: "CHAT",
        chainDepth: 0,
        ...context,
      },
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.version.mockResolvedValue(getSokoBotVersion("cmo-v43"));
  mocks.seesPlan.mockResolvedValue(true);
  mocks.findCuso.mockResolvedValue(cuso);
  mocks.choices.mockResolvedValue({
    sentPictures: [],
    brandPictures: [],
    logo: null,
  });
});

describe("executeCmoBrandPicturesTool", () => {
  it("changes the turn's own Project, asked by any member in chat", async () => {
    mocks.save.mockResolvedValue({ fileId: "saved-1", replaced: false });
    const request = {
      action: "save",
      fileId: FILE_ID,
      description: "A desk by a window",
    };
    expect(await run(request)).toMatchObject({
      action: "save",
      fileId: "saved-1",
    });
    expect(mocks.save).toHaveBeenCalledWith(cuso, request);
  });

  it("refuses an older version and a turn without the plan", async () => {
    mocks.version.mockResolvedValueOnce(getSokoBotVersion("cmo-v42"));
    await expect(run({ action: "list" })).rejects.toBeInstanceOf(
      SokoBotRuntimeAuthorizationError,
    );
    mocks.seesPlan.mockResolvedValueOnce(false);
    await expect(run({ action: "list" })).rejects.toBeInstanceOf(
      SokoBotRuntimeAuthorizationError,
    );
  });

  it("lets a schedule or background run look, never change", async () => {
    for (const context of [
      { source: "SCHEDULE" },
      { chainDepth: 1 },
    ] as const) {
      await expect(run({ action: "list" }, context)).resolves.toMatchObject({
        action: "list",
      });
      for (const change of [
        { action: "set_logo", fileId: FILE_ID },
        { action: "remove", fileId: FILE_ID },
        { action: "clear_logo" },
      ])
        await expect(run(change, context)).rejects.toBeInstanceOf(
          SokoBotRuntimeAuthorizationError,
        );
    }
    expect(mocks.setLogo).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.clearLogo).not.toHaveBeenCalled();
  });

  it("tells the owner what a removed site picture or a solid logo means", async () => {
    mocks.remove.mockResolvedValue({ fromOwner: false });
    expect(await run({ action: "remove", fileId: FILE_ID })).toMatchObject({
      note: expect.stringContaining("can come back"),
    });
    mocks.setLogo.mockResolvedValue({
      fileId: "logo-1",
      lightOnly: false,
      solidBackground: true,
    });
    expect(await run({ action: "set_logo", fileId: FILE_ID })).toMatchObject({
      note: expect.stringContaining("transparent background"),
    });
  });

  it("asks for a dark logo only while there is none, and names one that stays", async () => {
    const white = { fileId: "logo-1", lightOnly: true, solidBackground: false };
    mocks.setLogo.mockResolvedValue({ ...white, otherKept: false });
    const alone = await run({ action: "set_logo", fileId: FILE_ID });
    expect(alone.note).toContain("Ask for a dark version");
    mocks.setLogo.mockResolvedValue({ ...white, otherKept: true });
    const beside = await run({ action: "set_logo", fileId: FILE_ID });
    expect(beside.note).not.toContain("Ask for a dark version");
    expect(beside.note).toContain("light backgrounds stays in use");
  });

  it("hands a refused change back in words", async () => {
    mocks.setLogo.mockRejectedValue(new CmoBrandPictureError("Not a logo."));
    const error = await run({ action: "set_logo", fileId: FILE_ID }).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(SokoBotRuntimeValidationError);
    expect((error as Error).message).toBe("Not a logo.");
  });
});
