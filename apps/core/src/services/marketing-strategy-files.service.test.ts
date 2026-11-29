import type { CmoCalendarEntry } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, upsert, update, findUnique, saveFile, download } = vi.hoisted(
  () => ({
    findMany: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
    findUnique: vi.fn(),
    saveFile: vi.fn(),
    download: vi.fn(),
  }),
);

vi.mock("@/lib/db/prisma", () => ({
  default: { marketingStrategyFile: { findMany, upsert, update, findUnique } },
}));
vi.mock("@/services/cuso-project-files.service", () => ({
  saveCusoProjectFile: saveFile,
}));
vi.mock("@/services/file-index.service", () => ({ downloadBlob: download }));

import {
  carryOverMadePieces,
  withMarketingFiles,
} from "./marketing-strategy.service";
import {
  marketingPieceMarkdown,
  marketingPieceText,
  readMarketingPieceText,
  writeMarketingStrategyFiles,
} from "./marketing-strategy-files.service";

const drive = {
  workspaceId: "ws-1",
  organizationId: "org-1",
  userId: "user-1",
  projectId: "project-1",
};
const version = { id: "version-1" };

function entry(patch: Partial<CmoCalendarEntry>): CmoCalendarEntry {
  return {
    id: "seo-1",
    date: "2026-11-03",
    channel: "seo",
    format: "article",
    title: "A simple analytics check: small sites",
    status: "idea",
    ...patch,
  } as CmoCalendarEntry;
}

describe("writeMarketingStrategyFiles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findMany.mockResolvedValue([]);
    saveFile.mockResolvedValue("file-1");
  });

  it("writes an article as a file under its month and links it to the entry", async () => {
    const written = await writeMarketingStrategyFiles({
      version,
      drive,
      entries: [
        entry({ draft: "Three checks before you add analytics." }),
        entry({ id: "x-1", channel: "x", format: "post", draft: "A post" }),
      ],
    });
    expect(written).toBe(1);
    expect(saveFile).toHaveBeenCalledOnce();
    expect(saveFile).toHaveBeenCalledWith(
      drive,
      {
        folder: "Marketing/November 2026",
        filename: "2026-11-03 A simple analytics check- small sites.md",
      },
      Buffer.from(
        "# A simple analytics check: small sites\n\nThree checks before you add analytics.\n",
      ),
      "text/markdown",
    );
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          marketingStrategyId: "version-1",
          entryId: "seo-1",
          fileResourceId: "file-1",
          mediaFileIds: [],
        },
      }),
    );
  });

  it("rewrites a written piece in place, whatever its title says now", async () => {
    findMany.mockResolvedValue([
      {
        entryId: "seo-1",
        fileResource: {
          sourceId: "drive/org-1/Marketing/old name.md",
          displayName: "2026-11-03 Old name.md",
        },
      },
    ]);
    await writeMarketingStrategyFiles({
      version,
      drive,
      entries: [entry({ title: "A new title", draft: "Better words" })],
    });
    expect(saveFile).toHaveBeenCalledWith(
      drive,
      {
        pathname: "drive/org-1/Marketing/old name.md",
        filename: "2026-11-03 Old name.md",
      },
      expect.any(Buffer),
      "text/markdown",
    );
  });

  it("keeps an ad's pictures on its link, also when only the picture is sent", async () => {
    findMany.mockResolvedValue([
      { entryId: "ad-1", fileResource: { sourceId: "drive/ad.md" } },
    ]);
    const written = await writeMarketingStrategyFiles({
      version,
      drive,
      entries: [
        entry({
          id: "ad-1",
          channel: "meta_ads",
          format: "image_ad",
          imageFileId: "image-1",
        }),
      ],
    });
    expect(written).toBe(1);
    expect(saveFile).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { mediaFileIds: ["image-1"] } }),
    );
  });

  it("keeps a search ad's parts with its words, so the owner can launch it", async () => {
    const searchAd = {
      keywords: ["fixed wireless internet"],
      headlines: ["Fast internet", "No cable needed", "Check your address"],
      descriptions: ["Internet over the air.", "Check your address."],
      finalUrl: "https://rst.de/check",
    };
    await writeMarketingStrategyFiles({
      version,
      drive,
      entries: [
        entry({
          id: "ad-1",
          channel: "google_ads",
          format: "search",
          draft: "Fast internet | No cable needed",
          searchAd,
        }),
      ],
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ searchAd }),
        update: expect.objectContaining({ searchAd }),
      }),
    );
  });

  it("writes nothing for a skipped piece or one without words", async () => {
    const written = await writeMarketingStrategyFiles({
      version,
      drive,
      entries: [entry({ status: "skipped", draft: "Gone" }), entry({})],
    });
    expect(written).toBe(0);
    expect(saveFile).not.toHaveBeenCalled();
  });
});

