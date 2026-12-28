import type { Prisma } from "@sokosumi/database";
import {
  marketingStrategyPlanSchema,
  parseCmoStrategySave,
} from "@sokosumi/soko-bot";
import { cmoMonthAtLevel } from "@sokosumi/utils";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
// "flagged" is a Cuso version that lists cmo-video-shapes; no live one does yet.
vi.mock("@sokosumi/soko-bot", async () => {
  const actual =
    await vi.importActual<typeof import("@sokosumi/soko-bot")>(
      "@sokosumi/soko-bot",
    );
  return {
    ...actual,
    getSokoBotVersion: (id: string) =>
      id === "flagged"
        ? {
            ...actual.getSokoBotVersion("cmo-v24"),
            skills: [
              ...actual.getSokoBotVersion("cmo-v24").skills,
              actual.CMO_VIDEO_SHAPES_SKILL,
            ],
          }
        : actual.getSokoBotVersion(id),
  };
});

import { connectionGoneSummary } from "@/helpers/social-post-publish-errors";
import {
  cmoAlsoOnProblem,
  listMarketingStrategyPosts,
  planMarketingStrategyPosts,
  socialPostNotSent,
  withSocialPostCalendar,
} from "@/services/marketing-strategy.service";

const script = "Name the asset, map the buyer path, then pick a mint route.";

function row(
  id: string,
  provider: string,
  planning: Record<string, unknown>,
  failed: {
    status?: string;
    lastError?: string | null;
    firstComment?: string | null;
  } = {},
) {
  return {
    id,
    projectId: "project-1",
    provider,
    text: "Caption",
    firstComment: failed.firstComment ?? null,
    media: [],
    status: failed.status ?? "DRAFT",
    lastError: failed.lastError ?? null,
    revision: 1,
    scheduledAt: new Date("2026-11-22T17:30:00Z"),
    createdAt: new Date("2026-11-19T23:41:17Z"),
    planning: {
      title: "A first launch decision",
      format: "talking_video",
      script,
      ...planning,
    },
  };
}

function db(rows: ReturnType<typeof row>[]): Prisma.TransactionClient {
  return {
    socialPost: { findMany: async () => rows },
    socialPostThreadPart: { findMany: async () => [] },
    project: { findUnique: async () => ({ websiteUrl: null }) },
    sokoBotSchedule: { findMany: async () => [] },
  } as unknown as Prisma.TransactionClient;
}

describe("the posts' thread parts and Project, read beside them", () => {
  it("give each post its own parts in order, and a post in another Project that Project's website", async () => {
    const link = (placement: string) =>
      `https://example.test/?utm_content=post_post-a_${placement}_1`;
    const findOtherProjects = vi.fn(async () => [
      { id: "project-2", websiteUrl: "https://other.test" },
    ]);
    const posts = await listMarketingStrategyPosts(
      { id: "version-1", projectId: "project-1" },
      {
        socialPost: {
          findMany: async () => [
            row("post-a", "x", { id: "e1", format: "post" }),
            {
              ...row("post-b", "instagram", { id: "e2", format: "image" }),
              projectId: "project-2",
              text: "New roast, link in bio",
            },
          ],
        },
        socialPostThreadPart: {
          findMany: async () => [
            { postId: "post-a", text: `First ${link("thread1")}` },
            { postId: "post-a", text: "Second, no link" },
          ],
        },
        project: {
          findUnique: async () => ({ websiteUrl: "https://own.test" }),
          findMany: findOtherProjects,
        },
        sokoBotSchedule: { findMany: async () => [] },
      } as unknown as Prisma.TransactionClient,
    );
    expect(posts[0]?.entry).toMatchObject({
      trackedLinks: [
        {
          url: link("thread1"),
          utmContent: "post_post-a_thread1_1",
          placement: "thread1",
        },
      ],
    });
    expect(findOtherProjects).toHaveBeenCalledOnce();
    expect(posts[1]?.entry).toMatchObject({
      trackedLinks: [
        expect.objectContaining({
          url: expect.stringMatching(/^https:\/\/other\.test/),
        }),
      ],
    });
  });
});

describe("a talking video's posts on other networks", () => {
  const rows = [
    row("post-linkedin", "linkedin", { id: "c8" }),
    row("post-tiktok", "tiktok", { id: "c8@tiktok", videoOf: "c8" }),
    row("post-youtube", "youtube", { id: "c8@youtube", videoOf: "c8" }),
  ];

  it("name the video's post, as every entry reads under its post's id", async () => {
    const posts = await listMarketingStrategyPosts(
      { id: "version-1", projectId: "project-1" },
      db(rows),
    );
    expect(posts.map((post) => post.entry.videoOf)).toEqual([
      undefined,
      "post-linkedin",
      "post-linkedin",
    ]);
  });

  it("are made with the video, so they get it too", async () => {
    const posts = await listMarketingStrategyPosts(
      { id: "version-1", projectId: "project-1" },
      db(rows),
    );
    const { made } = cmoMonthAtLevel(
      posts.map((post) => post.entry),
      "steady",
    );
    expect([...made].sort()).toEqual([
      "post-linkedin",
      "post-tiktok",
      "post-youtube",
    ]);
  });
  it("surfaces a non-empty firstComment and omits null or blank ones", async () => {
    const findMany = vi.fn(async () => [
      row(
        "post-with-comment",
        "linkedin",
        { id: "c1" },
        { firstComment: "  See plans at example.test/plans  " },
      ),
      row("post-blank-comment", "x", { id: "c2" }, { firstComment: "   " }),
      row("post-no-comment", "x", { id: "c3" }, { firstComment: null }),
    ]);
    const posts = await listMarketingStrategyPosts(
      { id: "version-1", projectId: "project-1" },
      {
        socialPost: { findMany },
        socialPostThreadPart: { findMany: async () => [] },
        project: { findUnique: async () => ({ websiteUrl: null }) },
        sokoBotSchedule: { findMany: async () => [] },
      } as unknown as Prisma.TransactionClient,
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ firstComment: true }),
      }),
    );
    expect(posts[0]?.firstComment).toBe("See plans at example.test/plans");
    expect(posts[1]).not.toHaveProperty("firstComment");
    expect(posts[2]).not.toHaveProperty("firstComment");
  });
});

describe("Alexa's review of a post", () => {
  const review = (humanReview: Record<string, unknown>) =>
    row(`post-${String(humanReview.status)}`, "linkedin", {
      id: "e1",
      format: "post",
      humanReview: {
        reviewerName: "Alexa",
        reviewedAt: "2026-12-20T10:00:00.000Z",
        ...humanReview,
      },
    });

  it("reads an approval, and a post she sent back with what she asked for", async () => {
    const posts = await listMarketingStrategyPosts(
      { id: "version-1", projectId: "project-1" },
      db([
        review({ status: "approved", edited: true }),
        review({ status: "regenerating", requestedTarget: "visual" }),
        review({ status: "regenerating" }),
      ]),
    );
    expect(posts[0]).toMatchObject({
      humanApproval: { reviewerName: "Alexa", edited: true },
    });
    expect(posts[0]).not.toHaveProperty("humanReviewRequest");
    expect(posts[1]).toMatchObject({
      humanReviewRequest: { reviewerName: "Alexa", target: "visual" },
    });
    expect(posts[1]).not.toHaveProperty("humanApproval");
    expect(posts[2]?.humanReviewRequest?.target).toBe("both");
  });
});

