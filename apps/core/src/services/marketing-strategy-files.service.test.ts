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
  it("keeps the exact scheduled post and offer tag on re-approval, excluding edits to the destination", async () => {
    const offer = entry({
      id: "x-1",
      title: "Demo",
      channel: "x",
      format: "post",
      draft: "Book https://example.org/demo?source=founder#times",
    });
    const saved = {
      id: "original",
      revision: 4,
      provider: "x",
      status: "SCHEDULED",
      socialConnectionId: null,
      scheduledAt: new Date("2026-11-03T09:00:00Z"),
      planning: {
        id: offer.id,
        title: offer.title,
        format: offer.format,
        textAuthored: true,
      },
      text: "Book https://example.org/demo?source=founder&utm_source=x&utm_medium=social&utm_campaign=cmo-2026-11&utm_content=post_original_body_1#times",
    };
    const tx = {
      project: {
        findUnique: async () => ({ websiteUrl: "https://example.org" }),
      },
      projectSocialConnection: { findMany: async () => [] },
      socialPost: {
        findMany: async () => [
          saved,
          {
            ...saved,
            id: "edited",
            text: saved.text
              .replace("/demo", "/other")
              .replace("post_original", "post_edited"),
          },
        ],
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      marketingStrategyFile: { findMany: async () => [] },
    };
    await carryOverMadePieces(tx as never, {
      from: {
        id: "old",
        plan: {
          month: "2026-11",
          summary: "Book more demos",
          goals: ["More trials"],
          pillars: ["Bookings"],
          channels: [{ channel: "x", cadence: "2 a month" }],
          calendar: [offer],
        },
      },
      toId: "new",
      projectId: "project-1",
      timeZone: "UTC",
      entries: [offer],
    });
    expect(tx.socialPost.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        marketingStrategyId: "old",
        OR: [{ id: "original", revision: 4 }],
      }),
      data: { marketingStrategyId: "new", revision: { increment: 1 } },
    });
  });

  it("hands the made pieces to the approved version, unless their title changed", async () => {
    const x = entry({
      id: "x-1",
      title: "Same post",
      channel: "x",
      format: "post",
    });
    const tx = {
      projectSocialConnection: { findMany: vi.fn().mockResolvedValue([]) },
      socialPost: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "post-1",
            revision: 1,
            provider: "x",
            socialConnectionId: null,
            scheduledAt: new Date("2026-11-03T09:00:00Z"),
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
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      marketingStrategyFile: {
        findMany: vi.fn().mockResolvedValue([
          { entryId: "seo-1", fileResourceId: "file-1", mediaFileIds: [] },
          {
            entryId: "ad-1",
            fileResourceId: "ad-file",
            mediaFileIds: [],
            searchAd: { keywords: ["crm"] },
            adCampaignId: "123",
            adAccountId: "acct",
            adReview: { decisions: [] },
            metaPackage: null,
          },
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
            x,
            entry({ id: "seo-1", title: "An article" }),
            entry({ id: "ad-1", title: "CRM software", channel: "google_ads" }),
            entry({ id: "seo-2", title: "Before" }),
          ],
        },
      },
      toId: "new",
      projectId: "project-1",
      timeZone: "UTC",
      entries: [
        { ...x, title: "Same post!", visual: undefined },
        { ...x, id: "x-2", title: "A new idea" },
        entry({ id: "seo-1", title: "An article" }),
        entry({ id: "ad-1", title: "CRM software", channel: "google_ads" }),
        entry({ id: "seo-2", title: "After" }),
      ],
    });
    expect(tx.socialPost.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ OR: [{ id: "post-1", revision: 1 }] }),
      data: { marketingStrategyId: "new", revision: { increment: 1 } },
    });
    expect(tx.marketingStrategyFile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          marketingStrategyId: "old",
          entryId: { in: ["x-1", "seo-1", "ad-1"] },
        },
      }),
    );
    expect(tx.marketingStrategyFile.createMany).toHaveBeenCalledWith({
      data: [
        {
          entryId: "seo-1",
          fileResourceId: "file-1",
          mediaFileIds: [],
          marketingStrategyId: "new",
        },
        {
          entryId: "ad-1",
          fileResourceId: "ad-file",
          mediaFileIds: [],
          searchAd: { keywords: ["crm"] },
          adCampaignId: "123",
          adAccountId: "acct",
          adReview: { decisions: [] },
          marketingStrategyId: "new",
        },
      ],
      skipDuplicates: true,
    });
  });
});
