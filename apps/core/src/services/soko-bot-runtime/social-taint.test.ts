import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  turnFindUniqueMock,
  runtimeEventFindFirstMock,
  sokoBotFindUniqueMock,
  socialGetMock,
  socialCreateMock,
  socialUpdateMock,
  socialScheduleMock,
  socialCancelMock,
  socialPublishMock,
  prepareMediaMock,
  botSocialPostUpdateProblemsMock,
  monthSiblingsStampMock,
  requireMonthPostPictureMock,
  commitActionReceiptMock,
  tx,
} = vi.hoisted(() => {
  const turnFindUniqueMock = vi.fn();
  const runtimeEventFindFirstMock = vi.fn();
  const sokoBotFindUniqueMock = vi.fn();
  return {
    turnFindUniqueMock,
    runtimeEventFindFirstMock,
    sokoBotFindUniqueMock,
    socialGetMock: vi.fn(),
    socialCreateMock: vi.fn(),
    socialUpdateMock: vi.fn(),
    socialScheduleMock: vi.fn(),
    socialCancelMock: vi.fn(),
    socialPublishMock: vi.fn(),
    prepareMediaMock: vi.fn(
      async (input: { media?: unknown; threadParts?: unknown }) => ({
        media: input.media,
        threadParts: input.threadParts,
      }),
    ),
    botSocialPostUpdateProblemsMock: vi.fn(async () => []),
    monthSiblingsStampMock: vi.fn(async () => null),
    requireMonthPostPictureMock: vi.fn(async () => undefined),
    commitActionReceiptMock: vi.fn(async () => undefined),
    tx: {
      sokoBotTurn: { findUnique: turnFindUniqueMock },
      sokoBotRuntimeEvent: { findFirst: runtimeEventFindFirstMock },
      sokoBot: { findUnique: sokoBotFindUniqueMock },
    },
  };
});

vi.mock("@sokosumi/soko-bot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sokosumi/soko-bot")>();
  return {
    ...actual,
    getSokoBotVersion: (id?: string | null) => {
      if (id === "cmo-v25-r11b") {
        return {
          ...actual.getSokoBotVersion("cmo-v25"),
          id: "cmo-v25-r11b",
          taintedOwnerPostOps: true as const,
        };
      }
      if (id === "v37-r11b") {
        return {
          ...actual.getSokoBotVersion("v37"),
          id: "v37-r11b",
          taintedOwnerPostOps: true as const,
        };
      }
      return actual.getSokoBotVersion(id);
    },
  };
});

vi.mock("@/lib/db/prisma", () => ({
  default: tx,
}));

vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async <T>(work: (client: typeof tx) => Promise<T>) =>
    work(tx),
}));

vi.mock("@/lib/soko-bot/action-receipts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soko-bot/action-receipts")>()),
  commitActionReceipt: commitActionReceiptMock,
}));

vi.mock("@/services/social-posts.service", () => ({
  getSocialPost: socialGetMock,
  createSocialPost: socialCreateMock,
  updateSocialPost: socialUpdateMock,
  scheduleSocialPost: socialScheduleMock,
  cancelSocialPost: socialCancelMock,
  prepareSocialPostMutationMedia: prepareMediaMock,
  botSocialPostUpdateProblems: botSocialPostUpdateProblemsMock,
  monthSiblingsStamp: monthSiblingsStampMock,
  requireMonthPostPicture: requireMonthPostPictureMock,
  ownMessageProblem: vi.fn(async () => null),
  linkedInOpeningProblem: vi.fn(async () => null),
  listSocialPosts: vi.fn(),
  withSocialPostBatch: async (
    _ids: Set<string>,
    work: () => Promise<unknown>,
  ) => work(),
  MonthPostsChangedError: class MonthPostsChangedError extends Error {},
}));

vi.mock("@/services/social-post-publisher.service", () => ({
  publishSocialPostNow: socialPublishMock,
}));

vi.mock("./social-destination", () => ({
  claimAccountQuestion: vi.fn(async () => undefined),
  requireChosenSocialDestination: vi.fn(async () => ({})),
}));