describe("a post that did not go out", () => {
  const spendCap =
    'X rejected the post: Request failed error: `{"detail":"Your monthly spend cap has been reached.","status":403}`';
  const duplicate =
    'X rejected the post: Request failed error: `{"detail":"You are not allowed to create a Tweet with duplicate content.","status":403}`';

  it("keeps a held draft distinct from an ordinary overdue draft", async () => {
    const [held, ordinary] = await listMarketingStrategyPosts(
      { id: "version-1", projectId: "project-1" },
      db([
        row(
          "held",
          "linkedin",
          { id: "held" },
          { lastError: "Waiting for media. This post needs all 4 slides." },
        ),
        row("ordinary", "linkedin", { id: "ordinary" }),
      ]),
    );
    expect(held?.mediaHold).toBe(true);
    expect(ordinary?.mediaHold).toBeUndefined();
  });

  it("says why in the owner's words, not the network's JSON", () => {
    expect(
      socialPostNotSent({
        status: "FAILED",
        provider: "x",
        lastError: duplicate,
      }),
    ).toBe(
      "X refused it: You are not allowed to create a Tweet with duplicate content.",
    );
    expect(
      socialPostNotSent({
        status: "FAILED",
        provider: "linkedin",
        lastError: null,
      }),
    ).toBe("LinkedIn refused it.");
    expect(
      socialPostNotSent({
        status: "FAILED",
        provider: "instagram",
        lastError: "Social connection needs reconnecting",
      }),
    ).toBe("Instagram needs reconnecting in Channels.");
    expect(
      socialPostNotSent({
        status: "MISSED",
        provider: "x",
        lastError: "Missed: found 40 minutes after the planned time",
      }),
    ).toBe("It missed its time.");
  });

  it("says a post held for a reconnect waits, and goes out after", () => {
    expect(
      socialPostNotSent({
        status: "SCHEDULED",
        provider: "x",
        lastError: connectionGoneSummary("x"),
      }),
    ).toBe(
      "X needs reconnecting in Channels. This post goes out after you reconnect.",
    );
    // The publisher's sweep of due posts on an account that needs a sign-in.
    expect(
      socialPostNotSent({
        status: "SCHEDULED",
        provider: "x",
        lastError: "Social connection needs reconnecting",
      }),
    ).toBe(
      "X needs reconnecting in Channels. This post goes out after you reconnect.",
    );
  });

  it("says a post held for the paid plan or YouTube's daily limit waits", () => {
    expect(
      socialPostNotSent({
        status: "SCHEDULED",
        provider: "x",
        lastError: "Paused until your CMO plan is paid.",
      }),
    ).toBe("Paused until your CMO plan is paid.");
    expect(
      socialPostNotSent({
        status: "SCHEDULED",
        provider: "youtube",
        lastError:
          "YouTube's daily upload limit is reached; this goes out after it resets.",
      }),
    ).toBe(
      "YouTube's daily upload limit is reached; this goes out after it resets.",
    );
  });

  it("never asks the owner to raise our app's cap", () => {
    // Paused and moved on by the publisher: it waits, in our words.
    expect(
      socialPostNotSent({
        status: "SCHEDULED",
        provider: "x",
        lastError: "X paused our posting for now. We try again every hour.",
      }),
    ).toBe("X paused our posting for now; Cuso will try again.");
    // Failed on the cap before the publisher held such posts, or after a day.
    for (const lastError of [
      spendCap,
      "X paused our posting for a day, so this post didn't go out.",
    ]) {
      const said = socialPostNotSent({
        status: "FAILED",
        provider: "x",
        lastError,
      });
      expect(said).toBe(
        "X paused our posting for a day. Ask Cuso to post it again.",
      );
      expect(said).not.toMatch(/cap/i);
    }
  });

  it("is said nowhere for a post on its way or out", () => {
    for (const status of ["DRAFT", "SCHEDULED", "PUBLISHED"] as const) {
      expect(
        socialPostNotSent({ status, provider: "x", lastError: duplicate }),
      ).toBeNull();
    }
  });

  it("reaches the calendar entry, which still reads as written", async () => {
    const [post] = await listMarketingStrategyPosts(
      { id: "version-1", projectId: "project-1" },
      db([
        row(
          "post-x",
          "x",
          { id: "e1", format: "image" },
          {
            status: "FAILED",
            lastError: spendCap,
          },
        ),
      ]),
    );
    expect(post?.entry.status).toBe("draft");
    expect(post?.entry.notSent).toBe(
      "X paused our posting for a day. Ask Cuso to post it again.",
    );
  });
});

describe("a talking video's post planned again", () => {
  const media = [
    {
      kind: "video",
      name: "old.mp4",
      size: 1,
      fileUrl: "https://blob.example/old.mp4",
      mimeType: "video/mp4",
      pathname: "drive/old.mp4",
    },
  ];

  async function plan(newScript: string) {
    const updates: {
      where: { id: string; revision?: number };
      data: Record<string, unknown>;
    }[] = [];
    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-1",
            status: "SCHEDULED",
            provider: "linkedin",
            text: "A free homepage",
            revision: 0,
            media,
            planning: {
              id: "w2",
              title: "A free homepage",
              format: "talking_video",
              script: "Entry Free costs zero euros forever.",
              presenter: "maya",
              voice: "Aria",
            },
          },
        ],
        updateMany: async (input: (typeof updates)[number]) => {
          updates.push(input);
          return { count: 1 };
        },
        createMany: async () => undefined,
      },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;
    await planMarketingStrategyPosts(tx, {
      version: { id: "version-2", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "w2",
          date: "2026-11-30",
          time: "11:00",
          channel: "linkedin",
          format: "talking_video",
          title: "A free homepage",
          status: "draft",
          script: newScript,
          presenter: "maya",
          voice: "Aria",
        } as never,
      ],
    });
    return updates[0]?.data;
  }

  it("drops a video made for other words, so Core makes the new one", async () => {
    const data = await plan("Your work already has a home in GitHub.");
    expect(data).toMatchObject({ media: [], status: "DRAFT" });
  });

  it("keeps a video whose words did not change", async () => {
    const data = await plan("Entry Free costs zero euros forever.");
    expect(data).not.toHaveProperty("media");
    expect(data).not.toHaveProperty("status");
  });
});

