import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  countMock,
  projectFindUniqueMock,
  projectFindManyMock,
  requireProjectAccessMock,
  requireWorkspaceAccessMock,
  delegationFindManyMock,
  turnFindUniqueMock,
  turnFindFirstMock,
  turnFindManyMock,
  watchFindFirstMock,
  scheduleRunFindFirstMock,
  scheduleFindFirstMock,
  scheduleFindManyMock,
  authoritySpendFindManyMock,
  referenceLibraryAvailableMock,
} = vi.hoisted(() => ({
  countMock: vi.fn(),
  projectFindUniqueMock: vi.fn(),
  projectFindManyMock: vi.fn(),
  requireProjectAccessMock: vi.fn(),
  requireWorkspaceAccessMock: vi.fn(),
  delegationFindManyMock: vi.fn(),
  turnFindUniqueMock: vi.fn(),
  turnFindFirstMock: vi.fn(),
  turnFindManyMock: vi.fn(),
  watchFindFirstMock: vi.fn(),
  scheduleRunFindFirstMock: vi.fn(),
  scheduleFindFirstMock: vi.fn(),
  scheduleFindManyMock: vi.fn(),
  authoritySpendFindManyMock: vi.fn(),
  referenceLibraryAvailableMock: vi.fn(() => false),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotToolCall: { count: countMock, findMany: vi.fn(async () => []) },
    project: {
      findUnique: projectFindUniqueMock,
      findMany: projectFindManyMock,
    },
    sokoBotDelegation: { findMany: delegationFindManyMock },
    sokoBotEventInbox: { findMany: async () => [] },
    sokoBotTurn: {
      findUnique: turnFindUniqueMock,
      findFirst: turnFindFirstMock,
      findMany: turnFindManyMock,
    },
    sokoBotWatch: { findFirst: watchFindFirstMock },
    sokoBotScheduleRun: { findFirst: scheduleRunFindFirstMock },
    sokoBotSchedule: {
      findFirst: scheduleFindFirstMock,
      findMany: scheduleFindManyMock,
    },
    sokoBotAuthoritySpend: { findMany: authoritySpendFindManyMock },
  },
}));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: requireProjectAccessMock,
  requireWorkspaceAccess: requireWorkspaceAccessMock,
}));
vi.mock("@/lib/image-studio/fal-catalog-refresh", () => ({
  ensureImageCatalogFresh: vi.fn(async () => undefined),
}));
vi.mock("@/services/reference-library.service", () => ({
  referenceLibraryAvailable: referenceLibraryAvailableMock,
}));

import { HTTPException } from "hono/http-exception";
import { createNetworkScope } from "@/lib/db/network-scope";
import type { AuthorizedSokoBotRuntime } from "../soko-bot-runtime.service";
import {
  checkEditedVideoRequest,
  checkImageRequest,
  checkTalkingVideoRequest,
  checkVideoRequest,
  mayMakeMediaForOwner,
  resolveImageProjectId,
} from "./media-checks";
import type { RuntimeOperations } from "./operations";

const runtime = {
  mayActForOwner: vi.fn(),
  refuseCmoRunMedia: vi.fn(),
  mediaPerTurn: vi.fn(),
  requireImageProject: vi.fn(),
  imageReferenceFiles: vi.fn(async () => []),
} as unknown as RuntimeOperations;

const authorized = {
  turn: {
    id: "turn-1",
    workspaceId: "workspace-1",
    userId: "user-1",
    versionId: "v36",
  },
} as unknown as Parameters<typeof checkTalkingVideoRequest>[1];

const SCRIPT =
  "Your inbox is not a to-do list. Soko Bot reads every mail and leaves only what matters unread. Try it this week.";

function request(input: Record<string, unknown> = {}) {
  return checkTalkingVideoRequest(
    runtime,
    authorized,
    {
      projectId: "project-1",
      script: SCRIPT,
      presenter: "maya",
      maxCredits: 250,
      ...input,
    },
    "call-1",
  );
}

beforeEach(() => {
  vi.mocked(runtime.mayActForOwner).mockReset().mockResolvedValue(true);
  vi.mocked(runtime.mediaPerTurn).mockReset().mockResolvedValue({
    images: 4,
    videos: 2,
  });
  vi.mocked(runtime.imageReferenceFiles).mockReset().mockResolvedValue([]);
  countMock.mockReset().mockResolvedValue(0);
  projectFindUniqueMock.mockReset().mockResolvedValue({ websiteUrl: null });
  projectFindManyMock.mockReset().mockResolvedValue([]);
  turnFindUniqueMock.mockReset().mockResolvedValue(null);
  requireProjectAccessMock.mockReset().mockResolvedValue({
    organizationId: null,
  });
  requireWorkspaceAccessMock.mockReset().mockResolvedValue(undefined);
});

describe("checkTalkingVideoRequest", () => {
  it("quotes the script on the talking video model", async () => {
    const { credits, model } = await request();

    expect(model.id).toBe("avatar-6-turbo");
    // 112 characters is about 9 s: 45 cents of video, plus the voice and
    // timing its words.
    expect(credits).toBe(47);
  });

  it("adds the cut-out to the price when the Project has a website", async () => {
    projectFindUniqueMock.mockResolvedValue({
      websiteUrl: "https://sokosumi.com",
    });

    // 9 s of cut-out at about a cent a second on top.
    expect((await request()).credits).toBe(56);
  });

  it("adds the extras the bot asked for to the price", async () => {
    expect((await request({ music: true, broll: true })).credits).toBe(107);
  });

  it("refuses an unknown presenter and passes the owner's photo on", async () => {
    await expect(request({ presenter: "patrick" })).rejects.toThrow(
      "presenter must be owner",
    );
    // Whether the owner gave a photo with consent is settled when it starts.
    await expect(request({ presenter: "owner" })).resolves.toMatchObject({
      input: { presenter: "owner" },
    });
  });

  it("refuses a script that speaks as a customer", async () => {
    await expect(
      request({
        script: "I've been using Soko Bot for a month and it changed my life.",
      }),
    ).rejects.toThrow("cannot speak as a customer");
  });

  it("refuses a price above maxCredits", async () => {
    await expect(request({ maxCredits: 20 })).rejects.toThrow(
      "more than the 20 allowed",
    );
    await expect(request({ maxCredits: 40 })).rejects.toThrow(
      /A script of at most \d+ characters fits/,
    );
  });

  it.each(["talking", "standard"])(
    "counts unique starts of either kind against a %s video's allowance",
    async (kind) => {
      countMock.mockResolvedValue(2);

      const pending =
        kind === "talking"
          ? request()
          : checkVideoRequest(
              runtime,
              authorized,
              {
                projectId: "project-1",
                prompt: "A product demo",
                maxCredits: 250,
              },
              "call-1",
            );
      await expect(pending).rejects.toThrow("at most 2 videos");
      expect(countMock.mock.calls[0]![0].where).toEqual({
        turnId: "turn-1",
        capability: {
          in: [
            "generate_video",
            "generate_talking_video",
            "generate_edited_video",
          ],
        },
        replayedReceiptId: null,
        OR: [
          { disposition: null },
          { disposition: { notIn: ["REJECTED", "ALREADY_SATISFIED"] } },
        ],
        NOT: { toolCallId: "call-1" },
      });
    },
  );

  it("refuses outside an owner's chat", async () => {
    vi.mocked(runtime.mayActForOwner).mockResolvedValue(false);

    await expect(request()).rejects.toThrow("only when a person asks");
  });
});