import type { SokoBotCapability } from "@sokosumi/soko-bot";
import {
  evaluateSocialWriteAuthority,
  evaluateTurnWebTaint,
  mintTurnOwnerAuthority,
} from "@/lib/soko-bot/owner-authority";
import {
  isTaintBlocked,
  SokoBotTaintedActionError,
} from "@/lib/soko-bot/turn-loop";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  pinToBotProject,
} from "../soko-bot-runtime.service";
import type { RuntimeOperations } from "./operations";
import { executeSocialTool } from "./social";

const OWNER_ID = "01960001-0001-7001-8001-000000000001";
const TEAMMATE_ID = "01960001-0001-7001-8001-000000000002";
const WORKSPACE_ID = "01960001-0001-7001-8001-000000000010";
const BOT_ID = "01960001-0001-7001-8001-000000000020";
const PROJECT_ID = "01960001-0001-7001-8001-000000000030";
const OTHER_PROJECT_ID = "01960001-0001-7001-8001-000000000031";
const CONNECTION_ID = "01960001-0001-7001-8001-000000000040";
const POST_ID = "01960001-0001-7001-8001-000000000050";
const SECOND_POST_ID = "01960001-0001-7001-8001-000000000051";
const THIRD_POST_ID = "01960001-0001-7001-8001-000000000052";
const TURN_ID = "01960001-0001-7001-8001-000000000060";
const ROOT_TURN_ID = "01960001-0001-7001-8001-000000000061";
const SESSION_ID = "01960001-0001-7001-8001-000000000070";

function makePost(overrides: Record<string, unknown> = {}) {
  const now = "2026-11-28T10:00:00.000Z";
  return {
    id: POST_ID,
    projectId: PROJECT_ID,
    provider: "linkedin" as const,
    text: "Upcoming launch post",
    firstComment: null,
    media: [],
    quotedPostId: null,
    quotedPost: null,
    needsAttentionReason: null,
    waitingForQuotedPost: false,
    threadParts: [],
    publishingThreadPartPosition: null,
    failedThreadPartPosition: null,
    partiallyPublished: false,
    isThread: false,
    threadPartCount: 1,
    publishedThreadPartCount: 0,
    status: "SCHEDULED" as const,
    scheduledAt: "2026-12-05T09:00:00.000Z",
    timezone: "UTC",
    socialConnection: null,
    creator: {
      kind: "sokoBot" as const,
      id: BOT_ID,
      name: "Cuso",
      avatarUrl: null,
    },
    scheduledByUserId: OWNER_ID,
    canceledAt: null,
    publishedAt: null,
    publishedExternalId: null,
    publishedUrl: null,
    lastError: null,
    attemptCount: 0,
    nextAttemptAt: null,
    lastAttemptAt: null,
    lastAttempt: null,
    revision: 2,
    createdAt: now,
    updatedAt: now,
    canEdit: true,
    canSchedule: true,
    canCancel: true,
    canPublishNow: true,
    canApprove: false,
    canReject: false,
    canDuplicate: false,
    connectionNeedsReconnect: false,
    ...overrides,
  };
}

function makeTurnRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TURN_ID,
    sokoBotId: BOT_ID,
    workspaceId: WORKSPACE_ID,
    versionId: "cmo-v25-r11b",
    source: "CHAT",
    status: "RUNNING",
    clientTurnId: "chat:1",
    parentTurnId: null as string | null,
    askedByUserId: OWNER_ID as string | null,
    requestedByUserId: OWNER_ID as string | null,
    chainDepth: 0,
    sokoBot: { userId: null as string | null },
    parentTurn: null as Record<string, unknown> | null,
    ...overrides,
  };
}