describe("reading a written piece", () => {
  it("gives back the words without the title line", async () => {
    findUnique.mockResolvedValue({
      fileResource: { sourceId: "drive/a.md", lifecycle: "ACTIVE" },
    });
    download.mockResolvedValue(
      new TextEncoder().encode(
        marketingPieceMarkdown({ title: "Title", draft: "Line one\n\nTwo" }),
      ),
    );
    await expect(readMarketingPieceText(version, "seo-1")).resolves.toBe(
      "Line one\n\nTwo",
    );
    expect(marketingPieceText("No title here")).toBe("No title here");
  });

  it("writes an article or page fix as its skill shapes it, with no second title", () => {
    const article =
      "Description: How long bread keeps.\n\n# How Long Does Bread Keep?\n\nThree days.";
    expect(marketingPieceMarkdown({ title: "Bread", draft: article })).toBe(
      `${article}\n`,
    );
    expect(
      marketingPieceMarkdown({
        title: "Fix",
        draft: "Page: https://a.io/\nTitle: A",
      }),
    ).toBe("Page: https://a.io/\nTitle: A\n");
  });

  it("reads back a draft that starts with its own # title, title included", () => {
    const draft = "# How Long Does Bread Keep?\n\nThree days.";
    expect(
      marketingPieceText(marketingPieceMarkdown({ title: "Bread", draft })),
    ).toBe(draft);
  });

  it("is null for a piece with no file, or a deleted one", async () => {
    findUnique.mockResolvedValueOnce(null);
    await expect(readMarketingPieceText(version, "seo-1")).resolves.toBeNull();
    findUnique.mockResolvedValueOnce({
      fileResource: { sourceId: "drive/a.md", lifecycle: "TOMBSTONED" },
    });
    await expect(readMarketingPieceText(version, "seo-1")).resolves.toBeNull();
  });
});

describe("withMarketingFiles", () => {
  it("marks written file pieces and leaves social ones to their posts", () => {
    const plan = {
      calendar: [
        entry({}),
        entry({ id: "ad-1", channel: "meta_ads", format: "carousel_ad" }),
        entry({ id: "x-1", channel: "x", format: "post" }),
      ],
    } as never;
    const files = new Map([
      [
        "seo-1",
        { fileId: "file-1", media: [], searchAd: null, adCampaign: null },
      ],
      [
        "ad-1",
        {
          fileId: "file-2",
          media: ["a", "b"],
          searchAd: null,
          adCampaign: null,
        },
      ],
      [
        "x-1",
        { fileId: "file-3", media: [], searchAd: null, adCampaign: null },
      ],
    ]);
    const calendar = withMarketingFiles(plan, files).calendar;
    expect(calendar[0]).toMatchObject({ fileId: "file-1", status: "draft" });
    expect(calendar[1]).toMatchObject({
      fileId: "file-2",
      imageFileId: "a",
      slideFileIds: ["a", "b"],
    });
    expect(calendar[2]).not.toHaveProperty("fileId");
  });
});

