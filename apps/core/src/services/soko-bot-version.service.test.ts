import { DEFAULT_SOKO_BOT_VERSION_ID } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  createMock,
  findFirstMock,
  findManyMock,
  findUniqueMock,
  settingFindUniqueMock,
  updateMock,
} = vi.hoisted(() => ({
  createMock: vi.fn(),
  findFirstMock: vi.fn(),
  findManyMock: vi.fn(),
  findUniqueMock: vi.fn(),
  settingFindUniqueMock: vi.fn(),
  updateMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotAuthoredVersion: {
      create: createMock,
      findFirst: findFirstMock,
      findMany: findManyMock,
      findUnique: findUniqueMock,
      update: updateMock,
    },
    sokoBotSetting: {
      findUnique: settingFindUniqueMock,
    },
  },
}));

import {
  archiveAuthoredVersion,
  createAuthoredVersion,
  isApprovedVersion,
  isKnownSokoBotVersionId,
  isRunnableSokoBotVersionId,
  isSelectableSokoBotVersionId,
  listSokoBotVersions,
  resolveRunnableSokoBotVersion,
  resolveSokoBotVersion,
  updateAuthoredVersion,
} from "@/services/soko-bot-version.service";

function authoredRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "01960001-0001-7001-8001-000000000001",
    createdAt: new Date("2026-08-27T00:00:00.000Z"),
    updatedAt: new Date("2026-08-27T00:00:00.000Z"),
    slug: "inbox-tuned",
    name: "Inbox tuned",
    summary: "Sharper mail triage",
    model: "google/gemini-3.6-flash",
    inferenceRegion: "eu",
    systemPrompt: "Be useful.",
    skills: ["personal-inbox"],
    capabilities: ["create_task"],
    archivedAt: null,
    createdById: "user_1",
    ...overrides,
  };
}