function makeAuthorized(
  overrides: {
    versionId?: string | null;
    source?: string | null;
    parentTurnId?: string | null;
    chainDepth?: number;
    actingUserId?: string | null;
    askedByKind?: "OWNER" | "TEAMMATE" | "ASSISTANT";
    sharedBot?: boolean;
    botProjectId?: string | null;
  } = {},
): AuthorizedSokoBotRuntime {
  const sharedBot = overrides.sharedBot ?? true;
  return {
    scope: "mainnet" as never,
    provenance: {} as never,
    grant: {} as never,
    toolCallLimit: 50,
    askedByKind: overrides.askedByKind ?? (sharedBot ? "TEAMMATE" : "OWNER"),
    reader: {
      userId:
        overrides.actingUserId === undefined
          ? OWNER_ID
          : overrides.actingUserId,
      audience: overrides.askedByKind ?? (sharedBot ? "TEAMMATE" : "OWNER"),
      sharedScope: sharedBot
        ? {
            kind: "project",
            sokoBotId: BOT_ID,
            workspaceId: WORKSPACE_ID,
            projectId: overrides.botProjectId ?? PROJECT_ID,
          }
        : null,
    } as never,
    turn: {
      id: TURN_ID,
      sokoBotId: BOT_ID,
      actingUserId:
        overrides.actingUserId === undefined
          ? OWNER_ID
          : overrides.actingUserId,
      requestedByUserId: OWNER_ID,
      askedByUserId: OWNER_ID,
      parentTurnId:
        overrides.parentTurnId === undefined ? null : overrides.parentTurnId,
      botProjectId:
        overrides.botProjectId === undefined
          ? sharedBot
            ? PROJECT_ID
            : null
          : overrides.botProjectId,
      workspaceId: WORKSPACE_ID,
      eveSessionId: SESSION_ID,
      versionId: overrides.versionId ?? "cmo-v25-r11b",
      source: overrides.source ?? "CHAT",
      clientTurnId: "chat:1",
      chainDepth: overrides.chainDepth ?? 0,
    },
    classificationConfidence: 1,
  };
}

function makeRuntime(authorized: AuthorizedSokoBotRuntime): RuntimeOperations {
  const ops = {
    requireSocialAccess: vi.fn(async () => ({
      id: WORKSPACE_ID,
      organizationId: "org-1",
    })),
    requireCmoExecution: vi.fn(async () => undefined),
    requireMutationAuthority: vi.fn(async () => undefined),
    resolveSocialPostMedia: vi.fn(async () => ({
      media: undefined,
      threadParts: undefined,
    })),
    executeTool: vi.fn(async (nested: ExecuteSokoBotToolInput) =>
      executeSocialTool(ops, nested, authorized),
    ),
  } as unknown as RuntimeOperations;
  return ops;
}

function toolInput(
  capability: SokoBotCapability,
  input: Record<string, unknown>,
  toolCallId = `call-${capability}`,
): ExecuteSokoBotToolInput {
  return {
    turnId: TURN_ID,
    sessionId: SESSION_ID,
    capability,
    toolCallId,
    input,
  };
}