it("keeps the owner's 100-credit limit on an ordinary chat commercial even if its prompt asks for a retry", async () => {
  await expect(
    checkEditedVideoRequest(
      runtime,
      {
        ...authorized,
        askedByKind: "OWNER",
        turn: {
          ...authorized.turn,
          versionId: "cmo-v40",
          source: "CHAT",
          actingUserId: "user-1",
          chainDepth: 0,
          parentTurnId: null,
        },
      },
      {
        projectId: "project-1",
        maxCredits: 100,
        edit: {
          kind: "commercial",
          prompt: "Retry my weekly commercial.",
          durationSeconds: 30,
        },
      },
      "call-1",
    ),
  ).rejects.toThrow("234 credits, more than the 100 allowed");
});

describe("mayMakeMediaForOwner", () => {
  const ownerChat = {
    source: "CHAT",
    chainDepth: 0,
    askedByUserId: null,
    requestedByUserId: "user-1",
    parentTurnId: null,
    parentTurn: null,
  };
  const eventTurn = {
    turn: { id: "event-turn", source: "EVENT" },
  } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];

  beforeEach(() => {
    vi.mocked(runtime.mayActForOwner).mockResolvedValue(false);
    delegationFindManyMock.mockReset();
  });

  it("lets the turn that carries the owner's follow-up make its images", async () => {
    // "Have CodePat review the code, then make 2-3 images and a post."
    delegationFindManyMock.mockResolvedValue([{ turn: ownerChat }]);
    await expect(
      mayMakeMediaForOwner(runtime, eventTurn),
    ).resolves.toMatchObject({
      images: undefined,
      maxCredits: undefined,
    });
    expect(delegationFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { followUpTurnId: "event-turn", followUp: { not: null } },
      }),
    );
  });

  it("counts the owner's daily schedule and the runs their chat started", async () => {
    delegationFindManyMock.mockResolvedValue([
      { turn: { ...ownerChat, source: "SCHEDULE" } },
    ]);
    await expect(
      mayMakeMediaForOwner(runtime, eventTurn),
    ).resolves.toMatchObject({
      images: undefined,
      maxCredits: undefined,
    });
    delegationFindManyMock.mockResolvedValue([
      {
        turn: { ...ownerChat, parentTurnId: "chat", parentTurn: ownerChat },
      },
    ]);
    await expect(
      mayMakeMediaForOwner(runtime, eventTurn),
    ).resolves.toMatchObject({
      images: undefined,
      maxCredits: undefined,
    });
  });

  it("refuses an event turn that carries no plan the owner asked for", async () => {
    delegationFindManyMock.mockResolvedValue([]);
    await expect(mayMakeMediaForOwner(runtime, eventTurn)).resolves.toBeNull();
    delegationFindManyMock.mockResolvedValue([
      { turn: { ...ownerChat, askedByUserId: "teammate" } },
      {
        turn: {
          ...ownerChat,
          parentTurnId: "mail-check",
          parentTurn: { ...ownerChat, source: "INGEST" },
        },
      },
    ]);
    await expect(mayMakeMediaForOwner(runtime, eventTurn)).resolves.toBeNull();
  });

  it("never looks further on other turns Core started", async () => {
    await expect(
      mayMakeMediaForOwner(runtime, {
        turn: { id: "t", source: "SCHEDULE" },
      } as unknown as Parameters<typeof mayMakeMediaForOwner>[1]),
    ).resolves.toBeNull();
    expect(delegationFindManyMock).not.toHaveBeenCalled();
  });

  it("allows matching project-scoped persisted OwnerAuthority (personal and Cuso) and refuses a different Project", async () => {
    const projectGrant = {
      version: 1,
      grantId: "grant-project-a",
      origin: "owner_chat",
      sokoBotId: "bot-1",
      workspaceId: "ws-1",
      ownerUserId: "user-1",
      rootTurnId: "root-1",
      targetScope: { kind: "project", projectId: "project-a" },
      scope: "draft_and_workspace",
      socialMode: "draft_only",
      limits: {
        grantId: "grant-project-a",
        period: "lifetime",
        images: 2,
        maxMediaCredits: 20,
      },
      stopRule: { mode: "never" },
    };
    delegationFindManyMock.mockResolvedValue([
      {
        id: "del-proj",
        authority: projectGrant,
        turn: {
          ...ownerChat,
          id: "root-1",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "v36",
          sokoBot: { userId: "user-1", projectId: null },
        },
      },
    ]);
    const personalWake = {
      askedByKind: "OWNER",
      turn: {
        id: "event-turn",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "v36",
        actingUserId: "user-1",
        source: "EVENT",
      },
    } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];

    await expect(
      mayMakeMediaForOwner(runtime, personalWake, { projectId: "project-a" }),
    ).resolves.toMatchObject({ images: 2, maxCredits: 20 });

    await expect(
      mayMakeMediaForOwner(runtime, personalWake, { projectId: "project-b" }),
    ).rejects.toThrow("scoped to a different Project");

    // Project Cuso shared bot (`userId: null`, `projectId: "project-cmo"`).
    delegationFindManyMock.mockResolvedValue([
      {
        id: "del-cmo",
        authority: {
          ...projectGrant,
          grantId: "grant-cmo",
          sokoBotId: "cmo-bot",
          targetScope: { kind: "project", projectId: "project-cmo" },
          socialMode: "full",
          limits: {
            grantId: "grant-cmo",
            period: "lifetime",
            images: 3,
            maxMediaCredits: 30,
          },
        },
        turn: {
          ...ownerChat,
          id: "cmo-root",
          sokoBotId: "cmo-bot",
          workspaceId: "ws-1",
          versionId: "cmo-v24",
          sokoBot: { userId: null, projectId: "project-cmo" },
        },
      },
    ]);
    const cmoWake = {
      askedByKind: "TEAMMATE",
      turn: {
        id: "event-turn",
        sokoBotId: "cmo-bot",
        workspaceId: "ws-1",
        versionId: "cmo-v24",
        actingUserId: "user-1",
        botProjectId: "project-cmo",
        source: "EVENT",
      },
    } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];

    await expect(
      mayMakeMediaForOwner(runtime, cmoWake, { projectId: "project-cmo" }),
    ).resolves.toMatchObject({ images: 3, maxCredits: 30 });
    await expect(
      mayMakeMediaForOwner(runtime, cmoWake, { projectId: "project-other" }),
    ).rejects.toThrow("scoped to a different Project");

    // Mixed Project A + Project B wake preserves both grants for historical
    // attribution while summarizing Project B's own allowance.
    delegationFindManyMock.mockResolvedValue([
      {
        id: "del-a",
        authority: {
          ...projectGrant,
          grantId: "grant-project-a",
          targetScope: { kind: "project", projectId: "project-a" },
          limits: {
            grantId: "grant-project-a",
            period: "lifetime",
            images: 1,
            maxMediaCredits: 5,
          },
        },
        turn: {
          ...ownerChat,
          id: "root-a",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "v36",
          sokoBot: { userId: "user-1", projectId: null },
        },
      },
      {
        id: "del-b",
        authority: {
          ...projectGrant,
          grantId: "grant-project-b",
          targetScope: { kind: "project", projectId: "project-b" },
          limits: {
            grantId: "grant-project-b",
            period: "lifetime",
            images: 1,
            maxMediaCredits: 5.5,
          },
        },
        turn: {
          ...ownerChat,
          id: "root-b",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "v36",
          sokoBot: { userId: "user-1", projectId: null },
        },
      },
    ]);
    const mixedAllowance = await mayMakeMediaForOwner(runtime, personalWake, {
      projectId: "project-b",
    });
    expect(mixedAllowance).toMatchObject({ images: 1, maxCredits: 5.5 });
    expect(mixedAllowance?.grants?.map((g) => g.grantId).sort()).toEqual([
      "grant-project-a",
      "grant-project-b",
    ]);

    // Two Projects authorized under ONE shared grantId keep both Projects in
    // allowedProjectIds regardless of delegation order.
    const sharedRows = [
      {
        id: "del-shared-a",
        authority: {
          ...projectGrant,
          grantId: "shared-root-grant",
          targetScope: { kind: "project", projectId: "project-a" },
          limits: {
            grantId: "shared-root-grant",
            period: "lifetime",
            images: 2,
            maxMediaCredits: 10,
          },
        },
        turn: {
          ...ownerChat,
          id: "root-shared",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "v36",
          sokoBot: { userId: "user-1", projectId: null },
        },
      },
      {
        id: "del-shared-b",
        authority: {
          ...projectGrant,
          grantId: "shared-root-grant",
          targetScope: { kind: "project", projectId: "project-b" },
          limits: {
            grantId: "shared-root-grant",
            period: "lifetime",
            images: 2,
            maxMediaCredits: 10,
          },
        },
        turn: {
          ...ownerChat,
          id: "root-shared",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "v36",
          sokoBot: { userId: "user-1", projectId: null },
        },
      },
    ];
    for (const ordered of [sharedRows, [...sharedRows].reverse()]) {
      delegationFindManyMock.mockResolvedValue(ordered);
      const allowanceB = await mayMakeMediaForOwner(runtime, personalWake, {
        projectId: "project-b",
      });
      expect(allowanceB).toMatchObject({ images: 2, maxCredits: 10 });
      expect(allowanceB?.grants).toHaveLength(1);
      expect(allowanceB?.grants?.[0]?.allowedProjectIds).toEqual([
        "project-a",
        "project-b",
      ]);
      await expect(
        mayMakeMediaForOwner(runtime, personalWake, { projectId: "project-c" }),
      ).rejects.toThrow("scoped to a different Project");
    }
  });

  it("enforces SokoBotWatch OwnerAuthority limits, expiry, Project scope, and fail-closed checks on watch wakes and talking videos", async () => {
    const WATCH_ID = "01960000-0000-7000-8000-000000000201";
    const BOT_ID = "01960000-0000-7000-8000-000000000202";
    const WS_ID = "01960000-0000-7000-8000-000000000203";
    const USER_ID = "01960000-0000-7000-8000-000000000204";
    const watchWake = {
      askedByKind: "OWNER",
      reader: { sharedScope: null },
      turn: {
        id: "turn-watch-wake",
        sokoBotId: BOT_ID,
        workspaceId: WS_ID,
        versionId: "v36",
        source: "CHAT",
        clientTurnId: `watch:${WATCH_ID}`,
        actingUserId: USER_ID,
        chainDepth: 0,
      },
    } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];

    const baseWatchAuthority = {
      version: 1 as const,
      grantId: "watch-media-grant",
      origin: "owner_chat" as const,
      sokoBotId: BOT_ID,
      workspaceId: WS_ID,
      ownerUserId: USER_ID,
      rootTurnId: "root-turn-1",
      targetScope: { kind: "project" as const, projectId: "project-1" },
      scope: "draft_and_workspace" as const,
      socialMode: "draft_only" as const,
      limits: {
        grantId: "watch-media-grant",
        period: "lifetime" as const,
        images: 2,
        videos: 1,
        maxMediaCredits: 60,
      },
      stopRule: { mode: "never" as const },
    };

    const makeWatchRow = (authority: unknown) => ({
      id: WATCH_ID,
      kind: "studio_job",
      projectId: "project-1",
      sokoBotId: BOT_ID,
      authority,
      turn: {
        id: "root-turn-1",
        requestedByUserId: USER_ID,
        askedByUserId: USER_ID,
        chainDepth: 0,
        workspaceId: WS_ID,
        source: "CHAT",
        versionId: "v36",
        sokoBot: { userId: USER_ID, projectId: null },
      },
    });

    vi.mocked(runtime.mayActForOwner).mockResolvedValue(true);
    authoritySpendFindManyMock.mockResolvedValue([]);

    // 1. Live limited watch wake returns its shared grantId bucket (NOT unbounded {}).
    watchFindFirstMock.mockResolvedValueOnce(makeWatchRow(baseWatchAuthority));
    const watchAllowance = await mayMakeMediaForOwner(runtime, watchWake, {
      projectId: "project-1",
      capability: "generate_image",
    });
    expect(watchAllowance).toMatchObject({
      images: 2,
      maxCredits: 60,
      unboundedPerTurn: false,
      grants: [expect.objectContaining({ grantId: "watch-media-grant" })],
    });

    // 2. Talking video on the watch wake routes through authoritySpend preflight.
    watchFindFirstMock.mockResolvedValueOnce(makeWatchRow(baseWatchAuthority));
    const talking = await checkTalkingVideoRequest(
      runtime,
      watchWake,
      {
        projectId: "project-1",
        script: SCRIPT,
        presenter: "maya",
        maxCredits: 55,
      },
      "call-tv-1",
      "op-tv-1",
    );
    expect(talking.authoritySpend).toMatchObject({
      capability: "generate_talking_video",
      videos: 1,
      credits: 55,
      grants: [expect.objectContaining({ grantId: "watch-media-grant" })],
    });

    // 2b. Image-only CHAT watch refuses video and talking video (media-kind isolation).
    const imageOnlyWatchAuthority = {
      ...baseWatchAuthority,
      limits: {
        grantId: "watch-image-only",
        period: "lifetime" as const,
        images: 2,
      },
    };
    watchFindFirstMock.mockResolvedValueOnce(
      makeWatchRow(imageOnlyWatchAuthority),
    );
    expect(
      await mayMakeMediaForOwner(runtime, watchWake, {
        projectId: "project-1",
        capability: "generate_video",
      }),
    ).toBeNull();
    watchFindFirstMock.mockResolvedValueOnce(
      makeWatchRow(imageOnlyWatchAuthority),
    );
    expect(
      await mayMakeMediaForOwner(runtime, watchWake, {
        projectId: "project-1",
        capability: "generate_talking_video",
      }),
    ).toBeNull();

    // 3. Project mismatch, expiry, corrupt JSONB, and missing watch all fail closed.
    watchFindFirstMock.mockResolvedValueOnce(makeWatchRow(baseWatchAuthority));
    await expect(
      mayMakeMediaForOwner(runtime, watchWake, { projectId: "project-other" }),
    ).rejects.toThrow("scoped to a different Project");

    watchFindFirstMock.mockResolvedValueOnce(
      makeWatchRow({
        ...baseWatchAuthority,
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
    );
    await expect(
      mayMakeMediaForOwner(runtime, watchWake, { projectId: "project-1" }),
    ).rejects.toThrow("has expired");

    watchFindFirstMock.mockResolvedValueOnce(makeWatchRow({ invalid: true }));
    await expect(
      mayMakeMediaForOwner(runtime, watchWake, { projectId: "project-1" }),
    ).rejects.toThrow("persisted owner authorization is invalid");

    watchFindFirstMock.mockResolvedValueOnce(null);
    await expect(
      mayMakeMediaForOwner(runtime, watchWake, { projectId: "project-1" }),
    ).rejects.toThrow("Could not verify this follow-up's owner authorization");
  });

  it("enforces per_occurrence vs lifetime SokoBotSchedule media limits and media-kind isolation across runs and admin retries", async () => {
    const SCHED_ID = "01960000-0000-7000-8000-000000000301";
    const RUN_ID = "01960000-0000-7000-8000-000000000302";
    const BOT_ID = "01960000-0000-7000-8000-000000000303";
    const WS_ID = "01960000-0000-7000-8000-000000000304";
    const USER_ID = "01960000-0000-7000-8000-000000000305";
    const SLOT = new Date("2026-11-26T09:00:00.000Z");

    const perOccurrenceAuthority = {
      version: 1 as const,
      grantId: "sched-grant-1",
      origin: "owner_chat" as const,
      sokoBotId: BOT_ID,
      workspaceId: WS_ID,
      ownerUserId: USER_ID,
      rootTurnId: "root-chat-1",
      targetScope: { kind: "project" as const, projectId: "project-1" },
      scheduleId: SCHED_ID,
      scope: "owner_writes" as const,
      socialMode: "draft_only" as const,
      limits: {
        grantId: "sched-grant-1",
        period: "per_occurrence" as const,
        images: 1,
        maxMediaCredits: 25,
      },
      stopRule: { mode: "never" as const },
    };

    const scheduleTurn = {
      askedByKind: "OWNER",
      reader: { sharedScope: null },
      turn: {
        id: "turn-sched-1",
        sokoBotId: BOT_ID,
        workspaceId: WS_ID,
        versionId: "v36",
        source: "SCHEDULE",
        clientTurnId: `schedule:${SCHED_ID}:${SLOT.toISOString()}`,
        actingUserId: USER_ID,
        chainDepth: 0,
      },
    } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];

    vi.mocked(runtime.mayActForOwner).mockResolvedValue(false);

    // 1. per_occurrence image-only schedule scopes grantId to slot:<ISO> and refuses videos.
    scheduleRunFindFirstMock.mockResolvedValueOnce({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        systemKey: null,
        authority: perOccurrenceAuthority,
        sokoBot: { projectId: null },
      },
    });
    const occAllowance = await mayMakeMediaForOwner(runtime, scheduleTurn, {
      projectId: "project-1",
      capability: "generate_image",
    });
    expect(occAllowance).toMatchObject({
      images: 1,
      maxCredits: 25,
      grants: [
        expect.objectContaining({
          grantId: `sched-grant-1:slot:${SLOT.toISOString()}`,
        }),
      ],
    });

    scheduleRunFindFirstMock.mockResolvedValueOnce({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        systemKey: null,
        authority: perOccurrenceAuthority,
        sokoBot: { projectId: null },
      },
    });
    expect(
      await mayMakeMediaForOwner(runtime, scheduleTurn, {
        projectId: "project-1",
        capability: "generate_video",
      }),
    ).toBeNull();

    // 2. admin-schedule-retry of the same occurrence maps to the EXACT SAME bucket grantId.
    const retryTurn = {
      ...scheduleTurn,
      turn: {
        ...scheduleTurn.turn,
        id: "turn-sched-retry-1",
        source: "ADMIN_RETRY",
        clientTurnId: `admin-schedule-retry:${RUN_ID}:op-1`,
      },
    } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];
    turnFindFirstMock.mockResolvedValueOnce({
      id: "turn-sched-retry-1",
      sokoBotId: BOT_ID,
      source: "ADMIN_RETRY",
      clientTurnId: `admin-schedule-retry:${RUN_ID}:op-1`,
    });
    scheduleRunFindFirstMock.mockResolvedValueOnce({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        systemKey: null,
        authority: perOccurrenceAuthority,
        sokoBot: { projectId: null },
      },
    });
    const retryAllowance = await mayMakeMediaForOwner(runtime, retryTurn, {
      projectId: "project-1",
      capability: "generate_image",
    });
    expect(retryAllowance?.grants?.[0]?.grantId).toBe(
      `sched-grant-1:slot:${SLOT.toISOString()}`,
    );

    // 3. lifetime schedule keeps the un-suffixed grantId across all occurrences.
    scheduleRunFindFirstMock.mockResolvedValueOnce({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        systemKey: null,
        authority: {
          ...perOccurrenceAuthority,
          limits: {
            grantId: "sched-grant-1",
            period: "lifetime",
            images: 2,
            maxMediaCredits: 40,
          },
        },
        sokoBot: { projectId: null },
      },
    });
    const lifetimeAllowance = await mayMakeMediaForOwner(
      runtime,
      scheduleTurn,
      {
        projectId: "project-1",
        capability: "generate_image",
      },
    );
    expect(lifetimeAllowance?.grants?.[0]?.grantId).toBe("sched-grant-1");

    // 4b. Image-only schedule STILL refuses videos even when mayActForOwner is true (e.g. CMO bot).
    vi.mocked(runtime.mayActForOwner).mockClear();
    vi.mocked(runtime.mayActForOwner).mockResolvedValue(true);
    scheduleRunFindFirstMock.mockResolvedValueOnce({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        systemKey: null,
        authority: perOccurrenceAuthority,
        sokoBot: { projectId: null },
      },
    });
    expect(
      await mayMakeMediaForOwner(runtime, scheduleTurn, {
        projectId: "project-1",
        capability: "generate_video",
      }),
    ).toBeNull();
    expect(runtime.mayActForOwner).not.toHaveBeenCalled();
    vi.mocked(runtime.mayActForOwner).mockResolvedValue(false);

    // 4. Personal schedule without explicit limits still refuses media (no widening).
    const { limits: _omit, ...noLimitsAuthority } = perOccurrenceAuthority;
    scheduleRunFindFirstMock.mockResolvedValueOnce({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        systemKey: null,
        authority: noLimitsAuthority,
        sokoBot: { projectId: null },
      },
    });
    expect(
      await mayMakeMediaForOwner(runtime, scheduleTurn, {
        projectId: "project-1",
        capability: "generate_image",
      }),
    ).toBeNull();
  });

  it("refuses media when a schedule, child watch, or delegation grant is revoked while keeping spent one-time schedules and live siblings authorized", async () => {
    vi.mocked(runtime.mayActForOwner).mockResolvedValue(false);
    const BOT_ID = "01960000-0000-7000-8000-000000000901";
    const SCHED_ID = "01960000-0000-7000-8000-000000000902";
    const WATCH_ID = "01960000-0000-7000-8000-000000000903";
    const ROOT_TURN_ID = "01960000-0000-7000-8000-000000000904";
    const LIVE_ROOT_ID = "01960000-0000-7000-8000-000000000905";
    const RUN_ID = "01960000-0000-7000-8000-000000000906";
    const SLOT = new Date("2026-12-01T09:00:00.000Z");

    const scheduleAuthority = {
      version: 1,
      grantId: "sched-rev-media-1",
      origin: "owner_chat",
      sokoBotId: BOT_ID,
      workspaceId: "workspace-1",
      ownerUserId: "user-1",
      rootTurnId: LIVE_ROOT_ID,
      targetScope: { kind: "project", projectId: "project-1" },
      scheduleId: SCHED_ID,
      scope: "owner_writes",
      socialMode: "draft_only",
      limits: {
        grantId: "sched-rev-media-1",
        period: "per_occurrence",
        images: 1,
        maxMediaCredits: 10,
      },
      stopRule: { mode: "never" },
    };

    const scheduleTurn = {
      askedByKind: "OWNER",
      reader: { sharedScope: null },
      turn: {
        id: "turn-sched-rev",
        sokoBotId: BOT_ID,
        workspaceId: "workspace-1",
        versionId: "v36",
        source: "SCHEDULE",
        clientTurnId: `schedule:${SCHED_ID}:${SLOT.toISOString()}`,
        actingUserId: "user-1",
        chainDepth: 0,
      },
    } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];

    // 1. Paused recurring schedule throws revoked error.
    scheduleRunFindFirstMock.mockResolvedValueOnce({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        enabled: false,
        runOnce: false,
        lastRunAt: SLOT,
        systemKey: null,
        authority: scheduleAuthority,
        sokoBot: { projectId: null },
      },
    });
    await expect(
      mayMakeMediaForOwner(runtime, scheduleTurn, {
        projectId: "project-1",
        capability: "generate_image",
      }),
    ).rejects.toThrow(/was revoked/);

    // 2. Spent one-time schedule stays authorized when rootTurnId is not cancelled.
    turnFindManyMock.mockResolvedValueOnce([]);
    scheduleRunFindFirstMock.mockResolvedValueOnce({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        enabled: false,
        runOnce: true,
        lastRunAt: SLOT,
        systemKey: null,
        authority: scheduleAuthority,
        sokoBot: { projectId: null },
      },
    });
    const spentAllowance = await mayMakeMediaForOwner(runtime, scheduleTurn, {
      projectId: "project-1",
      capability: "generate_image",
    });
    expect(spentAllowance?.images).toBe(1);

    // 3. Child watch carrying scheduleId: authorized while enabled, revoked once disabled.
    const watchTurn = {
      askedByKind: "OWNER",
      reader: { sharedScope: null },
      turn: {
        id: "turn-watch-rev",
        sokoBotId: BOT_ID,
        workspaceId: "workspace-1",
        versionId: "v36",
        source: "SCHEDULE",
        clientTurnId: `watch:${WATCH_ID}`,
        actingUserId: "user-1",
        chainDepth: 0,
      },
    } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];
    const watchRow = {
      id: WATCH_ID,
      kind: "studio_job",
      projectId: "project-1",
      sokoBotId: BOT_ID,
      authority: scheduleAuthority,
      turn: {
        id: "turn-sched-rev",
        requestedByUserId: "user-1",
        askedByUserId: "user-1",
        chainDepth: 0,
        workspaceId: "workspace-1",
        source: "SCHEDULE",
        versionId: "v36",
        sokoBot: { userId: "user-1", projectId: null },
      },
    };
    watchFindFirstMock.mockResolvedValueOnce(watchRow);
    scheduleFindManyMock.mockResolvedValueOnce([
      {
        id: SCHED_ID,
        sokoBotId: BOT_ID,
        enabled: true,
        runOnce: false,
        lastRunAt: null,
      },
    ]);
    turnFindManyMock.mockResolvedValueOnce([]);
    expect(
      (
        await mayMakeMediaForOwner(runtime, watchTurn, {
          projectId: "project-1",
          capability: "generate_image",
        })
      )?.images,
    ).toBe(1);

    watchFindFirstMock.mockResolvedValueOnce(watchRow);
    scheduleFindManyMock.mockResolvedValueOnce([
      {
        id: SCHED_ID,
        sokoBotId: BOT_ID,
        enabled: false,
        runOnce: false,
        lastRunAt: SLOT,
      },
    ]);
    turnFindManyMock.mockResolvedValueOnce([]);
    await expect(
      mayMakeMediaForOwner(runtime, watchTurn, {
        projectId: "project-1",
        capability: "generate_image",
      }),
    ).rejects.toThrow(/was revoked/);

    // 4. EVENT delegation wake: cancelled rootTurnId throws revoked; live sibling survives.
    const eventTurn = {
      askedByKind: "OWNER",
      reader: { sharedScope: null },
      turn: {
        id: "turn-event-rev",
        sokoBotId: BOT_ID,
        workspaceId: "workspace-1",
        versionId: "v36",
        source: "EVENT",
        actingUserId: "user-1",
        chainDepth: 0,
      },
    } as unknown as Parameters<typeof mayMakeMediaForOwner>[1];
    const revokedDelegation = {
      id: "del-rev-1",
      authority: {
        ...scheduleAuthority,
        grantId: "del-rev-grant",
        scheduleId: undefined,
        rootTurnId: ROOT_TURN_ID,
        scope: "draft_and_workspace",
        limits: {
          grantId: "del-rev-grant",
          period: "lifetime",
          images: 1,
          maxMediaCredits: 10,
        },
      },
      followUpAllows: { images: 1, maxCredits: 10 },
      turn: {
        id: ROOT_TURN_ID,
        sokoBotId: BOT_ID,
        workspaceId: "workspace-1",
        versionId: "v36",
        source: "CHAT",
        chainDepth: 0,
        askedByUserId: "user-1",
        requestedByUserId: "user-1",
        parentTurnId: null,
        parentTurn: null,
        sokoBot: { userId: "user-1", projectId: null },
      },
    };
    delegationFindManyMock.mockResolvedValueOnce([revokedDelegation]);
    turnFindManyMock.mockResolvedValueOnce([
      { id: ROOT_TURN_ID, sokoBotId: BOT_ID },
    ]);
    await expect(
      mayMakeMediaForOwner(runtime, eventTurn, {
        projectId: "project-1",
        capability: "generate_image",
      }),
    ).rejects.toThrow(/was revoked/);

    const liveDelegation = {
      ...revokedDelegation,
      id: "del-live-2",
      authority: {
        ...revokedDelegation.authority,
        grantId: "del-live-grant",
        rootTurnId: LIVE_ROOT_ID,
        limits: {
          grantId: "del-live-grant",
          period: "lifetime",
          images: 2,
          maxMediaCredits: 20,
        },
      },
    };
    delegationFindManyMock.mockResolvedValueOnce([
      revokedDelegation,
      liveDelegation,
    ]);
    turnFindManyMock.mockResolvedValueOnce([
      { id: ROOT_TURN_ID, sokoBotId: BOT_ID },
    ]);
    const siblingAllowance = await mayMakeMediaForOwner(runtime, eventTurn, {
      projectId: "project-1",
      capability: "generate_image",
    });
    expect(siblingAllowance?.images).toBe(2);
    expect(siblingAllowance?.grants).toHaveLength(1);
    expect(siblingAllowance?.grants?.[0]?.grantId).toBe("del-live-grant");
  });
});