describe("planning feed images and video shapes", () => {
  const entry = {
    id: "v1",
    date: "2026-11-30",
    time: "11:00",
    channel: "instagram",
    format: "reel",
    title: "Roasted this morning",
    status: "draft",
    shortFormat: "voiceover",
    script: "Most coffee sits for weeks before you drink it.",
    alsoOn: ["tiktok", "instagram_feed", "x", "linkedin_wide"],
  };

  async function plan(
    versionId: string,
    existing: unknown[] = [],
    entries: unknown[] = [entry],
  ) {
    const created: Record<string, unknown>[] = [];
    const canceled: string[] = [];
    const updated: Record<string, unknown>[] = [];
    const tx = {
      socialPost: {
        findMany: async () => existing,
        updateMany: async (input: {
          where: { id: string; revision?: number };
          data: {
            status?: string;
            text?: string;
            planning?: Record<string, unknown>;
          };
        }) => {
          if (input.data.status === "CANCELED") canceled.push(input.where.id);
          else if (input.data.planning) updated.push(input.data);
          return { count: 1 };
        },
        createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
          created.push(...data);
        },
      },
      sokoBot: { findFirst: async () => ({ versionId }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;
    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: entries as never[],
    });
    return {
      created: created.map((post) => ({
        provider: post.provider,
        format: (post.planning as { format: string }).format,
        id: (post.planning as { id: string }).id,
        videoOf: (post.planning as { videoOf?: string }).videoOf,
      })),
      talking: created.map(
        (post) =>
          (post.planning as { videoOfTalking?: boolean }).videoOfTalking,
      ),
      canceled,
      updated: updated.map((row) => row.planning),
      updatedData: updated,
    };
  }

  it("takes a scheduled carousel back to draft when it becomes a video", async () => {
    const next = {
      id: "launch",
      title: "New launch",
      date: "2026-11-30",
      channel: "linkedin",
      format: "video",
      status: "draft",
    };
    const post = {
      id: "post-1",
      status: "SCHEDULED",
      revision: 2,
      text: "Caption",
      provider: "linkedin",
      planning: {
        id: next.id,
        title: next.title,
        format: "images",
        slides: ["One", "Two"],
        slideHeadlines: ["Cover", "End"],
        humanReview: {
          status: "approved",
          reviewerName: "Alexa",
          reviewedAt: "2026-11-19",
        },
      },
      media: ["one.jpg", "two.jpg"].map((name) => ({
        name,
        pathname: `drive/${name}`,
        fileUrl: `https://blob.example/${name}`,
        size: 100,
        mimeType: "image/jpeg",
        kind: "image",
      })),
    };
    const { updatedData } = await plan("cmo-v38", [post], [next]);
    expect(updatedData[0]).toMatchObject({
      status: "DRAFT",
      media: [],
      planning: { format: "video" },
    });
    for (const key of ["slides", "slideHeadlines", "humanReview"]) {
      expect(updatedData[0].planning).not.toHaveProperty(key);
    }
  });

  it("clears an unscripted video when replanning as text and keeps the approval hold", async () => {
    const next = {
      id: "launch",
      title: "Launch",
      date: "2026-11-30",
      channel: "linkedin",
      format: "post",
      status: "draft",
    };
    const existing = {
      id: "post-1",
      status: "NEEDS_APPROVAL",
      revision: 1,
      text: "Caption",
      provider: "linkedin",
      planning: {
        id: next.id,
        title: next.title,
        format: "video",
        visual: "Launch sequence",
      },
      media: [
        {
          name: "clip.mp4",
          pathname: "drive/clip.mp4",
          fileUrl: "https://blob.example/clip.mp4",
          size: 100,
          mimeType: "video/mp4",
          kind: "video",
        },
      ],
    };
    const { updatedData } = await plan("cmo-v38", [existing], [next]);
    expect(updatedData[0]).toMatchObject({
      status: "NEEDS_APPROVAL",
      media: [],
      planning: { format: "post" },
    });
    expect(updatedData[0].planning).not.toHaveProperty("visual");
  });

  it("rejects a new LinkedIn plan with more than four slides", async () => {
    await expect(
      plan(
        "cmo-v38",
        [],
        [
          {
            id: "launch",
            title: "New launch",
            date: "2026-11-30",
            channel: "linkedin",
            format: "images",
            status: "draft",
            slides: ["a", "b", "c", "d", "e"],
          },
        ],
      ),
    ).rejects.toThrow("at most 4 slides");
  });

  it("keeps lettering on partial saves and clears it when a new visual supplies none", async () => {
    const image = {
      id: "launch",
      date: "2026-12-14",
      channel: "linkedin",
      title: "Release day",
      format: "image",
      status: "draft",
    };
    const feedCopy = {
      kind: "insight",
      kicker: "Release planning",
      takeaway: "Ask the approver to confirm the date.",
      items: [],
    };
    const post = row("post", image.channel, {
      ...image,
      script: undefined,
      imageTreatment: "photo",
      visual: "The release meeting",
      feedCopy,
    });
    const save = async (patch: Record<string, unknown>) => {
      const { updated } = await plan(
        "cmo-v37",
        [post],
        [{ ...image, ...patch }],
      );
      expect(updated).toHaveLength(1);
      return updated[0];
    };
    expect(await save({ draft: "New wording" })).toMatchObject({ feedCopy });
    expect(
      await save({ imageTreatment: "photo", headline: "Who signs off?" }),
    ).toMatchObject({ feedCopy });
    expect(await save({ imageTreatment: "card" })).not.toHaveProperty(
      "feedCopy",
    );
    const replacement = { imageTreatment: "photo", visual: "The launch party" };
    expect(await save(replacement)).not.toHaveProperty("feedCopy");
    const next = { ...feedCopy, kicker: "After launch" };
    expect(await save({ ...replacement, feedCopy: next })).toMatchObject({
      feedCopy: next,
    });
  });

  it("marks each shape's post with its video's kind: a short's is no talking video", async () => {
    const { talking } = await plan("flagged");
    // v1, v1@tiktok (same shape), then the three shaped copies.
    expect(talking).toEqual([undefined, undefined, false, false, false]);
  });

  it("keeps an X video's shape when Cuso reads the calendar and saves that piece", async () => {
    const xCopy = {
      id: "3f2a9c1e-6d4b-4c8e-9a71-2b5d0e8f4c13",
      projectId: "project-1",
      status: "DRAFT",
      provider: "x",
      text: "",
      media: [],
      lastError: null,
      revision: 1,
      scheduledAt: new Date("2026-11-30T11:00:00Z"),
      createdAt: new Date("2026-11-20T09:00:00Z"),
      planning: {
        id: "v1@x",
        title: "Roasted this morning",
        format: "video",
        videoOf: "v1",
        videoOfTalking: false,
      },
    };
    const read = {
      socialPost: { findMany: async () => [xCopy] },
      socialPostThreadPart: { findMany: async () => [] },
      project: { findUnique: async () => ({ websiteUrl: null }) },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;
    const [calendar] = await listMarketingStrategyPosts(
      { id: "version-1", projectId: "project-1" },
      read,
    );
    // The calendar names the copy by its Social post, not its plan id.
    expect(calendar?.entry.id).toBe(xCopy.id);

    const sent = parseCmoStrategySave({
      part: "pieces",
      strategy: {
        calendar: [{ ...calendar?.entry, draft: "Beans, roasted at six." }],
      },
    });
    const { updated } = await plan("flagged", [xCopy], sent.calendar);
    expect(updated[0]).toMatchObject({
      id: "v1@x",
      format: "video",
      videoOf: "v1",
    });
  });

  it("maps a shape sent for a post that is not that shape's copy", async () => {
    const reel = {
      id: "post-reel",
      status: "DRAFT",
      provider: "youtube",
      text: "Roasted",
      media: [],
      planning: { id: "v2", title: "Roasted", format: "short" },
    };
    const { updated } = await plan(
      "flagged",
      [reel],
      [
        {
          id: "post-reel",
          date: "2026-11-30",
          channel: "youtube",
          format: "video",
          title: "Roasted",
          status: "draft",
        },
      ],
    );
    expect(updated[0]).toMatchObject({ id: "v2", format: "short" });
  });

  it("refuses a new X video with no video behind it, as a plan save does", async () => {
    const lone = {
      id: "x-new",
      date: "2026-11-30",
      channel: "x",
      format: "video",
      title: "Roasted",
      status: "draft",
      draft: "Beans, roasted at six.",
    };
    await expect(plan("flagged", [], [lone])).rejects.toThrow(/alsoOn/);
    // Nothing was made for it.
    const { created } = await plan(
      "flagged",
      [],
      [{ ...lone, format: "post" }],
    );
    expect(created.map((post) => post.format)).toEqual(["post"]);
  });

  it("keeps a shape's format when the month writes its post", async () => {
    const copy = {
      id: "post-feed",
      status: "DRAFT",
      provider: "instagram",
      text: "Roasted this morning",
      media: [],
      planning: {
        id: "v1@instagram_feed",
        title: "Roasted this morning",
        format: "feed_video",
        videoOf: "v1",
        videoOfTalking: false,
      },
    };
    const { updated } = await plan(
      "flagged",
      [copy],
      [
        {
          id: "v1@instagram_feed",
          date: "2026-11-30",
          channel: "instagram",
          // What a save that mapped the format away would send.
          format: "reel",
          title: "Roasted this morning",
          status: "draft",
          draft: "Fresh beans, this morning.",
        },
      ],
    );
    expect(updated[0]).toMatchObject({
      id: "v1@instagram_feed",
      format: "feed_video",
      videoOf: "v1",
      videoOfTalking: false,
    });
  });

  it("is posted on each target as its own post, for a version that opts in", async () => {
    const { created } = await plan("flagged");
    expect(created).toEqual([
      { provider: "instagram", format: "reel", id: "v1", videoOf: undefined },
      { provider: "tiktok", format: "video", id: "v1@tiktok", videoOf: "v1" },
      {
        provider: "instagram",
        format: "feed_video",
        id: "v1@instagram_feed",
        videoOf: "v1",
      },
      { provider: "x", format: "video", id: "v1@x", videoOf: "v1" },
      {
        provider: "linkedin",
        format: "wide_video",
        id: "v1@linkedin_wide",
        videoOf: "v1",
      },
    ]);
  });

  it("is left out for every other version, which keeps its copies as before", async () => {
    const { created } = await plan("cmo-v24");
    expect(created.map((post) => post.id)).toEqual(["v1", "v1@tiktok"]);
  });

  it("cancels only the shape taken off the list, not the Reel on the same network", async () => {
    const post = (id: string, provider: string, planningId: string) => ({
      id,
      status: "DRAFT",
      provider,
      text: "Roasted this morning",
      revision: 0,
      media: [],
      planning: {
        id: planningId,
        title: "Roasted this morning",
        format: "feed_video",
        videoOf: "v1",
      },
    });
    const { canceled } = await plan("flagged", [
      post("post-feed", "instagram", "v1@instagram_feed"),
      post("post-old", "instagram", "v1@facebook_feed"),
    ]);
    expect(canceled).toEqual(["post-old"]);
  });

  it("preserves an explicit copy caption when the source video and its copy are saved together", async () => {
    const existingSource = {
      id: "post-ig",
      status: "DRAFT",
      provider: "instagram",
      text: "Old source brief",
      revision: 0,
      media: [],
      planning: {
        id: "v1",
        title: "Roasted this morning",
        format: "reel",
        brief: "Old source brief",
        alsoOn: ["tiktok"],
      },
    };
    const existingCopy = {
      id: "post-tt",
      status: "DRAFT",
      provider: "tiktok",
      text: "Old source brief",
      revision: 0,
      media: [],
      planning: {
        id: "v1@tiktok",
        title: "Roasted this morning",
        format: "video",
        brief: "Old source brief",
        videoOf: "v1",
      },
    };
    const { updatedData } = await plan(
      "cmo-v24",
      [existingSource, existingCopy],
      [
        {
          ...entry,
          id: "post-ig",
          brief: "Fresh source brief",
          alsoOn: ["tiktok"],
        },
        {
          ...entry,
          id: "post-tt",
          channel: "tiktok",
          format: "video",
          alsoOn: undefined,
          draft: "Explicit TikTok caption for the copy",
        },
      ],
    );
    expect(updatedData).toHaveLength(2);
    const copyWrite = updatedData.find(
      (row) =>
        (row.planning as { videoOf?: string } | undefined)?.videoOf === "v1",
    );
    expect(copyWrite).toMatchObject({
      text: "Explicit TikTok caption for the copy",
      planning: expect.objectContaining({
        id: "v1@tiktok",
        videoOf: "v1",
        script: entry.script,
        textAuthored: true,
      }),
    });
  });

  it("refuses a target in alsoOn unless the version opts in", () => {
    expect(cmoAlsoOnProblem(entry, false)).toContain(
      "cannot also go out on instagram_feed, x, linkedin_wide",
    );
    expect(cmoAlsoOnProblem(entry, true)).toBeNull();
  });
});

describe("planMarketingStrategyPosts concurrent caption protection", () => {
  it("re-reads on revision conflict and preserves a concurrently saved owner caption", async () => {
    const calls: {
      where: { id: string; revision?: number };
      data: Record<string, unknown>;
    }[] = [];
    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-race",
            status: "DRAFT",
            provider: "linkedin",
            text: "Old brief placeholder",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "entry-race",
              title: "Launch note",
              format: "post",
              brief: "Old brief placeholder",
            },
          },
        ],
        updateMany: async (input: (typeof calls)[number]) => {
          calls.push(input);
          return { count: input.where.revision === 0 ? 0 : 1 };
        },
        findUnique: async () => ({
          id: "post-race",
          marketingStrategyId: "version-1",
          status: "DRAFT",
          provider: "linkedin",
          text: "Owner saved final caption",
          revision: 1,
          socialConnectionId: null,
          socialConnection: null,
          media: [],
          planning: {
            id: "entry-race",
            title: "Launch note",
            format: "post",
            brief: "Old brief placeholder",
            textAuthored: true,
          },
        }),
        createMany: async () => undefined,
      },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "entry-race",
          date: "2026-11-30",
          time: "11:00",
          channel: "linkedin",
          format: "post",
          title: "Launch note",
          brief: "Updated planning brief",
          status: "idea",
        } as never,
      ],
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.where).toEqual({
      id: "post-race",
      marketingStrategyId: "version-1",
      revision: 0,
    });
    expect(calls[1]?.where).toEqual({
      id: "post-race",
      marketingStrategyId: "version-1",
      revision: 1,
    });
    expect(calls[1]?.data).not.toHaveProperty("text");
    expect(calls[1]?.data.planning).toMatchObject({
      brief: "Updated planning brief",
      textAuthored: true,
    });
  });

  it("preserves a newer edit to an already-authored caption on retry", async () => {
    const calls: {
      where: { id: string; marketingStrategyId?: string; revision?: number };
      data: Record<string, unknown>;
    }[] = [];
    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-authored",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "linkedin",
            text: "Caption A",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "entry-authored",
              title: "Launch note",
              format: "post",
              brief: "Original brief",
              textAuthored: true,
            },
          },
        ],
        updateMany: async (input: (typeof calls)[number]) => {
          calls.push(input);
          return { count: input.where.revision === 0 ? 0 : 1 };
        },
        findUnique: async () => ({
          id: "post-authored",
          marketingStrategyId: "version-1",
          status: "DRAFT",
          provider: "linkedin",
          text: "Caption B",
          revision: 1,
          socialConnectionId: null,
          socialConnection: null,
          media: [],
          planning: {
            id: "entry-authored",
            title: "Launch note",
            format: "post",
            brief: "Original brief",
            textAuthored: true,
          },
        }),
        createMany: async () => undefined,
      },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "entry-authored",
          date: "2026-11-30",
          time: "11:00",
          channel: "linkedin",
          format: "post",
          title: "Launch note",
          brief: "Updated brief",
          draft: "Caption A",
          status: "draft",
        } as never,
      ],
    });

    expect(calls).toHaveLength(2);
    expect(calls[1]?.where).toEqual({
      id: "post-authored",
      marketingStrategyId: "version-1",
      revision: 1,
    });
    expect(calls[1]?.data).not.toHaveProperty("text");
    expect(calls[1]?.data.planning).toMatchObject({
      brief: "Updated brief",
      textAuthored: true,
    });
  });

  it("stops without writing when a post moved to a replacement strategy before write", async () => {
    const calls: {
      where: { id: string; marketingStrategyId?: string; revision?: number };
      data: Record<string, unknown>;
    }[] = [];
    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-transferred",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "linkedin",
            text: "Old brief",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "entry-transferred",
              title: "Launch note",
              format: "post",
              brief: "Old brief",
            },
          },
        ],
        updateMany: async (input: (typeof calls)[number]) => {
          calls.push(input);
          return { count: 0 };
        },
        findUnique: async () => ({
          id: "post-transferred",
          marketingStrategyId: "version-2",
          status: "DRAFT",
          provider: "linkedin",
          text: "Replacement version caption",
          revision: 1,
          socialConnectionId: null,
          socialConnection: null,
          media: [],
          planning: {
            id: "entry-transferred",
            title: "Launch note",
            format: "post",
            brief: "Replacement version brief",
          },
        }),
        createMany: async () => undefined,
      },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "entry-transferred",
          date: "2026-11-30",
          time: "11:00",
          channel: "linkedin",
          format: "post",
          title: "Launch note",
          brief: "Stale v1 brief",
          status: "idea",
        } as never,
      ],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.where).toEqual({
      id: "post-transferred",
      marketingStrategyId: "version-1",
      revision: 0,
    });
  });

  it("retries video-copy cancellation on revision conflict and throws conflict if contention persists", async () => {
    const cancelRevisions: number[] = [];
    const makeTx = (succeedAtRevision: number | null) =>
      ({
        socialPost: {
          findMany: async () => [
            {
              id: "post-parent",
              marketingStrategyId: "version-1",
              status: "DRAFT",
              provider: "instagram",
              text: "Video brief",
              revision: 0,
              socialConnectionId: null,
              socialConnection: null,
              media: [],
              planning: {
                id: "vid-1",
                title: "Video",
                format: "reel",
                brief: "Video brief",
                alsoOn: ["tiktok"],
              },
            },
            {
              id: "post-copy",
              marketingStrategyId: "version-1",
              status: "SCHEDULED",
              provider: "tiktok",
              text: "Scheduled TikTok copy",
              revision: 0,
              socialConnectionId: null,
              socialConnection: null,
              media: [],
              planning: {
                id: "vid-1@tiktok",
                title: "Video",
                format: "video",
                videoOf: "vid-1",
              },
            },
          ],
          updateMany: async (input: {
            where: {
              id: string;
              marketingStrategyId?: string;
              revision?: number;
            };
          }) => {
            if (input.where.id === "post-copy") {
              cancelRevisions.push(input.where.revision ?? -1);
              return {
                count:
                  succeedAtRevision !== null &&
                  input.where.revision === succeedAtRevision
                    ? 1
                    : 0,
              };
            }
            return { count: 1 };
          },
          findUnique: async () => ({
            id: "post-copy",
            marketingStrategyId: "version-1",
            status: "SCHEDULED",
            provider: "tiktok",
            text: "Concurrently edited copy",
            revision: cancelRevisions.length,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "vid-1@tiktok",
              title: "Video",
              format: "video",
              videoOf: "vid-1",
            },
          }),
          createMany: async () => undefined,
        },
        projectSocialConnection: { findMany: async () => [] },
        sokoBotSchedule: { findMany: async () => [] },
      }) as unknown as Prisma.TransactionClient;

    const parentWithoutAlsoOn = {
      id: "vid-1",
      date: "2026-11-30",
      time: "11:00",
      channel: "instagram",
      format: "reel",
      title: "Video",
      brief: "Video brief",
      alsoOn: [],
      status: "idea",
    } as never;

    await planMarketingStrategyPosts(makeTx(1), {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [parentWithoutAlsoOn],
    });
    expect(cancelRevisions).toEqual([0, 1]);

    cancelRevisions.length = 0;
    await expect(
      planMarketingStrategyPosts(makeTx(null), {
        version: { id: "version-1", projectId: "project-1" },
        workspaceId: "workspace-1",
        creator: { userId: "user-1" },
        entries: [parentWithoutAlsoOn],
      }),
    ).rejects.toThrow(/changed concurrently/i);
    expect(cancelRevisions).toEqual([0, 1, 2]);
  });

  it("creates distinct TikTok copies for two 62-char videos sharing a 57-char prefix and keeps legacy copies matched", async () => {
    const prefix = "a".repeat(57);
    const idA = `${prefix}alpha`;
    const idB = `${prefix}bravo`;
    const created: {
      provider: string;
      planning: { id: string; videoOf?: string; format: string };
    }[] = [];
    const tx = {
      socialPost: {
        findMany: async () => [],
        updateMany: async () => ({ count: 1 }),
        createMany: async ({
          data,
        }: {
          data: {
            provider: string;
            planning: { id: string; videoOf?: string; format: string };
          }[];
        }) => {
          created.push(...data);
        },
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    const makeVideo = (id: string) =>
      ({
        id,
        date: "2026-11-30",
        time: "11:00",
        channel: "instagram",
        format: "reel",
        title: `Video ${id.slice(-5)}`,
        brief: `Brief ${id.slice(-5)}`,
        alsoOn: ["tiktok"],
        status: "idea",
      }) as never;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [makeVideo(idA), makeVideo(idB)],
    });

    const ttCopies = created.filter((row) => row.provider === "tiktok");
    expect(ttCopies).toHaveLength(2);
    expect(ttCopies.map((row) => row.planning.videoOf)).toEqual([idA, idB]);
    expect(ttCopies[0]?.planning.id).not.toBe(ttCopies[1]?.planning.id);
    expect(ttCopies[0]?.planning.id.length).toBeLessThanOrEqual(64);
    expect(ttCopies[1]?.planning.id.length).toBeLessThanOrEqual(64);

    // Existing legacy truncated copy stays matched in place (not duplicated or canceled).
    const updatedIds: string[] = [];
    const createdSecond: unknown[] = [];
    const legacyTx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-a",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "instagram",
            text: "Brief alpha",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: idA,
              title: "Video alpha",
              format: "reel",
              brief: "Brief alpha",
              alsoOn: ["tiktok"],
            },
          },
          {
            id: "post-a-legacy-tt",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "tiktok",
            text: "Legacy caption",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: `${prefix}@tiktok`,
              title: "Video alpha",
              format: "video",
              videoOf: idA,
            },
          },
        ],
        updateMany: async (input: {
          where: { id: string };
          data: { status?: string; planning?: { id?: string } };
        }) => {
          expect(input.data.status).not.toBe("CANCELED");
          updatedIds.push(`${input.where.id}:${input.data.planning?.id ?? ""}`);
          return { count: 1 };
        },
        createMany: async ({ data }: { data: unknown[] }) => {
          createdSecond.push(...data);
        },
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(legacyTx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [makeVideo(idA)],
    });

    expect(createdSecond).toHaveLength(0);
    expect(updatedIds).toContain(`post-a-legacy-tt:${prefix}@tiktok`);
  });

  it("persists textAuthored: false when a scheduled unwritten draft receives a new brief", async () => {
    const writes: Record<string, unknown>[] = [];
    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-sched",
            marketingStrategyId: "version-1",
            status: "SCHEDULED",
            provider: "linkedin",
            text: "Old planning brief",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "entry-sched",
              title: "Launch note",
              format: "post",
              brief: "Old planning brief",
            },
          },
        ],
        updateMany: async (input: { data: Record<string, unknown> }) => {
          writes.push(input.data);
          return { count: 1 };
        },
        createMany: async () => undefined,
      },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "entry-sched",
          date: "2026-11-30",
          time: "11:00",
          channel: "linkedin",
          format: "post",
          title: "Launch note",
          brief: "New planning brief",
          status: "scheduled",
        } as never,
      ],
    });

    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toHaveProperty("text");
    expect(writes[0]?.planning).toMatchObject({
      brief: "New planning brief",
      textAuthored: false,
    });
  });

  it("merges a brand-new parent video and its explicit TikTok copy without videoOf in both source-first and copy-first order", async () => {
    const runOrder = async (entries: unknown[]) => {
      const created: {
        provider: string;
        text: string;
        planning: { id: string; videoOf?: string; textAuthored?: boolean };
      }[] = [];
      const tx = {
        socialPost: {
          findMany: async () => [],
          updateMany: async () => ({ count: 1 }),
          createMany: async ({
            data,
          }: {
            data: {
              provider: string;
              text: string;
              planning: {
                id: string;
                videoOf?: string;
                textAuthored?: boolean;
              };
            }[];
          }) => {
            created.push(...data);
          },
        },
        sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
        projectSocialConnection: { findMany: async () => [] },
        sokoBotSchedule: { findMany: async () => [] },
      } as unknown as Prisma.TransactionClient;

      await planMarketingStrategyPosts(tx, {
        version: { id: "version-1", projectId: "project-1" },
        workspaceId: "workspace-1",
        creator: { userId: "user-1" },
        entries: entries as never[],
      });
      return created;
    };

    const source = {
      id: "vid-first",
      date: "2026-11-30",
      time: "11:00",
      channel: "instagram",
      format: "reel",
      title: "Launch Reel",
      brief: "Parent video planning brief",
      alsoOn: ["tiktok"],
      status: "idea",
    };
    const explicitCopy = {
      id: "vid-first@tiktok",
      date: "2026-11-30",
      time: "11:00",
      channel: "tiktok",
      format: "video",
      title: "Launch Reel",
      draft: "Authored TikTok caption",
      status: "draft",
    };

    for (const batch of [
      [source, explicitCopy],
      [explicitCopy, source],
    ]) {
      const created = await runOrder(batch);
      expect(created).toHaveLength(2);
      const tiktokRows = created.filter((row) => row.provider === "tiktok");
      expect(tiktokRows).toHaveLength(1);
      expect(tiktokRows[0]).toMatchObject({
        provider: "tiktok",
        text: "Authored TikTok caption",
        planning: expect.objectContaining({
          id: "vid-first@tiktok",
          videoOf: "vid-first",
          textAuthored: true,
        }),
      });
    }
  });

  it("aborts draft inserts when a reread sees a replaced strategy or approval was lost", async () => {
    const createCalls: unknown[] = [];
    const replacedTx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-transferred",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "linkedin",
            text: "Old brief",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "entry-transferred",
              title: "Launch note",
              format: "post",
              brief: "Old brief",
            },
          },
        ],
        updateMany: async () => ({ count: 0 }),
        findUnique: async () => ({
          id: "post-transferred",
          marketingStrategyId: "version-2",
          status: "DRAFT",
          provider: "linkedin",
          text: "Replacement version caption",
          revision: 1,
          socialConnectionId: null,
          socialConnection: null,
          media: [],
          planning: {
            id: "entry-transferred",
            title: "Launch note",
            format: "post",
            brief: "Replacement version brief",
          },
        }),
        createMany: async (input: unknown) => {
          createCalls.push(input);
        },
      },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(replacedTx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "entry-transferred",
          date: "2026-11-30",
          time: "11:00",
          channel: "linkedin",
          format: "post",
          title: "Launch note",
          brief: "Stale v1 brief",
          status: "idea",
        } as never,
        {
          id: "entry-brand-new",
          date: "2026-12-01",
          time: "11:00",
          channel: "linkedin",
          format: "post",
          title: "New piece",
          brief: "Should never insert on superseded v1",
          status: "idea",
        } as never,
      ],
    });
    expect(createCalls).toHaveLength(0);

    // Also skips inserts on a new-only batch when approval is lost between read and insert.
    let approvalChecks = 0;
    const unapprovedTx = {
      marketingStrategy: {
        findFirst: async () => {
          approvalChecks += 1;
          return approvalChecks === 1 ? { id: "version-1" } : null;
        },
      },
      socialPost: {
        findMany: async () => [],
        updateMany: async () => ({ count: 1 }),
        createMany: async (input: unknown) => {
          createCalls.push(input);
        },
      },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(unapprovedTx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "entry-new-only",
          date: "2026-12-02",
          time: "11:00",
          channel: "linkedin",
          format: "post",
          title: "New only",
          brief: "Must not insert when unapproved",
          status: "idea",
        } as never,
      ],
    });
    expect(createCalls).toHaveLength(0);

    // And skips immediately when another strategy is already approved.
    const supersededTx = {
      marketingStrategy: { findFirst: async () => ({ id: "version-2" }) },
      socialPost: {
        findMany: async () => [],
        updateMany: async () => ({ count: 1 }),
        createMany: async (input: unknown) => {
          createCalls.push(input);
        },
      },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(supersededTx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "entry-superseded",
          date: "2026-12-02",
          time: "11:00",
          channel: "linkedin",
          format: "post",
          title: "Superseded",
          brief: "Must not insert on superseded version",
          status: "idea",
        } as never,
      ],
    });
    expect(createCalls).toHaveLength(0);
  });

  it("keeps truncated videoCopyId prefixes surrogate-safe when an emoji straddles the cut boundary", async () => {
    const emojiParentId = `${"a".repeat(47)}🚀${"b".repeat(13)}`;
    const created: { provider: string; planning: { id: string } }[] = [];
    const tx = {
      socialPost: {
        findMany: async () => [],
        updateMany: async () => ({ count: 1 }),
        createMany: async ({
          data,
        }: {
          data: { provider: string; planning: { id: string } }[];
        }) => {
          created.push(...data);
        },
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: emojiParentId,
          date: "2026-11-30",
          time: "11:00",
          channel: "instagram",
          format: "reel",
          title: "Emoji reel",
          brief: "Brief",
          alsoOn: ["tiktok"],
          status: "idea",
        } as never,
      ],
    });

    const ttCopy = created.find((row) => row.provider === "tiktok");
    expect(ttCopy).toBeDefined();
    const copyId = ttCopy!.planning.id;
    expect(copyId.length).toBeLessThanOrEqual(64);
    expect(copyId.isWellFormed()).toBe(true);
  });

  it("reserves canonical copy IDs before matching legacy aliases across short and extended-prefix videos in either order", async () => {
    const shortId = "s".repeat(57);
    const longId = `${shortId}extra`;
    const shortVideo = {
      id: shortId,
      date: "2026-11-30",
      time: "11:00",
      channel: "instagram",
      format: "reel",
      title: "Short parent",
      brief: "Short parent placeholder brief",
      alsoOn: ["tiktok"],
      status: "idea",
    };
    const longVideo = {
      id: longId,
      date: "2026-11-30",
      time: "11:00",
      channel: "instagram",
      format: "reel",
      title: "Long parent",
      brief: "Long parent placeholder brief",
      alsoOn: ["tiktok"],
      status: "idea",
    };
    const explicitForShort = {
      id: `${shortId}@tiktok`,
      date: "2026-11-30",
      time: "11:00",
      channel: "tiktok",
      format: "video",
      title: "Short parent",
      draft: "Authored caption strictly for the 57-char video",
      status: "draft",
    };

    for (const batch of [
      [longVideo, shortVideo, explicitForShort],
      [shortVideo, longVideo, explicitForShort],
      [explicitForShort, longVideo, shortVideo],
    ]) {
      const created: {
        provider: string;
        text: string;
        planning: { id: string; videoOf?: string; textAuthored?: boolean };
      }[] = [];
      const tx = {
        socialPost: {
          findMany: async () => [],
          updateMany: async () => ({ count: 1 }),
          createMany: async ({
            data,
          }: {
            data: {
              provider: string;
              text: string;
              planning: {
                id: string;
                videoOf?: string;
                textAuthored?: boolean;
              };
            }[];
          }) => {
            created.push(...data);
          },
        },
        sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
        projectSocialConnection: { findMany: async () => [] },
        sokoBotSchedule: { findMany: async () => [] },
      } as unknown as Prisma.TransactionClient;

      await planMarketingStrategyPosts(tx, {
        version: { id: "version-1", projectId: "project-1" },
        workspaceId: "workspace-1",
        creator: { userId: "user-1" },
        entries: batch as never[],
      });

      const ttRows = created.filter((row) => row.provider === "tiktok");
      expect(ttRows).toHaveLength(2);
      const shortCopy = ttRows.find((row) => row.planning.videoOf === shortId);
      const longCopy = ttRows.find((row) => row.planning.videoOf === longId);
      expect(shortCopy).toMatchObject({
        text: "Authored caption strictly for the 57-char video",
        planning: expect.objectContaining({
          id: `${shortId}@tiktok`,
          videoOf: shortId,
          textAuthored: true,
        }),
      });
      expect(longCopy).toMatchObject({
        text: "Long parent placeholder brief",
        planning: expect.objectContaining({
          videoOf: longId,
        }),
      });
      expect(longCopy?.planning.id).not.toBe(`${shortId}@tiktok`);
      expect(longCopy?.planning.textAuthored).toBeUndefined();
    }
  });

  it("refuses to assign an ambiguous legacy alias without videoOf when two long parents share its prefix", async () => {
    const prefix = "p".repeat(57);
    const longA = `${prefix}alpha`;
    const longB = `${prefix}bravo`;
    const created: {
      provider: string;
      text: string;
      planning: { id: string; videoOf?: string; textAuthored?: boolean };
    }[] = [];
    const tx = {
      socialPost: {
        findMany: async () => [],
        updateMany: async () => ({ count: 1 }),
        createMany: async ({
          data,
        }: {
          data: {
            provider: string;
            text: string;
            planning: {
              id: string;
              videoOf?: string;
              textAuthored?: boolean;
            };
          }[];
        }) => {
          created.push(...data);
        },
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: longA,
          date: "2026-11-30",
          time: "11:00",
          channel: "instagram",
          format: "reel",
          title: "Video A",
          brief: "Brief A",
          alsoOn: ["tiktok"],
          status: "idea",
        },
        {
          id: longB,
          date: "2026-11-30",
          time: "11:00",
          channel: "instagram",
          format: "reel",
          title: "Video B",
          brief: "Brief B",
          alsoOn: ["tiktok"],
          status: "idea",
        },
        {
          id: `${prefix}@tiktok`,
          date: "2026-11-30",
          time: "11:00",
          channel: "tiktok",
          format: "video",
          title: "Ambiguous",
          draft: "Ambiguous legacy caption",
          status: "draft",
        },
      ] as never[],
    });

    const linkedA = created.find((row) => row.planning.videoOf === longA);
    const linkedB = created.find((row) => row.planning.videoOf === longB);
    expect(linkedA?.text).toBe("Brief A");
    expect(linkedB?.text).toBe("Brief B");
  });

  it("keeps a stored historical copy's caption intact when a new video's canonical copy ID matches the historical truncated ID", async () => {
    const shortId = "h".repeat(57);
    const longId = `${shortId}older`;
    const updatedWrites: {
      id: string;
      text?: string;
      planning?: { id?: string; videoOf?: string; textAuthored?: boolean };
    }[] = [];
    const created: {
      provider: string;
      text: string;
      planning: { id: string; videoOf?: string; textAuthored?: boolean };
    }[] = [];

    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-long-parent",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "instagram",
            text: "Older parent brief",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: longId,
              title: "Older parent",
              format: "reel",
              brief: "Older parent brief",
              alsoOn: ["tiktok"],
            },
          },
          {
            id: "post-old-tt",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "tiktok",
            text: "Older video authored caption",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: `${shortId}@tiktok`,
              title: "Older parent",
              format: "video",
              brief: "Older parent brief",
              videoOf: longId,
              textAuthored: true,
            },
          },
        ],
        updateMany: async (input: {
          where: { id: string };
          data: {
            text?: string;
            planning?: {
              id?: string;
              videoOf?: string;
              textAuthored?: boolean;
            };
          };
        }) => {
          updatedWrites.push({ id: input.where.id, ...input.data });
          return { count: 1 };
        },
        createMany: async ({
          data,
        }: {
          data: {
            provider: string;
            text: string;
            planning: { id: string; videoOf?: string; textAuthored?: boolean };
          }[];
        }) => {
          created.push(...data);
        },
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: longId,
          date: "2026-11-30",
          time: "11:00",
          channel: "instagram",
          format: "reel",
          title: "Older parent",
          brief: "Older parent brief",
          alsoOn: ["tiktok"],
          status: "idea",
        },
        {
          id: shortId,
          date: "2026-12-01",
          time: "11:00",
          channel: "instagram",
          format: "reel",
          title: "New short parent",
          brief: "New short parent brief",
          alsoOn: ["tiktok"],
          status: "idea",
        },
        {
          id: `${shortId}@tiktok`,
          date: "2026-12-01",
          time: "11:00",
          channel: "tiktok",
          format: "video",
          title: "New short parent",
          draft: "Authored caption for new 57-char video",
          status: "draft",
        },
      ] as never[],
    });

    const oldCopyWrite = updatedWrites.find((row) => row.id === "post-old-tt");
    expect(oldCopyWrite).toBeDefined();
    expect(oldCopyWrite?.text).toBeUndefined();
    expect(oldCopyWrite?.planning).toMatchObject({
      id: `${shortId}@tiktok`,
      videoOf: longId,
      textAuthored: true,
    });

    const newTikTokDrafts = created.filter((row) => row.provider === "tiktok");
    expect(newTikTokDrafts).toHaveLength(1);
    expect(newTikTokDrafts[0]).toMatchObject({
      text: "Authored caption for new 57-char video",
      planning: expect.objectContaining({
        id: `${shortId}@tiktok`,
        videoOf: shortId,
        textAuthored: true,
      }),
    });
  });

  it("updates an existing hashed TikTok copy in place when addressed by its unique legacy alias without creating a duplicate", async () => {
    const prefix = "u".repeat(57);
    const longId = `${prefix}only1`;
    const hashedId = `${"u".repeat(48)}-12345678@tiktok`;

    const run = async (includeParent: boolean) => {
      const updatedWrites: {
        id: string;
        text?: string;
        planning?: { id?: string; videoOf?: string; textAuthored?: boolean };
      }[] = [];
      const created: unknown[] = [];

      const tx = {
        socialPost: {
          findMany: async () => [
            {
              id: "post-long-only",
              marketingStrategyId: "version-1",
              status: "DRAFT",
              provider: "instagram",
              text: "Long parent brief",
              revision: 0,
              socialConnectionId: null,
              socialConnection: null,
              media: [],
              planning: {
                id: longId,
                title: "Long parent",
                format: "reel",
                brief: "Long parent brief",
                alsoOn: ["tiktok"],
              },
            },
            {
              id: "post-hashed-tt",
              marketingStrategyId: "version-1",
              status: "DRAFT",
              provider: "tiktok",
              text: "Long parent brief",
              revision: 0,
              socialConnectionId: null,
              socialConnection: null,
              media: [],
              planning: {
                id: hashedId,
                title: "Long parent",
                format: "video",
                brief: "Long parent brief",
                videoOf: longId,
              },
            },
          ],
          updateMany: async (input: {
            where: { id: string };
            data: {
              text?: string;
              planning?: {
                id?: string;
                videoOf?: string;
                textAuthored?: boolean;
              };
            };
          }) => {
            updatedWrites.push({ id: input.where.id, ...input.data });
            return { count: 1 };
          },
          createMany: async ({ data }: { data: unknown[] }) => {
            created.push(...data);
          },
        },
        sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
        projectSocialConnection: { findMany: async () => [] },
        sokoBotSchedule: { findMany: async () => [] },
      } as unknown as Prisma.TransactionClient;

      const entries = [
        ...(includeParent
          ? [
              {
                id: longId,
                date: "2026-11-30",
                time: "11:00",
                channel: "instagram",
                format: "reel",
                title: "Long parent",
                brief: "Long parent brief",
                alsoOn: ["tiktok"],
                status: "idea",
              },
            ]
          : []),
        {
          id: `${prefix}@tiktok`,
          date: "2026-11-30",
          time: "11:00",
          channel: "tiktok",
          format: "video",
          title: "Long parent",
          draft: "Updated via unique legacy alias",
          status: "draft",
        },
      ];

      await planMarketingStrategyPosts(tx, {
        version: { id: "version-1", projectId: "project-1" },
        workspaceId: "workspace-1",
        creator: { userId: "user-1" },
        entries: entries as never[],
      });

      expect(created).toHaveLength(0);
      const copyWrite = updatedWrites.find(
        (row) => row.id === "post-hashed-tt",
      );
      expect(copyWrite).toMatchObject({
        id: "post-hashed-tt",
        text: "Updated via unique legacy alias",
        planning: expect.objectContaining({
          id: hashedId,
          videoOf: longId,
          textAuthored: true,
        }),
      });
    };

    await run(true);
    await run(false);
  });

  it("drops an explicit planning-ID copy entry when its parent removes that alsoOn destination in the same batch", async () => {
    const updatedWrites: {
      id: string;
      status?: string;
      text?: string;
    }[] = [];
    const created: unknown[] = [];

    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-reel",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "instagram",
            text: "Launch reel brief",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "launch",
              title: "Launch reel",
              format: "reel",
              brief: "Launch reel brief",
              alsoOn: ["tiktok"],
            },
          },
          {
            id: "post-tt",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "tiktok",
            text: "Launch reel brief",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "launch@tiktok",
              title: "Launch reel",
              format: "video",
              brief: "Launch reel brief",
              videoOf: "launch",
            },
          },
        ],
        updateMany: async (input: {
          where: { id: string };
          data: { status?: string; text?: string };
        }) => {
          updatedWrites.push({ id: input.where.id, ...input.data });
          return { count: 1 };
        },
        createMany: async ({ data }: { data: unknown[] }) => {
          created.push(...data);
        },
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "launch",
          date: "2026-11-30",
          time: "11:00",
          channel: "instagram",
          format: "reel",
          title: "Launch reel",
          brief: "Launch reel brief",
          alsoOn: [],
          status: "idea",
        },
        {
          id: "launch@tiktok",
          date: "2026-11-30",
          time: "11:00",
          channel: "tiktok",
          format: "video",
          title: "Launch reel",
          draft: "Dropped caption that must not create an unlinked draft",
          status: "draft",
        },
      ] as never[],
    });

    expect(created).toHaveLength(0);
    expect(
      updatedWrites.find(
        (row) => row.id === "post-tt" && row.status === "CANCELED",
      ),
    ).toBeDefined();
    expect(updatedWrites.filter((row) => row.id === "post-tt")).toHaveLength(1);
  });

  it("updates a restored active TikTok copy in place when a historical CANCELED copy shares its canonical ID, with or without the parent in the batch", async () => {
    const run = async (includeParent: boolean, canceledLast: boolean) => {
      const updatedWrites: {
        id: string;
        status?: string;
        text?: string;
        planning?: { id?: string; videoOf?: string; textAuthored?: boolean };
      }[] = [];
      const created: unknown[] = [];

      const canceledCopy = {
        id: "post-tt-old",
        marketingStrategyId: "version-1",
        status: "CANCELED",
        provider: "tiktok",
        text: "Old brief",
        revision: 1,
        socialConnectionId: null,
        socialConnection: null,
        media: [],
        planning: {
          id: "launch@tiktok",
          title: "Launch reel",
          format: "video",
          brief: "Old brief",
          videoOf: "launch",
        },
      };
      const liveCopy = {
        id: "post-tt-live",
        marketingStrategyId: "version-1",
        status: "DRAFT",
        provider: "tiktok",
        text: "Launch reel brief",
        revision: 0,
        socialConnectionId: null,
        socialConnection: null,
        media: [],
        planning: {
          id: "launch@tiktok",
          title: "Launch reel",
          format: "video",
          brief: "Launch reel brief",
          videoOf: "launch",
        },
      };

      const tx = {
        socialPost: {
          findMany: async () => [
            {
              id: "post-reel",
              marketingStrategyId: "version-1",
              status: "DRAFT",
              provider: "instagram",
              text: "Launch reel brief",
              revision: 0,
              socialConnectionId: null,
              socialConnection: null,
              media: [],
              planning: {
                id: "launch",
                title: "Launch reel",
                format: "reel",
                brief: "Launch reel brief",
                alsoOn: ["tiktok"],
              },
            },
            ...(canceledLast
              ? [liveCopy, canceledCopy]
              : [canceledCopy, liveCopy]),
          ],
          updateMany: async (input: {
            where: { id: string };
            data: {
              status?: string;
              text?: string;
              planning?: {
                id?: string;
                videoOf?: string;
                textAuthored?: boolean;
              };
            };
          }) => {
            updatedWrites.push({ id: input.where.id, ...input.data });
            return { count: 1 };
          },
          createMany: async ({ data }: { data: unknown[] }) => {
            created.push(...data);
          },
        },
        sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
        projectSocialConnection: { findMany: async () => [] },
        sokoBotSchedule: { findMany: async () => [] },
      } as unknown as Prisma.TransactionClient;

      await planMarketingStrategyPosts(tx, {
        version: { id: "version-1", projectId: "project-1" },
        workspaceId: "workspace-1",
        creator: { userId: "user-1" },
        entries: [
          ...(includeParent
            ? [
                {
                  id: "launch",
                  date: "2026-11-30",
                  time: "11:00",
                  channel: "instagram",
                  format: "reel",
                  title: "Launch reel",
                  brief: "Launch reel brief",
                  alsoOn: ["tiktok"],
                  status: "idea",
                },
              ]
            : []),
          {
            id: "launch@tiktok",
            date: "2026-11-30",
            time: "11:00",
            channel: "tiktok",
            format: "video",
            title: "Launch reel",
            draft: "Fresh caption for restored TikTok copy",
            status: "draft",
          },
        ] as never[],
      });

      expect(created).toHaveLength(0);
      expect(
        updatedWrites.find((row) => row.id === "post-tt-old"),
      ).toBeUndefined();
      expect(
        updatedWrites.find((row) => row.id === "post-tt-live"),
      ).toMatchObject({
        id: "post-tt-live",
        text: "Fresh caption for restored TikTok copy",
        planning: expect.objectContaining({
          id: "launch@tiktok",
          videoOf: "launch",
          textAuthored: true,
        }),
      });
    };

    await run(true, false);
    await run(true, true);
    await run(false, false);
    await run(false, true);
  });

  it("ignores retired CANCELED linked-copy UUIDs across restore and removal and never resurrects a canceled copy on a caption-only save", async () => {
    const runRetiredUuid = async (
      mode: "with-parent" | "without-parent" | "second-remove",
    ) => {
      const updatedWrites: {
        id: string;
        status?: string;
        text?: string;
      }[] = [];
      const created: unknown[] = [];

      const tx = {
        socialPost: {
          findMany: async () => [
            {
              id: "post-reel",
              marketingStrategyId: "version-1",
              status: "DRAFT",
              provider: "instagram",
              text: "Launch reel brief",
              revision: 0,
              socialConnectionId: null,
              socialConnection: null,
              media: [],
              planning: {
                id: "launch",
                title: "Launch reel",
                format: "reel",
                brief: "Launch reel brief",
                alsoOn: ["tiktok"],
              },
            },
            {
              id: "post-tt-old",
              marketingStrategyId: "version-1",
              status: "CANCELED",
              provider: "tiktok",
              text: "Old brief",
              revision: 1,
              socialConnectionId: null,
              socialConnection: null,
              media: [],
              planning: {
                id: "launch@tiktok",
                title: "Launch reel",
                format: "video",
                brief: "Old brief",
                videoOf: "launch",
              },
            },
            {
              id: "post-tt-live",
              marketingStrategyId: "version-1",
              status: "DRAFT",
              provider: "tiktok",
              text: "Launch reel brief",
              revision: 0,
              socialConnectionId: null,
              socialConnection: null,
              media: [],
              planning: {
                id: "launch@tiktok",
                title: "Launch reel",
                format: "video",
                brief: "Launch reel brief",
                videoOf: "launch",
              },
            },
          ],
          updateMany: async (input: {
            where: { id: string };
            data: { status?: string; text?: string };
          }) => {
            updatedWrites.push({ id: input.where.id, ...input.data });
            return { count: 1 };
          },
          createMany: async ({ data }: { data: unknown[] }) => {
            created.push(...data);
          },
        },
        sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
        projectSocialConnection: { findMany: async () => [] },
        sokoBotSchedule: { findMany: async () => [] },
      } as unknown as Prisma.TransactionClient;

      await planMarketingStrategyPosts(tx, {
        version: { id: "version-1", projectId: "project-1" },
        workspaceId: "workspace-1",
        creator: { userId: "user-1" },
        entries: [
          ...(mode === "without-parent"
            ? []
            : [
                {
                  id: "launch",
                  date: "2026-11-30",
                  time: "11:00",
                  channel: "instagram",
                  format: "reel",
                  title: "Launch reel",
                  brief: "Launch reel brief",
                  alsoOn: mode === "second-remove" ? [] : ["tiktok"],
                  status: "idea",
                },
              ]),
          {
            id: "post-tt-old",
            date: "2026-11-30",
            time: "11:00",
            channel: "tiktok",
            format: "video",
            title: "Launch reel",
            draft: "Caption addressed to retired canceled UUID",
            status: "draft",
          },
        ] as never[],
      });

      expect(created).toHaveLength(0);
      expect(
        updatedWrites.find((row) => row.id === "post-tt-old"),
      ).toBeUndefined();
      if (mode === "second-remove") {
        expect(
          updatedWrites.find(
            (row) => row.id === "post-tt-live" && row.status === "CANCELED",
          ),
        ).toBeDefined();
      }
    };

    await runRetiredUuid("with-parent");
    await runRetiredUuid("without-parent");
    await runRetiredUuid("second-remove");

    // Caption-only save by planning ID when the only copy is CANCELED creates zero drafts.
    const captionOnlyCreated: unknown[] = [];
    const captionOnlyTx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-reel",
            marketingStrategyId: "version-1",
            status: "DRAFT",
            provider: "instagram",
            text: "Launch reel brief",
            revision: 0,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "launch",
              title: "Launch reel",
              format: "reel",
              brief: "Launch reel brief",
              alsoOn: [],
            },
          },
          {
            id: "post-tt-removed",
            marketingStrategyId: "version-1",
            status: "CANCELED",
            provider: "tiktok",
            text: "Launch reel brief",
            revision: 1,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "launch@tiktok",
              title: "Launch reel",
              format: "video",
              brief: "Launch reel brief",
              videoOf: "launch",
            },
          },
        ],
        updateMany: async () => ({ count: 1 }),
        createMany: async ({ data }: { data: unknown[] }) => {
          captionOnlyCreated.push(...data);
        },
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(captionOnlyTx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "launch@tiktok",
          date: "2026-11-30",
          time: "11:00",
          channel: "tiktok",
          format: "video",
          title: "Launch reel",
          draft: "Caption-only save must not resurrect removed TikTok copy",
          status: "draft",
        },
      ] as never[],
    });
    expect(captionOnlyCreated).toHaveLength(0);
  });

  it("does not record bare colliding planning IDs for videoOf copies on cancel or update", async () => {
    const written: Array<{ revisions: Record<string, number> }> = [];
    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "reel-uuid",
            status: "DRAFT",
            provider: "instagram",
            revision: 1,
            updatedAt: new Date("2026-11-29T00:00:00Z"),
            text: "Reel caption",
            media: [],
            planning: {
              id: "launch",
              title: "Launch",
              format: "reel",
              shortFormat: "voiceover",
              script: "Most coffee sits for weeks before you drink it.",
              alsoOn: ["tiktok"],
            },
          },
          {
            id: "copy-tiktok-uuid",
            status: "DRAFT",
            provider: "tiktok",
            revision: 2,
            updatedAt: new Date("2026-11-29T00:00:00Z"),
            text: "Copy caption",
            media: [],
            planning: {
              id: "launch@tiktok",
              videoOf: "launch",
              title: "Launch",
              format: "video",
              shortFormat: "voiceover",
              script: "Most coffee sits for weeks before you drink it.",
            },
          },
        ],
        updateMany: async () => ({ count: 1 }),
        createMany: async () => undefined,
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    // Removing tiktok cancels copy-tiktok-uuid: only UUID is recorded, not bare "launch@tiktok".
    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "launch",
          date: "2026-11-30",
          time: "11:00",
          channel: "instagram",
          format: "reel",
          title: "Launch",
          status: "draft",
          shortFormat: "voiceover",
          script: "Most coffee sits for weeks before you drink it.",
          alsoOn: [],
        } as never,
      ],
      onWrittenPostRevisions: (receipt) => written.push(receipt),
    });
    expect(written[0]?.revisions["copy-tiktok-uuid"]).toBe(3);
    expect(written[0]?.revisions["launch@tiktok"]).toBeUndefined();
    expect(written[0]?.revisions["launch"]).toBe(2);
  });

  it("ignores untouched CANCELED or PUBLISHED videoOf copies when enforcing revision guards on a parent", async () => {
    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "reel-uuid",
            status: "DRAFT",
            provider: "instagram",
            revision: 1,
            updatedAt: new Date("2026-11-29T00:00:00Z"),
            text: "Reel caption",
            media: [],
            planning: {
              id: "launch",
              title: "Launch",
              format: "reel",
              shortFormat: "voiceover",
              script: "Most coffee sits for weeks before you drink it.",
              alsoOn: ["tiktok"],
            },
          },
          {
            id: "old-canceled-copy",
            status: "CANCELED",
            provider: "tiktok",
            revision: 9,
            updatedAt: new Date("2026-11-29T12:00:00Z"),
            text: "Canceled copy",
            media: [],
            planning: {
              id: "launch@tiktok",
              videoOf: "launch",
              title: "Launch",
              format: "video",
              shortFormat: "voiceover",
              script: "Old script",
            },
          },
          {
            id: "published-copy",
            status: "PUBLISHED",
            provider: "youtube",
            revision: 4,
            updatedAt: new Date("2026-11-29T12:00:00Z"),
            text: "Published copy",
            media: [],
            planning: {
              id: "launch@youtube",
              videoOf: "launch",
              title: "Launch",
              format: "short",
              shortFormat: "voiceover",
              script: "Most coffee sits for weeks before you drink it.",
            },
          },
        ],
        updateMany: async () => ({ count: 1 }),
        createMany: async () => undefined,
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v24" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await expect(
      planMarketingStrategyPosts(tx, {
        version: { id: "version-1", projectId: "project-1" },
        workspaceId: "workspace-1",
        creator: { userId: "user-1" },
        entries: [
          {
            id: "launch",
            date: "2026-11-30",
            time: "11:00",
            channel: "instagram",
            format: "reel",
            title: "Launch",
            status: "draft",
            shortFormat: "voiceover",
            script: "Most coffee sits for weeks before you drink it.",
            alsoOn: [],
          } as never,
        ],
        expectedPostRevisions: { "reel-uuid": 1 },
        forbidUnexpectedExistingPosts: true,
        expectedPostUnchangedSince: {
          defaultAt: new Date("2026-11-29T01:00:00Z"),
        },
      }),
    ).resolves.toBeUndefined();
  });
});