describe("carryOverMadePieces", () => {
  it("hands the made pieces to the approved version, unless their title changed", async () => {
    const tx = {
      socialPost: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "post-1",
            planning: { id: "x-1", title: "Same post", format: "post" },
          },
          {
            id: "post-2",
            planning: { id: "x-2", title: "Old idea", format: "post" },
          },
          {
            id: "post-3",
            planning: { id: "x-3", title: "Dropped", format: "post" },
          },
        ]),
        updateMany: vi.fn(),
      },
      marketingStrategyFile: {
        findMany: vi.fn().mockResolvedValue([
          { entryId: "seo-1", fileResourceId: "file-1", mediaFileIds: [] },
          { entryId: "seo-2", fileResourceId: "file-2", mediaFileIds: [] },
        ]),
        createMany: vi.fn(),
      },
    };
    await carryOverMadePieces(tx as never, {
      from: {
        id: "old",
        plan: {
          month: "2026-11",
          summary: "Short articles that answer what small sites ask.",
          goals: ["More trials"],
          pillars: ["Simple analytics"],
          channels: [{ channel: "seo", cadence: "2 a month" }],
          calendar: [
            entry({ id: "seo-1", title: "An article" }),
            entry({ id: "seo-2", title: "Before" }),
          ],
        },
      },
      toId: "new",
      entries: [
        { id: "x-1", title: "Same post!" },
        { id: "x-2", title: "A new idea" },
        { id: "seo-1", title: "An article" },
        { id: "seo-2", title: "After" },
      ],
    });
    expect(tx.socialPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["post-1"] } },
      data: { marketingStrategyId: "new", revision: { increment: 1 } },
    });
    expect(tx.marketingStrategyFile.createMany).toHaveBeenCalledWith({
      data: [
        {
          entryId: "seo-1",
          fileResourceId: "file-1",
          mediaFileIds: [],
          marketingStrategyId: "new",
        },
      ],
      skipDuplicates: true,
    });
  });

  it("carries PUBLISHING rows without bumping revision even when titles differ", async () => {
    const tx = {
      socialPost: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "post-pub",
            status: "PUBLISHING",
            planning: { id: "yt-1", title: "Edited title", format: "video" },
          },
          {
            id: "post-draft",
            status: "DRAFT",
            planning: { id: "x-1", title: "Same post", format: "post" },
          },
        ]),
        updateMany: vi.fn(),
      },
      marketingStrategyFile: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn(),
      },
    };
    await carryOverMadePieces(tx as never, {
      from: { id: "v2", plan: null },
      toId: "v1",
      entries: [
        { id: "yt-1", title: "Original title" },
        { id: "x-1", title: "Same post" },
      ],
    });
    expect(tx.socialPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["post-draft"] } },
      data: { marketingStrategyId: "v1", revision: { increment: 1 } },
    });
    expect(tx.socialPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["post-pub"] } },
      data: { marketingStrategyId: "v1" },
    });
  });

  it("carries FAILED/MISSED rows only when destination provider and format still match", async () => {
    const tx = {
      socialPost: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "post-failed-x-moved",
            status: "FAILED",
            provider: "x",
            planning: { id: "launch-1", title: "Launch", format: "post" },
          },
          {
            id: "post-failed-x-kept",
            status: "FAILED",
            provider: "x",
            planning: { id: "x-kept", title: "Stay on X", format: "post" },
          },
          {
            id: "post-missed-format-changed",
            status: "MISSED",
            provider: "linkedin",
            planning: { id: "li-fmt", title: "Deep dive", format: "post" },
          },
          {
            id: "post-failed-copy-kept",
            status: "FAILED",
            provider: "tiktok",
            planning: {
              id: "reel-1@tiktok",
              videoOf: "reel-1",
              title: "Reel",
              format: "video",
            },
          },
          {
            id: "post-failed-copy-dropped",
            status: "FAILED",
            provider: "youtube",
            planning: {
              id: "reel-1@youtube",
              videoOf: "reel-1",
              title: "Reel",
              format: "short",
            },
          },
        ]),
        updateMany: vi.fn(),
      },
      marketingStrategyFile: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn(),
      },
    };
    await carryOverMadePieces(tx as never, {
      from: { id: "v1", plan: null },
      toId: "v2",
      entries: [
        // Moved from X to LinkedIn under the same planning ID.
        {
          id: "launch-1",
          title: "Launch",
          channel: "linkedin",
          format: "post",
        },
        // Same X post destination + format.
        {
          id: "x-kept",
          title: "Stay on X",
          channel: "x",
          format: "post",
        },
        // Same provider, different format.
        {
          id: "li-fmt",
          title: "Deep dive",
          channel: "linkedin",
          format: "carousel",
        },
        // Reel still lists tiktok in alsoOn, but dropped youtube.
        {
          id: "reel-1",
          title: "Reel",
          channel: "instagram",
          format: "reel",
          alsoOn: ["tiktok"],
        },
      ],
    });
    expect(tx.socialPost.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.socialPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["post-failed-x-kept", "post-failed-copy-kept"] } },
      data: { marketingStrategyId: "v2" },
    });
  });
});