describe("checkImageRequest model pricing and default fallback guidance", () => {
  const imageRequest = (
    input: Record<string, unknown> = {},
    turnAuthorized = authorized,
  ) =>
    checkImageRequest(
      runtime,
      turnAuthorized,
      {
        projectId: "project-1",
        prompt: "Minimalist square graphic on light background",
        maxCredits: 2,
        ...input,
      },
      "img-call-1",
    );

  it("succeeds on omitted model (default muse-image, 1 credit) within a 2-credit cap", async () => {
    const checked = await imageRequest({ maxCredits: 2 });
    expect(checked.model.id).toBe("muse-image");
    expect(checked.credits).toBe(1);
  });

  it("succeeds on ideogram-v3 (3 credits) within a 3-credit cap", async () => {
    const checked = await imageRequest({ model: "ideogram-v3", maxCredits: 3 });
    expect(checked.model.id).toBe("ideogram-v3");
    expect(checked.credits).toBe(3);
  });

  it("refuses gemini-pro (15 credits) above maxCredits and points to omitting model for the 1-credit default", async () => {
    await expect(
      imageRequest({ model: "gemini-pro", maxCredits: 2 }),
    ).rejects.toThrow(
      "This image costs 15 credits, more than the 2 allowed. Omit model for the default (muse-image, 1 credit), or ask your owner before spending more.",
    );
  });

  it("keeps the plain refusal when no cheaper default fits or model was already omitted", async () => {
    await expect(
      imageRequest({ model: "gemini-pro", maxCredits: 0.5 }),
    ).rejects.toThrow(
      "This image costs 15 credits, more than the 0.5 allowed. Ask your owner before spending more.",
    );
    await expect(imageRequest({ maxCredits: 0.5 })).rejects.toThrow(
      "This image costs 1 credits, more than the 0.5 allowed. Ask your owner before spending more.",
    );
  });

  it("skips the omit-model hint for Cuso CMO when the reference library is active", async () => {
    referenceLibraryAvailableMock.mockReturnValue(true);
    try {
      const cmoAuthorized: typeof authorized = {
        ...authorized,
        turn: {
          ...authorized.turn,
          versionId: "cmo-v25",
        },
      };
      await expect(
        imageRequest({ model: "gemini-pro", maxCredits: 2 }, cmoAuthorized),
      ).rejects.toThrow(
        "This image costs 15 credits, more than the 2 allowed. Ask your owner before spending more.",
      );
    } finally {
      referenceLibraryAvailableMock.mockReturnValue(false);
    }
  });
});