describe("withSocialPostCalendar", () => {
  it("preserves both distinct UUIDs when a standalone draft and a linked video copy share a planning ID", () => {
    const plan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Launch plan",
      goals: ["Grow signups"],
      pillars: ["Product"],
      channels: [
        { channel: "instagram", cadence: "2 a week" },
        { channel: "tiktok", cadence: "2 a week" },
      ],
      questions: [],
      calendar: [
        {
          id: "launch",
          date: "2026-12-05",
          time: "10:00",
          channel: "instagram",
          format: "reel",
          title: "Launch reel",
          status: "draft" as const,
          alsoOn: ["tiktok"],
        },
        {
          id: "launch@tiktok",
          date: "2026-12-05",
          time: "11:00",
          channel: "tiktok",
          format: "video",
          title: "Owner standalone TikTok",
          status: "draft" as const,
        },
      ],
    });
    const projected = withSocialPostCalendar(plan, [
      {
        entry: {
          id: "reel-uuid",
          socialPostId: "reel-uuid",
          date: "2026-12-05",
          time: "10:00",
          channel: "instagram",
          format: "reel",
          title: "Launch reel",
          status: "draft",
        },
        entryId: "launch",
        media: [],
        revision: 0,
      },
      {
        entry: {
          id: "standalone-tiktok-uuid",
          socialPostId: "standalone-tiktok-uuid",
          date: "2026-12-05",
          time: "11:00",
          channel: "tiktok",
          format: "video",
          title: "Owner standalone TikTok",
          status: "draft",
          draft: "My independent TikTok copy",
        },
        entryId: "launch@tiktok",
        media: [],
        revision: 0,
      },
      {
        entry: {
          id: "linked-copy-tiktok-uuid",
          socialPostId: "linked-copy-tiktok-uuid",
          videoOf: "reel-uuid",
          date: "2026-12-05",
          time: "10:00",
          channel: "tiktok",
          format: "video",
          title: "Launch reel",
          status: "draft",
        },
        entryId: "launch@tiktok",
        media: [],
        revision: 0,
      },
    ]);
    const ids = projected.calendar.map((item) => item.id);
    expect(ids).toContain("reel-uuid");
    expect(ids).toContain("standalone-tiktok-uuid");
    expect(ids).toContain("linked-copy-tiktok-uuid");
    expect(projected.calendar).toHaveLength(3);
  });

  it("preserves NEEDS_APPROVAL status when remaking media on an approval-gated post", async () => {
    const updatedWrites: Array<{
      id: string;
      status?: string;
      media?: unknown[];
    }> = [];
    const tx = {
      socialPost: {
        findMany: async () => [
          {
            id: "post-approval-remake",
            marketingStrategyId: "version-1",
            status: "NEEDS_APPROVAL",
            provider: "linkedin",
            text: "Original copy",
            revision: 2,
            socialConnectionId: "conn-li-1",
            socialConnection: { id: "conn-li-1", provider: "linkedin" },
            media: [
              {
                kind: "video",
                fileUrl: "https://blob.example/old.mp4",
                pathname: "drive/old.mp4",
                name: "old.mp4",
                mimeType: "video/mp4",
                size: 120_000,
              },
            ],
            planning: {
              id: "entry-remake",
              title: "Original title",
              format: "talking_video",
              script: "Old spoken script before revision.",
            },
          },
        ],
        updateMany: async (input: {
          where: { id: string };
          data: { status?: string; media?: unknown[] };
        }) => {
          updatedWrites.push({ id: input.where.id, ...input.data });
          return { count: 1 };
        },
        createMany: async () => ({ count: 0 }),
      },
      sokoBot: { findFirst: async () => ({ versionId: "cmo-v38" }) },
      projectSocialConnection: { findMany: async () => [] },
      sokoBotSchedule: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await planMarketingStrategyPosts(tx, {
      version: { id: "version-1", projectId: "project-1" },
      workspaceId: "workspace-1",
      creator: { userId: "user-1" },
      entries: [
        {
          id: "entry-remake",
          date: "2026-12-15",
          time: "10:15",
          channel: "linkedin",
          format: "talking_video",
          title: "Original title",
          draft: "Original copy",
          script: "Brand new spoken script that triggers video remake.",
          status: "draft",
        } as never,
      ],
    });

    const remakeWrite = updatedWrites.find(
      (row) => row.id === "post-approval-remake",
    );
    expect(remakeWrite).toBeDefined();
    expect(remakeWrite?.media).toEqual([]);
    expect(remakeWrite?.status).toBe("NEEDS_APPROVAL");
  });
});