describe("R11-B taintedOwnerPostOps opt-in social post taint boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Every test runs on a web-tainted turn unless explicitly overridden.
    runtimeEventFindFirstMock.mockResolvedValue({ id: "taint-web-1" });
    turnFindUniqueMock.mockResolvedValue(makeTurnRow());
    socialGetMock.mockResolvedValue(makePost({ status: "SCHEDULED" }));
    socialCreateMock.mockImplementation(async (input: { scheduledAt?: Date }) =>
      makePost({
        status: input.scheduledAt ? "SCHEDULED" : "DRAFT",
        scheduledAt: input.scheduledAt?.toISOString() ?? null,
      }),
    );
    socialUpdateMock.mockImplementation(async (input: { postId: string }) =>
      makePost({ id: input.postId, revision: 3 }),
    );
    socialScheduleMock.mockImplementation(
      async (input: { postId: string; scheduledAt: Date }) =>
        makePost({
          id: input.postId,
          status: "SCHEDULED",
          scheduledAt: input.scheduledAt.toISOString(),
          revision: 3,
        }),
    );
    socialCancelMock.mockImplementation(async (input: { postId: string }) =>
      makePost({
        id: input.postId,
        status: "CANCELED",
        canceledAt: "2026-11-28T11:00:00.000Z",
        revision: 3,
      }),
    );
    socialPublishMock.mockResolvedValue(makePost({ status: "PUBLISHED" }));
  });

  it("allows direct top-level owner CHAT on a flagged version to update, reschedule, cancel, and schedule unsent posts under web taint", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);

    for (const capability of [
      "create_social_post",
      "update_social_post",
      "update_social_posts",
      "schedule_social_post",
      "cancel_social_post",
    ] as const) {
      expect(
        await isTaintBlocked(
          TURN_ID,
          capability,
          capability === "create_social_post"
            ? { text: "New post", scheduledAt: "2026-12-06T10:00:00.000Z" }
            : undefined,
        ),
      ).toBe(false);
    }

    for (const status of ["DRAFT", "NEEDS_APPROVAL", "SCHEDULED"] as const) {
      socialGetMock.mockResolvedValue(makePost({ status }));
      socialUpdateMock.mockClear();
      await expect(
        executeSocialTool(
          runtime,
          toolInput("update_social_post", {
            projectId: PROJECT_ID,
            postId: POST_ID,
            revision: 2,
            text: "Updated from fetched page",
          }),
          authorized,
        ),
      ).resolves.toMatchObject({ id: POST_ID, revision: 3 });
      expect(socialUpdateMock).toHaveBeenCalledTimes(1);

      socialScheduleMock.mockClear();
      await expect(
        executeSocialTool(
          runtime,
          toolInput("schedule_social_post", {
            projectId: PROJECT_ID,
            postId: POST_ID,
            revision: 2,
            scheduledAt: "2026-12-06T14:00:00.000Z",
          }),
          authorized,
        ),
      ).resolves.toMatchObject({ id: POST_ID, status: "SCHEDULED" });
      expect(socialScheduleMock).toHaveBeenCalledTimes(1);

      socialCancelMock.mockClear();
      await expect(
        executeSocialTool(
          runtime,
          toolInput("cancel_social_post", {
            projectId: PROJECT_ID,
            postId: POST_ID,
            revision: 2,
          }),
          authorized,
        ),
      ).resolves.toMatchObject({ id: POST_ID, status: "CANCELED" });
      expect(socialCancelMock).toHaveBeenCalledTimes(1);
    }

    await expect(
      executeSocialTool(
        runtime,
        toolInput("create_social_post", {
          projectId: PROJECT_ID,
          socialConnectionId: CONNECTION_ID,
          text: "Video launch summary",
          scheduledAt: "2026-12-07T09:00:00.000Z",
        }),
        authorized,
      ),
    ).resolves.toMatchObject({ id: POST_ID, status: "SCHEDULED" });
  });

  it("saves DRAFT and SCHEDULED posts while refusing PUBLISHED posts in a tainted flagged update_social_posts batch", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);
    socialGetMock.mockImplementation(async ({ postId }: { postId: string }) => {
      if (postId === POST_ID) return makePost({ id: POST_ID, status: "DRAFT" });
      if (postId === SECOND_POST_ID)
        return makePost({ id: SECOND_POST_ID, status: "SCHEDULED" });
      return makePost({
        id: THIRD_POST_ID,
        status: "PUBLISHED",
        publishedAt: "2026-11-27T09:00:00.000Z",
      });
    });

    const result = await executeSocialTool(
      runtime,
      toolInput("update_social_posts", {
        projectId: PROJECT_ID,
        posts: [
          { postId: POST_ID, revision: 2, text: "Draft pricing fix" },
          {
            postId: SECOND_POST_ID,
            revision: 2,
            text: "Scheduled pricing fix",
          },
          { postId: THIRD_POST_ID, revision: 2, text: "Sent post attempt" },
        ],
      }),
      authorized,
    );

    expect(result).toMatchObject({
      saved: [
        { postId: POST_ID, revision: 3 },
        { postId: SECOND_POST_ID, revision: 3 },
      ],
      refused: [
        {
          postId: THIRD_POST_ID,
          problem: expect.stringContaining(
            "Only unsent social posts (DRAFT, NEEDS_APPROVAL, or SCHEDULED",
          ),
        },
      ],
    });
    expect(socialUpdateMock).toHaveBeenCalledTimes(2);
  });

  it("keeps publish_social_post, ad spend, external sends, and paid research strictly taint-blocked even when flagged", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);

    for (const blocked of [
      "publish_social_post",
      "create_ad_campaign",
      "update_ad_campaign",
      "edit_ad_campaign",
      "delete_ad_campaign",
      "post_chat",
      "open_direct_chat",
      "run_integration_tool",
      "add_newsletter_subscriber",
      "import_newsletter_subscribers",
      "publish_announcement",
    ] as const) {
      expect(await isTaintBlocked(TURN_ID, blocked), blocked).toBe(true);
    }
    expect(
      await isTaintBlocked(TURN_ID, "investor_warm_paths", {
        contactId: "01960001-0001-7001-8001-000000000099",
        research: true,
      }),
    ).toBe(true);

    await expect(
      executeSocialTool(
        runtime,
        toolInput("publish_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
        }),
        authorized,
      ),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(socialPublishMock).not.toHaveBeenCalled();
  });

  it("blocks PUBLISHED, PUBLISHING, FAILED, MISSED, CANCELED, and partially-published thread posts across update, schedule, and cancel", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);

    const lockedCases: Array<[string, Record<string, unknown>]> = [
      [
        "PUBLISHED",
        { status: "PUBLISHED", publishedAt: "2026-11-27T08:00:00.000Z" },
      ],
      ["PUBLISHING", { status: "PUBLISHING" }],
      ["FAILED", { status: "FAILED" }],
      ["MISSED", { status: "MISSED" }],
      ["CANCELED", { status: "CANCELED" }],
      [
        "SCHEDULED with publishedAt",
        { status: "SCHEDULED", publishedAt: "2026-11-27T08:00:00.000Z" },
      ],
      [
        "SCHEDULED with publishedExternalId",
        { status: "SCHEDULED", publishedExternalId: "ext-123" },
      ],
      [
        "SCHEDULED with publishingThreadPartPosition",
        { status: "SCHEDULED", publishingThreadPartPosition: 2 },
      ],
      [
        "SCHEDULED with partiallyPublished true",
        { status: "SCHEDULED", partiallyPublished: true },
      ],
      [
        "SCHEDULED with published thread part",
        {
          status: "SCHEDULED",
          threadParts: [
            {
              position: 1,
              text: "Part 1",
              publishedAt: "2026-11-27T08:00:00.000Z",
            },
          ],
        },
      ],
    ];

    for (const [label, patch] of lockedCases) {
      socialGetMock.mockResolvedValue(makePost(patch));
      for (const [capability, input] of [
        [
          "update_social_post",
          { projectId: PROJECT_ID, postId: POST_ID, revision: 2, text: "Edit" },
        ],
        [
          "schedule_social_post",
          {
            projectId: PROJECT_ID,
            postId: POST_ID,
            revision: 2,
            scheduledAt: "2026-12-08T09:00:00.000Z",
          },
        ],
        [
          "cancel_social_post",
          { projectId: PROJECT_ID, postId: POST_ID, revision: 2 },
        ],
      ] as const) {
        await expect(
          executeSocialTool(runtime, toolInput(capability, input), authorized),
          `${label} / ${capability}`,
        ).rejects.toThrow(SokoBotTaintedActionError);
      }
    }
    expect(socialUpdateMock).not.toHaveBeenCalled();
    expect(socialScheduleMock).not.toHaveBeenCalled();
    expect(socialCancelMock).not.toHaveBeenCalled();
  });

  it("rechecks post status inside the transaction when a SCHEDULED post transitions to PUBLISHING mid-flight (TOCTOU)", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);

    for (const [capability, input] of [
      [
        "update_social_post",
        { projectId: PROJECT_ID, postId: POST_ID, revision: 2, text: "Edit" },
      ],
      [
        "schedule_social_post",
        {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: "2026-12-08T09:00:00.000Z",
        },
      ],
      [
        "cancel_social_post",
        { projectId: PROJECT_ID, postId: POST_ID, revision: 2 },
      ],
    ] as const) {
      socialGetMock
        .mockResolvedValueOnce(makePost({ status: "SCHEDULED" }))
        .mockResolvedValueOnce(makePost({ status: "PUBLISHING" }));
      await expect(
        executeSocialTool(runtime, toolInput(capability, input), authorized),
        capability,
      ).rejects.toThrow(SokoBotTaintedActionError);
    }
    expect(socialUpdateMock).not.toHaveBeenCalled();
    expect(socialScheduleMock).not.toHaveBeenCalled();
    expect(socialCancelMock).not.toHaveBeenCalled();
  });

  it("blocks background children of an owner CHAT (parentTurnId !== null) even on a flagged version", async () => {
    const rootTurn = makeTurnRow({
      id: ROOT_TURN_ID,
      parentTurnId: null,
      sokoBot: { userId: OWNER_ID },
      versionId: "v37-r11b",
    });
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        id: TURN_ID,
        parentTurnId: ROOT_TURN_ID,
        parentTurn: rootTurn,
        sokoBot: { userId: OWNER_ID },
        versionId: "v37-r11b",
      }),
    );
    const authorized = makeAuthorized({
      versionId: "v37-r11b",
      parentTurnId: ROOT_TURN_ID,
      sharedBot: false,
      askedByKind: "OWNER",
    });
    const runtime = makeRuntime(authorized);

    // Pre-dispatch gate: schedule, cancel, publish, and create(scheduledAt) are all blocked.
    for (const blocked of [
      "schedule_social_post",
      "cancel_social_post",
      "publish_social_post",
    ] as const) {
      expect(await isTaintBlocked(TURN_ID, blocked), blocked).toBe(true);
    }
    expect(
      await isTaintBlocked(TURN_ID, "create_social_post", {
        text: "Bg scheduled",
        scheduledAt: "2026-12-08T09:00:00.000Z",
      }),
    ).toBe(true);

    // Runtime gate: editing a SCHEDULED post, rescheduling, canceling, and publishing are all blocked.
    socialGetMock.mockResolvedValue(makePost({ status: "SCHEDULED" }));
    for (const [capability, input] of [
      [
        "update_social_post",
        {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          text: "Bg edit",
        },
      ],
      [
        "schedule_social_post",
        {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: "2026-12-08T09:00:00.000Z",
        },
      ],
      [
        "cancel_social_post",
        { projectId: PROJECT_ID, postId: POST_ID, revision: 2 },
      ],
      [
        "publish_social_post",
        { projectId: PROJECT_ID, postId: POST_ID, revision: 2 },
      ],
    ] as const) {
      await expect(
        executeSocialTool(runtime, toolInput(capability, input), authorized),
        capability,
      ).rejects.toThrow(SokoBotTaintedActionError);
    }
    expect(socialUpdateMock).not.toHaveBeenCalled();
    expect(socialScheduleMock).not.toHaveBeenCalled();
    expect(socialCancelMock).not.toHaveBeenCalled();
    expect(socialPublishMock).not.toHaveBeenCalled();
  });

  it("blocks teammate turns on a personal bot, assistant turns, and delegated EVENT turns even when flagged", async () => {
    // 1) Teammate chatting on a personal bot
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        versionId: "v37-r11b",
        requestedByUserId: OWNER_ID,
        askedByUserId: TEAMMATE_ID,
        sokoBot: { userId: OWNER_ID },
      }),
    );
    for (const capability of [
      "create_social_post",
      "update_social_post",
      "update_social_posts",
      "schedule_social_post",
      "cancel_social_post",
      "publish_social_post",
    ] as const) {
      expect(
        await isTaintBlocked(TURN_ID, capability),
        `teammate/${capability}`,
      ).toBe(true);
    }

    const teammateAuthorized = makeAuthorized({
      versionId: "v37-r11b",
      actingUserId: TEAMMATE_ID,
      askedByKind: "TEAMMATE",
      sharedBot: false,
    });
    const teammateRuntime = makeRuntime(teammateAuthorized);
    await expect(
      executeSocialTool(
        teammateRuntime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          text: "Teammate edit",
        }),
        teammateAuthorized,
      ),
    ).rejects.toThrow(SokoBotTaintedActionError);

    // 2) Assistant turn (chainDepth > 0) even on Cuso
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        versionId: "cmo-v25-r11b",
        chainDepth: 1,
      }),
    );
    expect(await isTaintBlocked(TURN_ID, "update_social_post")).toBe(true);
    expect(await isTaintBlocked(TURN_ID, "schedule_social_post")).toBe(true);
    expect(await isTaintBlocked(TURN_ID, "cancel_social_post")).toBe(true);

    // 3) Delegated EVENT child under an owner CHAT
    const rootChat = makeTurnRow({
      id: ROOT_TURN_ID,
      versionId: "cmo-v25-r11b",
    });
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        id: TURN_ID,
        versionId: "cmo-v25-r11b",
        source: "EVENT",
        parentTurnId: ROOT_TURN_ID,
        parentTurn: rootChat,
      }),
    );
    expect(await isTaintBlocked(TURN_ID, "update_social_post")).toBe(true);
    expect(await isTaintBlocked(TURN_ID, "schedule_social_post")).toBe(true);
    expect(await isTaintBlocked(TURN_ID, "cancel_social_post")).toBe(true);
  });

  it("fails closed when parentTurnId is omitted or when a flagged CMO bot targets another Project", async () => {
    const ownerTurn = makeTurnRow({
      id: TURN_ID,
      versionId: "v37-r11b",
      sokoBot: { userId: OWNER_ID },
    });
    const authority = mintTurnOwnerAuthority({
      turn: ownerTurn,
      actingUserId: OWNER_ID,
      askedByKind: "OWNER",
      grantId: TURN_ID,
    });
    // Missing parentTurnId fails closed on evaluateSocialWriteAuthority
    expect(
      evaluateSocialWriteAuthority({
        turn: {
          id: TURN_ID,
          sokoBotId: BOT_ID,
          workspaceId: WORKSPACE_ID,
          versionId: "v37-r11b",
          source: "CHAT",
          actingUserId: OWNER_ID,
          askedByKind: "OWNER",
          sharedBot: false,
        },
        capability: "schedule_social_post",
        tainted: true,
        turnAuthority: authority,
      }),
    ).toEqual({ allowed: false, kind: "tainted" });

    // Direct evaluateTurnWebTaint also refuses background child even with minted authority
    expect(
      evaluateTurnWebTaint(
        {
          turn: { ...ownerTurn, id: "child-1", parentTurnId: TURN_ID },
          authority,
        },
        "cancel_social_post",
      ),
    ).toEqual({ blocked: true });

    // Project-scoped CMO bot refuses mutating posts in another Project
    sokoBotFindUniqueMock.mockResolvedValueOnce({ projectId: PROJECT_ID });
    await expect(
      pinToBotProject(
        toolInput("cancel_social_post", {
          projectId: OTHER_PROJECT_ID,
          postId: POST_ID,
          revision: 2,
        }),
        BOT_ID,
      ),
    ).rejects.toThrow("This bot works in its own Project only");
  });

  it("keeps live unflagged versions (cmo-v25, v37) strictly at the existing draft-only ceiling", async () => {
    for (const liveVersion of ["cmo-v25", "v37"] as const) {
      const shared = liveVersion === "cmo-v25";
      turnFindUniqueMock.mockResolvedValue(
        makeTurnRow({
          versionId: liveVersion,
          sokoBot: { userId: shared ? null : OWNER_ID },
        }),
      );
      expect(
        await isTaintBlocked(TURN_ID, "schedule_social_post"),
        liveVersion,
      ).toBe(true);
      expect(
        await isTaintBlocked(TURN_ID, "cancel_social_post"),
        liveVersion,
      ).toBe(true);
      expect(
        await isTaintBlocked(TURN_ID, "create_social_post", {
          text: "Scheduled",
          scheduledAt: "2026-12-08T09:00:00.000Z",
        }),
        liveVersion,
      ).toBe(true);

      const authorized = makeAuthorized({
        versionId: liveVersion,
        sharedBot: shared,
      });
      const runtime = makeRuntime(authorized);
      socialGetMock.mockResolvedValue(makePost({ status: "SCHEDULED" }));
      await expect(
        executeSocialTool(
          runtime,
          toolInput("update_social_post", {
            projectId: PROJECT_ID,
            postId: POST_ID,
            revision: 2,
            text: "Unflagged edit on scheduled",
          }),
          authorized,
        ),
        liveVersion,
      ).rejects.toThrow(SokoBotTaintedActionError);
    }
    expect(socialUpdateMock).not.toHaveBeenCalled();
  });

  it("handles personal-bot owner turns, mid-flight taint TOCTOU, shared non-CMO teammates, SCHEDULE, and watch wakes cleanly", async () => {
    // 1) Personal bot direct top-level owner CHAT (flagged v37-r11b): SCHEDULED edit/reschedule/cancel allowed, publish blocked.
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        versionId: "v37-r11b",
        sokoBot: { userId: OWNER_ID },
      }),
    );
    const personalOwner = makeAuthorized({
      versionId: "v37-r11b",
      sharedBot: false,
      askedByKind: "OWNER",
    });
    const personalRuntime = makeRuntime(personalOwner);
    socialGetMock.mockResolvedValue(makePost({ status: "SCHEDULED" }));
    await expect(
      executeSocialTool(
        personalRuntime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          text: "Personal owner edit",
        }),
        personalOwner,
      ),
    ).resolves.toMatchObject({ id: POST_ID, revision: 3 });
    await expect(
      executeSocialTool(
        personalRuntime,
        toolInput("publish_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
        }),
        personalOwner,
      ),
    ).rejects.toThrow(SokoBotTaintedActionError);

    // 2) Mid-flight taint TOCTOU: clean during pre-check, tainted inside serializableTransaction on a PUBLISHED post.
    socialGetMock.mockResolvedValue(
      makePost({
        status: "PUBLISHED",
        publishedAt: "2026-11-27T08:00:00.000Z",
      }),
    );
    runtimeEventFindFirstMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "taint-midflight" });
    socialCancelMock.mockClear();
    await expect(
      executeSocialTool(
        personalRuntime,
        toolInput("cancel_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
        }),
        personalOwner,
      ),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(socialCancelMock).not.toHaveBeenCalled();

    // 3) Shared non-CMO bot teammate (sokoBot.userId === null, profile !== "cmo"): strictly blocked.
    runtimeEventFindFirstMock.mockResolvedValue({ id: "taint-web-1" });
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        versionId: "v37-r11b",
        requestedByUserId: OWNER_ID,
        askedByUserId: TEAMMATE_ID,
        sokoBot: { userId: null },
      }),
    );
    expect(await isTaintBlocked(TURN_ID, "update_social_post")).toBe(true);
    expect(await isTaintBlocked(TURN_ID, "schedule_social_post")).toBe(true);
    expect(await isTaintBlocked(TURN_ID, "cancel_social_post")).toBe(true);

    // 4) SCHEDULE turn & watch wake (carriedUntrustedContent): strictly blocked even on flagged version.
    const scheduleRow = makeTurnRow({
      versionId: "cmo-v25-r11b",
      source: "SCHEDULE",
    });
    turnFindUniqueMock.mockResolvedValue(scheduleRow);
    expect(await isTaintBlocked(TURN_ID, "schedule_social_post")).toBe(true);
    expect(await isTaintBlocked(TURN_ID, "cancel_social_post")).toBe(true);

    const ownerAuth = mintTurnOwnerAuthority({
      turn: makeTurnRow({ versionId: "cmo-v25-r11b" }),
      actingUserId: OWNER_ID,
      askedByKind: "OWNER",
      grantId: TURN_ID,
    });
    expect(
      evaluateSocialWriteAuthority({
        turn: {
          id: TURN_ID,
          sokoBotId: BOT_ID,
          workspaceId: WORKSPACE_ID,
          versionId: "cmo-v25-r11b",
          source: "SCHEDULE",
          parentTurnId: null,
          chainDepth: 0,
          actingUserId: OWNER_ID,
          askedByKind: "OWNER",
          sharedBot: true,
        },
        capability: "cancel_social_post",
        tainted: true,
        turnAuthority: ownerAuth,
      }),
    ).toEqual({ allowed: false, kind: "tainted" });
  });
});