describe("resolveImageProjectId and projectless generate_image ergonomics", () => {
  const chatTurn = (
    overrides: Partial<AuthorizedSokoBotRuntime["turn"]> = {},
  ): AuthorizedSokoBotRuntime => {
    const turn: AuthorizedSokoBotRuntime["turn"] = {
      id: "turn-img-1",
      sokoBotId: "bot-1",
      workspaceId: "workspace-1",
      actingUserId: "user-1",
      requestedByUserId: "user-1",
      eveSessionId: "session-img-1",
      versionId: "v37",
      source: "CHAT",
      chainDepth: 0,
      botProjectId: null,
      ...overrides,
    };
    return {
      scope: createNetworkScope("mainnet"),
      provenance: { network: "mainnet" },
      classificationConfidence: 1,
      toolCallLimit: 40,
      askedByKind: "OWNER",
      reader: { userId: "user-1", audience: "OWNER", sharedScope: null },
      grant: {
        issuer: "test",
        audience: "test",
        subject: turn.sokoBotId,
        jwtId: "jwt-1",
        sessionId: "session-img-1",
        turnId: turn.id,
        contextSnapshotId: "ctx-1",
        memoryRevisionId: null,
        memoryVersion: 1,
        capabilities: ["generate_image"],
        issuedAt: 1,
        expiresAt: 2,
        userId: turn.actingUserId,
        sokoBotId: turn.sokoBotId,
        workspaceId: turn.workspaceId,
      },
      turn,
    };
  };

  it("honors a verified project-scoped schedule or watch grant when projectId is omitted before workspace defaults", async () => {
    const SCHED_ID = "01960000-0000-7000-8000-000000000301";
    const RUN_ID = "01960000-0000-7000-8000-000000000302";
    const WATCH_ID = "01960000-0000-7000-8000-000000000303";
    const BOT_ID = "01960000-0000-7000-8000-000000000304";
    const WS_ID = "01960000-0000-7000-8000-000000000305";
    const USER_ID = "01960000-0000-7000-8000-000000000306";
    const SLOT = new Date("2026-11-26T09:00:00.000Z");

    const scheduleAuthority = {
      version: 1 as const,
      grantId: "sched-grant-1",
      origin: "owner_chat" as const,
      sokoBotId: BOT_ID,
      workspaceId: WS_ID,
      ownerUserId: USER_ID,
      rootTurnId: "root-chat-1",
      targetScope: { kind: "project" as const, projectId: "project-1" },
      scheduleId: SCHED_ID,
      scope: "owner_writes" as const,
      socialMode: "draft_only" as const,
      limits: {
        grantId: "sched-grant-1",
        period: "per_occurrence" as const,
        images: 1,
        maxMediaCredits: 25,
      },
      stopRule: { mode: "never" as const },
    };

    const scheduleTurn = chatTurn({
      id: "turn-sched-1",
      sokoBotId: BOT_ID,
      workspaceId: WS_ID,
      versionId: "v36",
      source: "SCHEDULE",
      clientTurnId: `schedule:${SCHED_ID}:${SLOT.toISOString()}`,
      actingUserId: USER_ID,
      requestedByUserId: USER_ID,
    });
    vi.mocked(runtime.mayActForOwner).mockResolvedValue(false);
    scheduleRunFindFirstMock.mockResolvedValue({
      id: RUN_ID,
      scheduledFor: SLOT,
      schedule: {
        id: SCHED_ID,
        systemKey: null,
        authority: scheduleAuthority,
        sokoBot: { projectId: null },
      },
    });
    authoritySpendFindManyMock.mockResolvedValue([]);
    // Even if General is open alongside project-1, the grant target wins.
    projectFindManyMock.mockResolvedValue([
      {
        id: "project-general",
        name: "General",
        workspace: { organization: null },
      },
      { id: "project-1", name: "Launch", workspace: { organization: null } },
    ]);

    await expect(
      checkImageRequest(
        runtime,
        scheduleTurn,
        { prompt: "A poster", maxCredits: 25 },
        "sched-omitted-project",
      ),
    ).resolves.toMatchObject({ input: { projectId: "project-1" } });

    // An explicit mismatched projectId is still refused.
    await expect(
      checkImageRequest(
        runtime,
        scheduleTurn,
        { projectId: "project-general", prompt: "A poster", maxCredits: 25 },
        "sched-wrong-project",
      ),
    ).rejects.toThrow(/scoped to a different Project/);

    // Watch wakes with project-scoped grants also honor the verified grant target.
    const watchTurn = chatTurn({
      id: "turn-watch-1",
      sokoBotId: BOT_ID,
      workspaceId: WS_ID,
      versionId: "v36",
      source: "CHAT",
      clientTurnId: `watch:${WATCH_ID}`,
      actingUserId: USER_ID,
      requestedByUserId: USER_ID,
    });
    vi.mocked(runtime.mayActForOwner).mockResolvedValue(true);
    watchFindFirstMock.mockResolvedValue({
      id: WATCH_ID,
      kind: "task_status",
      projectId: null,
      sokoBotId: BOT_ID,
      authority: {
        ...scheduleAuthority,
        grantId: "watch-grant-1",
        scheduleId: undefined,
        limits: {
          grantId: "watch-grant-1",
          period: "lifetime" as const,
          images: 1,
          maxMediaCredits: 25,
        },
      },
      turn: {
        id: "root-chat-1",
        requestedByUserId: USER_ID,
        askedByUserId: USER_ID,
        chainDepth: 0,
        workspaceId: WS_ID,
        source: "CHAT",
        versionId: "v36",
        sokoBot: { userId: USER_ID, projectId: null },
      },
    });
    await expect(
      checkImageRequest(
        runtime,
        watchTurn,
        { prompt: "A poster", maxCredits: 25 },
        "watch-omitted-project",
      ),
    ).resolves.toMatchObject({ input: { projectId: "project-1" } });
  });

  it("resolves explicit quoted Project targets, refuses multi-match instead of General, ignores room history, and avoids 50-row truncation", async () => {
    const projects = [
      { id: "beta", name: "Beta Docs", workspace: { organization: null } },
      { id: "alpha", name: "Alpha", workspace: { organization: null } },
      { id: "general", name: "General", workspace: { organization: null } },
    ];

    projectFindManyMock.mockResolvedValue(projects);
    turnFindUniqueMock.mockResolvedValueOnce({
      userMessage: 'Put the new artwork in Project "Beta Docs".',
      source: "CHAT",
      parentTurnId: null,
      clientTurnId: null,
    });
    await expect(resolveImageProjectId(chatTurn(), undefined)).resolves.toBe(
      "beta",
    );

    turnFindUniqueMock.mockResolvedValueOnce({
      userMessage: "Make art for Beta Docs and Alpha.",
      source: "CHAT",
      parentTurnId: null,
      clientTurnId: null,
    });
    await expect(resolveImageProjectId(chatTurn(), undefined)).rejects.toThrow(
      /Multiple open Projects match.*"Beta Docs".*"Alpha"/,
    );

    // Caption quotes must not hijack the Project target.
    turnFindUniqueMock.mockResolvedValueOnce({
      userMessage: 'Make an image with the caption "Beta Docs".',
      source: "CHAT",
      parentTurnId: null,
      clientTurnId: null,
    });
    await expect(resolveImageProjectId(chatTurn(), undefined)).resolves.toBe(
      "general",
    );

    // Room history CONTEXT must not select a Project mentioned earlier by someone else.
    turnFindUniqueMock.mockResolvedValueOnce({
      userMessage:
        "CONTEXT (last 1 messages in #marketing):\n- Alice: Put the banner in Beta Docs.\n\nPatrick mentioned you in #marketing:\n\nMake a launch banner.",
      source: "CHAT",
      parentTurnId: null,
      clientTurnId: null,
    });
    await expect(resolveImageProjectId(chatTurn(), undefined)).resolves.toBe(
      "general",
    );

    // ADMIN_RETRY of an owner chat still honors the explicit destination.
    turnFindUniqueMock.mockResolvedValueOnce({
      userMessage: 'Put the new artwork in Project "Beta Docs".',
      source: "ADMIN_RETRY",
      parentTurnId: null,
      clientTurnId: null,
    });
    await expect(
      resolveImageProjectId(chatTurn({ source: "ADMIN_RETRY" }), undefined),
    ).resolves.toBe("beta");

    // Workspaces with >50 open Projects are not truncated before matching.
    const manyProjects = [
      ...Array.from({ length: 55 }, (_, i) => ({
        id: `p-${i}`,
        name: `Project ${i}`,
        workspace: { organization: null },
      })),
      { id: "p-tail", name: "Tail Launch", workspace: { organization: null } },
      { id: "p-gen", name: "General", workspace: { organization: null } },
    ];
    projectFindManyMock.mockResolvedValueOnce(manyProjects);
    turnFindUniqueMock.mockResolvedValueOnce({
      userMessage: "Generate a banner for Tail Launch.",
      source: "CHAT",
      parentTurnId: null,
      clientTurnId: null,
    });
    await expect(resolveImageProjectId(chatTurn(), undefined)).resolves.toBe(
      "p-tail",
    );
    expect(projectFindManyMock.mock.calls.at(-1)?.[0]).not.toHaveProperty(
      "take",
    );
  });

  it("respects an explicit projectId without querying workspace Projects", async () => {
    await expect(
      resolveImageProjectId(chatTurn(), "project-explicit"),
    ).resolves.toBe("project-explicit");
    expect(requireWorkspaceAccessMock).not.toHaveBeenCalled();
    expect(projectFindManyMock).not.toHaveBeenCalled();
  });

  it("uses a pinned bot's own Project when projectId is omitted", async () => {
    await expect(
      resolveImageProjectId(
        chatTurn({ botProjectId: "project-pinned" }),
        undefined,
      ),
    ).resolves.toBe("project-pinned");
    expect(projectFindManyMock).not.toHaveBeenCalled();
  });

  it("auto-resolves when the workspace has a single open Project", async () => {
    projectFindManyMock.mockResolvedValueOnce([
      {
        id: "project-only",
        name: "Company marketing",
        workspace: { organization: { name: "Acme" } },
      },
    ]);
    await expect(resolveImageProjectId(chatTurn(), undefined)).resolves.toBe(
      "project-only",
    );
  });

  it("auto-resolves when multiple open Projects exist and the owner named one outside quoted copy", async () => {
    projectFindManyMock.mockResolvedValueOnce([
      {
        id: "p-alpha",
        name: "Alpha Launch",
        workspace: { organization: { name: "Acme" } },
      },
      {
        id: "p-beta",
        name: "Beta Docs",
        workspace: { organization: { name: "Acme" } },
      },
    ]);
    turnFindUniqueMock.mockResolvedValueOnce({
      userMessage: "Make two square images for Beta Docs.",
      parentTurnId: null,
      source: "CHAT",
    });
    await expect(resolveImageProjectId(chatTurn(), undefined)).resolves.toBe(
      "p-beta",
    );
  });

  it("auto-resolves a single obvious workspace-named or default Project across multiple Projects", async () => {
    projectFindManyMock.mockResolvedValueOnce([
      {
        id: "p-org",
        name: "Acme",
        workspace: { organization: { name: "Acme" } },
      },
      {
        id: "p-client",
        name: "Client Portal",
        workspace: { organization: { name: "Acme" } },
      },
    ]);
    await expect(resolveImageProjectId(chatTurn(), undefined)).resolves.toBe(
      "p-org",
    );

    projectFindManyMock.mockResolvedValueOnce([
      {
        id: "p-general",
        name: "General",
        workspace: { organization: null },
      },
      {
        id: "p-side",
        name: "Side Campaign",
        workspace: { organization: null },
      },
    ]);
    await expect(resolveImageProjectId(chatTurn(), undefined)).resolves.toBe(
      "p-general",
    );
  });

  it("returns concrete available Projects when genuinely ambiguous and refuses cleanly when 0 open Projects exist", async () => {
    projectFindManyMock.mockResolvedValueOnce([
      {
        id: "p-alpha",
        name: "Alpha Launch",
        workspace: { organization: { name: "Acme" } },
      },
      {
        id: "p-beta",
        name: "Beta Support",
        workspace: { organization: { name: "Acme" } },
      },
    ]);
    await expect(resolveImageProjectId(chatTurn(), undefined)).rejects.toThrow(
      /Multiple open Projects can hold this image.*"Alpha Launch" \(projectId p-alpha\), "Beta Support" \(projectId p-beta\)/,
    );

    projectFindManyMock.mockResolvedValueOnce([]);
    await expect(resolveImageProjectId(chatTurn(), undefined)).rejects.toThrow(
      /no open Project for Content Studio/i,
    );
  });

  it("checks workspace membership and media authorization before listing Projects", async () => {
    requireWorkspaceAccessMock.mockRejectedValueOnce(
      new HTTPException(404, { message: "Workspace not found" }),
    );
    await expect(resolveImageProjectId(chatTurn(), undefined)).rejects.toThrow(
      /not one your owner can open/,
    );
    expect(projectFindManyMock).not.toHaveBeenCalled();

    vi.mocked(runtime.mayActForOwner).mockResolvedValueOnce(false);
    await expect(
      checkImageRequest(
        runtime,
        chatTurn({ source: "SCHEDULE" }),
        { prompt: "Square meetup graphic", maxCredits: 10 },
        "call-unauth",
      ),
    ).rejects.toThrow(/only when a person asks in chat/);
    expect(projectFindManyMock).not.toHaveBeenCalled();
  });

  it("checkImageRequest resolves a single open workspace Project when projectId is omitted", async () => {
    projectFindManyMock.mockResolvedValueOnce([
      {
        id: "project-only",
        name: "Company marketing",
        workspace: { organization: { name: "Acme" } },
      },
    ]);
    const checked = await checkImageRequest(
      runtime,
      chatTurn(),
      { prompt: "Square meetup graphic", aspectRatio: "1:1", maxCredits: 25 },
      "call-auto-project",
    );
    expect(checked.input.projectId).toBe("project-only");
    expect(requireProjectAccessMock).toHaveBeenCalledWith({
      projectId: "project-only",
      workspaceId: "workspace-1",
      userId: "user-1",
    });
  });

  describe("Creative Studio design mode", () => {
    const cusoTurn = () =>
      ({
        ...chatTurn(),
        turn: {
          ...chatTurn().turn,
          versionId: "cmo-v37",
        },
      }) as AuthorizedSokoBotRuntime;

    it("accepts Cuso design mode when maxCredits covers the creative harness quote", async () => {
      const checked = await checkImageRequest(
        runtime,
        cusoTurn(),
        {
          projectId: "project-1",
          prompt: "Launch graphic comparing old and new workflow",
          maxCredits: 85,
          design: {
            kind: "comparison_diagram",
            headline: "Two clicks instead of twelve",
            channel: "x",
            allowPhoto: false,
          },
        },
        "call-design-ok",
      );
      expect(checked.model.id).toBe("studio-creative-harness");
      expect(checked.credits).toBe(85);
      expect(checked.settings.aspectRatio).toBe("16:9");
      expect(checked.design).toEqual({
        kind: "comparison_diagram",
        headline: "Two clicks instead of twelve",
        channel: "x",
        allowPhoto: false,
      });
    });

    it("refuses design mode when maxCredits is below the creative harness quote", async () => {
      await expect(
        checkImageRequest(
          runtime,
          cusoTurn(),
          {
            projectId: "project-1",
            prompt: "Launch graphic",
            maxCredits: 10,
            design: { kind: "launch_graphic" },
          },
          "call-design-low-budget",
        ),
      ).rejects.toThrow(/requires maxCredits of at least 85/);
    });

    it("refuses design mode for non-Cuso bots", async () => {
      await expect(
        checkImageRequest(
          runtime,
          chatTurn(),
          {
            projectId: "project-1",
            prompt: "Launch graphic",
            maxCredits: 25,
            design: { kind: "launch_graphic" },
          },
          "call-design-non-cuso",
        ),
      ).rejects.toThrow(/only Cuso/);
    });

    it("enforces mutual exclusivity with meme, styleReferenceId, headline, and model", async () => {
      await expect(
        checkImageRequest(
          runtime,
          cusoTurn(),
          {
            projectId: "project-1",
            prompt: "Launch graphic",
            maxCredits: 25,
            design: { kind: "launch_graphic" },
            meme: { layout: "top_bar", topText: "When prod ships" },
          },
          "call-design-meme",
        ),
      ).rejects.toThrow(/cannot be combined with meme/);

      await expect(
        checkImageRequest(
          runtime,
          cusoTurn(),
          {
            projectId: "project-1",
            prompt: "Launch graphic",
            maxCredits: 25,
            design: { kind: "launch_graphic" },
            styleReferenceId: "019a0000-0000-7000-8000-000000000001",
          },
          "call-design-style",
        ),
      ).rejects.toThrow(/leave styleReferenceId and top-level headline out/);

      await expect(
        checkImageRequest(
          runtime,
          cusoTurn(),
          {
            projectId: "project-1",
            prompt: "Launch graphic",
            maxCredits: 25,
            design: { kind: "launch_graphic" },
            model: "muse-image",
          },
          "call-design-model",
        ),
      ).rejects.toThrow(/leave model out when passing design/);
    });
  });
});