describe("Soko Bot version resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findFirstMock.mockResolvedValue(null);
    findManyMock.mockResolvedValue([]);
    findUniqueMock.mockResolvedValue(null);
    settingFindUniqueMock.mockResolvedValue(null);
  });

  it("resolves a built-in without touching the database", async () => {
    const version = await resolveSokoBotVersion("v11");

    expect(version.id).toBe("v11");
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  // Cuso ran as the personal assistant: cmo-v1 was looked up as an authored
  // version, not found, and replaced by the promoted default.
  it("resolves CMO's built-in version instead of the promoted default", async () => {
    const version = await resolveSokoBotVersion("cmo-v1");

    expect(version.id).toBe("cmo-v1");
    expect(version.profile).toBe("cmo");
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("does not offer CMO's version for a personal assistant", async () => {
    expect(await isSelectableSokoBotVersionId("cmo-v1", "user_1")).toBe(false);
  });

  it("resolves an authored version by slug", async () => {
    findFirstMock.mockResolvedValue(authoredRow());

    const version = await resolveSokoBotVersion("inbox-tuned");

    expect(version.id).toBe("inbox-tuned");
    expect(version.model).toBe("google/gemini-3.6-flash");
    expect(version.inferenceRegion).toBe("eu");
    expect(version.capabilities).toEqual(["create_task"]);
  });

  it("falls back to the default when an id no longer exists", async () => {
    // A bot pinned to a version that was archived still has to run.
    const version = await resolveSokoBotVersion("deleted-version");

    // The default moves with the product; the fallback is what matters here.
    expect(version.id).toBe(DEFAULT_SOKO_BOT_VERSION_ID);
  });

  it("drops an empty tool list so the route ceiling applies", async () => {
    findFirstMock.mockResolvedValue(authoredRow({ capabilities: [] }));

    const version = await resolveSokoBotVersion("inbox-tuned");

    expect(version.capabilities).toBeUndefined();
  });

  it("lists built-ins and authored versions together", async () => {
    findManyMock.mockResolvedValue([authoredRow()]);

    const versions = await listSokoBotVersions();

    expect(versions.some((v) => v.id === "v11" && !v.authored)).toBe(true);
    expect(versions.some((v) => v.id === "inbox-tuned" && v.authored)).toBe(
      true,
    );
  });

  it("refuses to shadow a built-in id", async () => {
    // Shadowing would silently change what a bot pinned to v11 runs.
    await expect(
      createAuthoredVersion(
        {
          slug: "v11",
          name: "Mine",
          model: "google/gemini-3.6-flash",
          systemPrompt: "Be useful.",
          skills: [],
          capabilities: [],
        },
        "user_1",
      ),
    ).rejects.toThrow();
    expect(createMock).not.toHaveBeenCalled();
  });

  it("rejects unknown tools rather than silently dropping them", async () => {
    await expect(
      createAuthoredVersion(
        {
          slug: "custom",
          name: "Mine",
          model: "google/gemini-3.6-flash",
          systemPrompt: "Be useful.",
          skills: [],
          capabilities: ["delete_the_database"],
        },
        "user_1",
      ),
    ).rejects.toThrow(/Unknown tools/);
  });

  it("accepts both built-in and authored ids as known", async () => {
    expect(await isKnownSokoBotVersionId("v11")).toBe(true);
    findFirstMock.mockResolvedValue({ id: "row" });
    expect(await isKnownSokoBotVersionId("inbox-tuned")).toBe(true);
    findFirstMock.mockResolvedValue(null);
    expect(await isKnownSokoBotVersionId("nope")).toBe(false);
  });

  it("refuses to archive the version currently promoted for new bots", async () => {
    findFirstMock.mockResolvedValue(authoredRow());
    settingFindUniqueMock.mockResolvedValue({
      defaultVersionId: "inbox-tuned",
    });

    await expect(archiveAuthoredVersion("inbox-tuned")).rejects.toThrow(
      /Promote another version/,
    );
    expect(updateMock).not.toHaveBeenCalled();
  });
});

describe("EU model write policy", () => {
  it.each(["create", "update"])(
    "rejects an unsupported authored model before %s writes",
    async (operation) => {
      vi.clearAllMocks();
      const input = {
        slug: "unsafe-model",
        name: "Test",
        model: "mistral/mistral-large-3",
        systemPrompt: "Test",
        skills: [],
        capabilities: [],
      };
      await expect(
        operation === "create"
          ? createAuthoredVersion(input, "owner")
          : updateAuthoredVersion(input.slug, input),
      ).rejects.toThrow("approved EU model");
      expect(createMock).not.toHaveBeenCalled();
      expect(updateMock).not.toHaveBeenCalled();
    },
  );
  it("rejects a supported model with a US override", async () => {
    await expect(
      createAuthoredVersion(
        {
          slug: "us-model",
          name: "Test",
          model: "google/gemini-3.6-flash",
          inferenceRegion: "us",
          systemPrompt: "Test",
          skills: [],
          capabilities: [],
        },
        "owner",
      ),
    ).rejects.toThrow("approved EU model");
  });
  it("keeps historical builtins readable while refusing unsafe new pins", async () => {
    expect(await isKnownSokoBotVersionId("v1")).toBe(true);
    expect(await isRunnableSokoBotVersionId("v1")).toBe(false);
    expect(await isRunnableSokoBotVersionId("v16")).toBe(true);
  });

  it("validates wakeModel against the model policy", () => {
    expect(
      isApprovedVersion({
        model: "openai/gpt-6-luna",
        strongModel: "openai/gpt-6.2-sol",
        wakeModel: "openai/gpt-6.1-terra",
      }),
    ).toBe(true);
    expect(
      isApprovedVersion({
        model: "openai/gpt-6-luna",
        strongModel: "openai/gpt-6.2-sol",
        wakeModel: "mistral/mistral-large-3",
      }),
    ).toBe(false);
    expect(
      isApprovedVersion({
        model: "google/gemini-3.6-flash",
        wakeModel: "openai/gpt-6.1-terra",
        inferenceRegion: "eu",
      }),
    ).toBe(false);
  });

  it("validates postWriterModel against the model policy", () => {
    expect(
      isApprovedVersion({
        model: "openai/gpt-6-luna",
        strongModel: "openai/gpt-6.2-sol",
        postWriterModel: "deepseek/deepseek-v4.1-flash",
      }),
    ).toBe(true);
    expect(
      isApprovedVersion({
        model: "openai/gpt-6-luna",
        strongModel: "openai/gpt-6.2-sol",
        postWriterModel: "mistral/mistral-large-4",
      }),
    ).toBe(false);
    expect(
      isApprovedVersion({
        model: "google/gemini-3.6-flash",
        postWriterModel: "deepseek/deepseek-v4.1-flash",
        inferenceRegion: "eu",
      }),
    ).toBe(false);
  });
});

it("blocks an existing incompatible pin with owner guidance without rewriting it", async () => {
  vi.clearAllMocks();
  await expect(resolveRunnableSokoBotVersion("v1")).rejects.toThrow(
    "choose an approved EU version in assistant settings",
  );
  expect(updateMock).not.toHaveBeenCalled();
  expect(createMock).not.toHaveBeenCalled();
  expect((await resolveRunnableSokoBotVersion("v16")).id).toBe("v16");
});

it("names who fixes a pin: the owner, or a shared bot's admins", async () => {
  await expect(resolveRunnableSokoBotVersion("v1")).rejects.toThrow(
    "Ask the owner to choose",
  );
  await expect(resolveRunnableSokoBotVersion("v1", true)).rejects.toThrow(
    "Ask an organization owner or admin to choose",
  );
});
