import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  turnFindUniqueMock,
  runtimeEventFindFirstMock,
  sokoBotFindUniqueMock,
  socialPostFindManyMock,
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
  const socialPostFindManyMock = vi.fn();
  return {
    turnFindUniqueMock,
    runtimeEventFindFirstMock,
    sokoBotFindUniqueMock,
    socialPostFindManyMock,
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
      socialPost: { findMany: socialPostFindManyMock },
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
  OverdueScheduledPostResetError: class OverdueScheduledPostResetError extends Error {},
}));

vi.mock("@/services/social-post-publisher.service", () => ({
  publishSocialPostNow: socialPublishMock,
}));

vi.mock("./social-destination", () => ({
  claimAccountQuestion: vi.fn(async () => undefined),
  requireChosenSocialDestination: vi.fn(async () => ({})),
}));

import type { SokoBotCapability } from "@sokosumi/soko-bot";
import { DisallowedMovedQuoteStatusError } from "@/helpers/social-post-quote";
import {
  evaluateSocialWriteAuthority,
  evaluateTurnWebTaint,
  mintTurnOwnerAuthority,
  TAINTED_SOCIAL_OVERDUE_UPDATE_DETAIL,
  TAINTED_SOCIAL_UNSENT_DETAIL,
} from "@/lib/soko-bot/owner-authority";
import {
  isTaintBlocked,
  SokoBotTaintedActionError,
} from "@/lib/soko-bot/turn-loop";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  pinToBotProject,
  SokoBotRuntimeValidationError,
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
const QUOTE_POST_ID = "01960001-0001-7001-8001-000000000053";
const SECOND_QUOTE_POST_ID = "01960001-0001-7001-8001-000000000054";
const TURN_ID = "01960001-0001-7001-8001-000000000060";
const ROOT_TURN_ID = "01960001-0001-7001-8001-000000000061";
const SESSION_ID = "01960001-0001-7001-8001-000000000070";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const futureIso = (offsetMs: number) =>
  new Date(Date.now() + offsetMs).toISOString();
const pastIso = (offsetMs: number) =>
  new Date(Date.now() - offsetMs).toISOString();

function makePost(overrides: Record<string, unknown> = {}) {
  const now = pastIso(HOUR_MS);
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
    scheduledAt: futureIso(7 * DAY_MS),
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
    sokoBot: {
      userId: null as string | null,
      projectId: PROJECT_ID as string | null,
    },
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
    socialPostFindManyMock.mockResolvedValue([]);
    socialGetMock.mockResolvedValue(makePost({ status: "SCHEDULED" }));
    // Mirrors social-posts.service.ts:1678-1699: bot-created posts stay NEEDS_APPROVAL even with scheduledAt.
    socialCreateMock.mockImplementation(
      async (input: { scheduledAt?: Date; sokoBotId?: string }) =>
        makePost({
          status: input.sokoBotId
            ? "NEEDS_APPROVAL"
            : input.scheduledAt
              ? "SCHEDULED"
              : "DRAFT",
          scheduledAt: input.scheduledAt?.toISOString() ?? null,
        }),
    );
    socialUpdateMock.mockImplementation(async (input: { postId: string }) =>
      makePost({ id: input.postId, revision: 3 }),
    );
    // Mirrors social-posts.service.ts:2128-2133: rescheduling a NEEDS_APPROVAL post keeps NEEDS_APPROVAL.
    socialScheduleMock.mockImplementation(
      async (input: {
        projectId: string;
        postId: string;
        workspaceId: string;
        scheduledAt: Date;
      }) => {
        const existing = await socialGetMock(
          {
            projectId: input.projectId,
            postId: input.postId,
            workspaceId: input.workspaceId,
          },
          tx,
        );
        return makePost({
          id: input.postId,
          status:
            existing?.status === "NEEDS_APPROVAL"
              ? "NEEDS_APPROVAL"
              : "SCHEDULED",
          scheduledAt: input.scheduledAt.toISOString(),
          revision: 3,
        });
      },
    );
    socialCancelMock.mockImplementation(async (input: { postId: string }) =>
      makePost({
        id: input.postId,
        status: "CANCELED",
        canceledAt: new Date().toISOString(),
        revision: 3,
      }),
    );
    socialPublishMock.mockResolvedValue(makePost({ status: "PUBLISHED" }));
  });

  it("allows direct top-level owner CHAT on a flagged version to update, reschedule, cancel, and schedule unsent posts under web taint", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);
    const createSlot = futureIso(8 * DAY_MS);
    const rescheduleSlot = futureIso(9 * DAY_MS);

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
            ? { text: "New post", scheduledAt: createSlot }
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
            scheduledAt: rescheduleSlot,
          }),
          authorized,
        ),
      ).resolves.toMatchObject({
        id: POST_ID,
        status: status === "NEEDS_APPROVAL" ? "NEEDS_APPROVAL" : "SCHEDULED",
        scheduledAt: rescheduleSlot,
      });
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
          scheduledAt: createSlot,
        }),
        authorized,
      ),
    ).resolves.toMatchObject({
      id: POST_ID,
      status: "NEEDS_APPROVAL",
      scheduledAt: createSlot,
    });
    expect(socialCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        sokoBotId: BOT_ID,
        scheduledAt: new Date(createSlot),
      }),
      tx,
    );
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
            scheduledAt: futureIso(8 * DAY_MS),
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
          scheduledAt: futureIso(8 * DAY_MS),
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

  it("blocks background children of an owner CHAT (parentTurnId !== null) even on a flagged Project-pinned version", async () => {
    const rootTurn = makeTurnRow({
      id: ROOT_TURN_ID,
      parentTurnId: null,
      sokoBot: { userId: null, projectId: PROJECT_ID },
      versionId: "cmo-v25-r11b",
    });
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        id: TURN_ID,
        parentTurnId: ROOT_TURN_ID,
        parentTurn: rootTurn,
        sokoBot: { userId: null, projectId: PROJECT_ID },
        versionId: "cmo-v25-r11b",
      }),
    );
    const authorized = makeAuthorized({
      versionId: "cmo-v25-r11b",
      parentTurnId: ROOT_TURN_ID,
      sharedBot: true,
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
        scheduledAt: futureIso(8 * DAY_MS),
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
          scheduledAt: futureIso(8 * DAY_MS),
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

  it("fails closed when parentTurnId is omitted or when a flagged bot targets another Project", async () => {
    const ownerTurn = makeTurnRow({
      id: TURN_ID,
      versionId: "v37-r11b",
      sokoBot: { userId: OWNER_ID, projectId: null },
    });
    const boundAuthority = mintTurnOwnerAuthority({
      turn: ownerTurn,
      actingUserId: OWNER_ID,
      askedByKind: "OWNER",
      grantId: TURN_ID,
      targetScope: { kind: "project", projectId: PROJECT_ID },
    });
    // Missing parentTurnId fails closed on evaluateSocialWriteAuthority even with a bound Project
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
        rawInput: { projectId: PROJECT_ID },
        tainted: true,
        turnAuthority: boundAuthority,
      }),
    ).toEqual({ allowed: false, kind: "tainted" });

    // Direct evaluateTurnWebTaint also refuses background child even with bound minted authority
    expect(
      evaluateTurnWebTaint(
        {
          turn: { ...ownerTurn, id: "child-1", parentTurnId: TURN_ID },
          authority: boundAuthority,
        },
        "cancel_social_post",
        { projectId: PROJECT_ID },
      ),
    ).toEqual({ blocked: true });

    // Bound Project authority permits its own Project and refuses another Project directly in OwnerAuthority
    expect(
      evaluateSocialWriteAuthority({
        turn: {
          id: TURN_ID,
          sokoBotId: BOT_ID,
          workspaceId: WORKSPACE_ID,
          versionId: "v37-r11b",
          source: "CHAT",
          parentTurnId: null,
          chainDepth: 0,
          actingUserId: OWNER_ID,
          askedByKind: "OWNER",
          sharedBot: false,
        },
        capability: "cancel_social_post",
        rawInput: { projectId: PROJECT_ID },
        tainted: true,
        turnAuthority: boundAuthority,
      }),
    ).toEqual({
      allowed: true,
      requireUnapprovedDraft: false,
      requireUnsentPost: true,
    });
    expect(
      evaluateSocialWriteAuthority({
        turn: {
          id: TURN_ID,
          sokoBotId: BOT_ID,
          workspaceId: WORKSPACE_ID,
          versionId: "v37-r11b",
          source: "CHAT",
          parentTurnId: null,
          chainDepth: 0,
          actingUserId: OWNER_ID,
          askedByKind: "OWNER",
          sharedBot: false,
        },
        capability: "cancel_social_post",
        rawInput: { projectId: OTHER_PROJECT_ID },
        tainted: true,
        turnAuthority: boundAuthority,
      }),
    ).toEqual({ allowed: false, kind: "tainted" });

    // Project-pinned CMO bot refuses another Project at isTaintBlocked, executeSocialTool, AND pinToBotProject
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        versionId: "cmo-v25-r11b",
        sokoBot: { userId: null, projectId: PROJECT_ID },
      }),
    );
    expect(
      await isTaintBlocked(TURN_ID, "cancel_social_post", {
        projectId: OTHER_PROJECT_ID,
        postId: POST_ID,
        revision: 2,
      }),
    ).toBe(true);
    const cmoAuthorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const cmoRuntime = makeRuntime(cmoAuthorized);
    await expect(
      executeSocialTool(
        cmoRuntime,
        toolInput("cancel_social_post", {
          projectId: OTHER_PROJECT_ID,
          postId: POST_ID,
          revision: 2,
        }),
        cmoAuthorized,
      ),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(socialCancelMock).not.toHaveBeenCalled();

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
          sokoBot: {
            userId: shared ? null : OWNER_ID,
            projectId: shared ? PROJECT_ID : null,
          },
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
          scheduledAt: futureIso(8 * DAY_MS),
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

  it("retains the draft-only ceiling on an unpinned personal bot (no bound Project), and handles mid-flight taint TOCTOU, shared non-CMO teammates, and SCHEDULE turns", async () => {
    // 1) Unpinned personal bot (sokoBot.projectId === null, even on flagged v37-r11b):
    //    no Project boundary is bound, so it retains the existing draft-only / edit_drafts ceiling.
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        versionId: "v37-r11b",
        sokoBot: { userId: OWNER_ID, projectId: null },
      }),
    );
    const personalOwner = makeAuthorized({
      versionId: "v37-r11b",
      sharedBot: false,
      askedByKind: "OWNER",
      botProjectId: null,
    });
    const personalRuntime = makeRuntime(personalOwner);

    expect(await isTaintBlocked(TURN_ID, "schedule_social_post")).toBe(true);
    expect(await isTaintBlocked(TURN_ID, "cancel_social_post")).toBe(true);
    expect(
      await isTaintBlocked(TURN_ID, "create_social_post", {
        projectId: PROJECT_ID,
        text: "Dated personal post",
        scheduledAt: futureIso(8 * DAY_MS),
      }),
    ).toBe(true);
    expect(
      await isTaintBlocked(TURN_ID, "create_social_post", {
        projectId: PROJECT_ID,
        text: "Unscheduled personal draft",
      }),
    ).toBe(false);

    // Unscheduled draft creation and DRAFT edits still work under edit_drafts
    await expect(
      executeSocialTool(
        personalRuntime,
        toolInput("create_social_post", {
          projectId: PROJECT_ID,
          socialConnectionId: CONNECTION_ID,
          text: "Personal draft copy",
        }),
        personalOwner,
      ),
    ).resolves.toMatchObject({ id: POST_ID, status: "NEEDS_APPROVAL" });
    socialGetMock.mockResolvedValue(
      makePost({ status: "DRAFT", scheduledAt: null }),
    );
    await expect(
      executeSocialTool(
        personalRuntime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          text: "Personal draft edit",
        }),
        personalOwner,
      ),
    ).resolves.toMatchObject({ id: POST_ID, revision: 3 });

    // SCHEDULED edit, reschedule, cancel, dated create, and publish remain strictly blocked
    socialGetMock.mockResolvedValue(makePost({ status: "SCHEDULED" }));
    socialUpdateMock.mockClear();
    socialScheduleMock.mockClear();
    socialCancelMock.mockClear();
    socialCreateMock.mockClear();
    for (const [capability, input] of [
      [
        "update_social_post",
        {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          text: "Personal edit on scheduled",
        },
      ],
      [
        "schedule_social_post",
        {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: futureIso(8 * DAY_MS),
        },
      ],
      [
        "cancel_social_post",
        { projectId: PROJECT_ID, postId: POST_ID, revision: 2 },
      ],
      [
        "create_social_post",
        {
          projectId: PROJECT_ID,
          socialConnectionId: CONNECTION_ID,
          text: "Dated personal post",
          scheduledAt: futureIso(8 * DAY_MS),
        },
      ],
      [
        "publish_social_post",
        { projectId: PROJECT_ID, postId: POST_ID, revision: 2 },
      ],
    ] as const) {
      await expect(
        executeSocialTool(
          personalRuntime,
          toolInput(capability, input),
          personalOwner,
        ),
        `unpinned personal / ${capability}`,
      ).rejects.toThrow(SokoBotTaintedActionError);
    }
    expect(socialUpdateMock).not.toHaveBeenCalled();
    expect(socialScheduleMock).not.toHaveBeenCalled();
    expect(socialCancelMock).not.toHaveBeenCalled();
    expect(socialCreateMock).not.toHaveBeenCalled();

    // 2) Mid-flight taint TOCTOU on a pinned CMO bot: clean during pre-check, tainted inside serializableTransaction on a PUBLISHED post.
    turnFindUniqueMock.mockResolvedValue(
      makeTurnRow({
        versionId: "cmo-v25-r11b",
        sokoBot: { userId: null, projectId: PROJECT_ID },
      }),
    );
    const cmoOwner = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const cmoRuntime = makeRuntime(cmoOwner);
    socialGetMock.mockResolvedValue(
      makePost({
        status: "PUBLISHED",
        publishedAt: pastIso(DAY_MS),
      }),
    );
    runtimeEventFindFirstMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "taint-midflight" });
    socialCancelMock.mockClear();
    await expect(
      executeSocialTool(
        cmoRuntime,
        toolInput("cancel_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
        }),
        cmoOwner,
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
        sokoBot: { userId: null, projectId: PROJECT_ID },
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
      targetScope: { kind: "project", projectId: PROJECT_ID },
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
        rawInput: { projectId: PROJECT_ID },
        tainted: true,
        turnAuthority: ownerAuth,
      }),
    ).toEqual({ allowed: false, kind: "tainted" });
  });

  it("blocks in-place edits on overdue or retry-backed-off SCHEDULED posts while preserving deliberate reschedule to a future slot and cancel", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);

    const overdueCases: Array<[string, Record<string, unknown>]> = [
      [
        "overdue SCHEDULED",
        { status: "SCHEDULED", scheduledAt: pastIso(HOUR_MS) },
      ],
      [
        "overdue SCHEDULED with future nextAttemptAt backoff",
        {
          status: "SCHEDULED",
          scheduledAt: pastIso(HOUR_MS),
          nextAttemptAt: futureIso(HOUR_MS),
        },
      ],
      [
        "future SCHEDULED with pending nextAttemptAt backoff",
        {
          status: "SCHEDULED",
          scheduledAt: futureIso(DAY_MS),
          nextAttemptAt: futureIso(HOUR_MS),
        },
      ],
      [
        "SCHEDULED missing scheduledAt",
        { status: "SCHEDULED", scheduledAt: null },
      ],
    ];

    for (const [label, patch] of overdueCases) {
      socialGetMock.mockResolvedValue(makePost(patch));
      await expect(
        executeSocialTool(
          runtime,
          toolInput("update_social_post", {
            projectId: PROJECT_ID,
            postId: POST_ID,
            revision: 2,
            text: "Text edit that would reset overdue deadline",
          }),
          authorized,
        ),
        label,
      ).rejects.toThrow(TAINTED_SOCIAL_OVERDUE_UPDATE_DETAIL);
    }
    expect(socialUpdateMock).not.toHaveBeenCalled();

    // Mid-flight TOCTOU: future during pre-check, overdue inside serializableTransaction
    socialGetMock
      .mockResolvedValueOnce(
        makePost({ status: "SCHEDULED", scheduledAt: futureIso(DAY_MS) }),
      )
      .mockResolvedValueOnce(
        makePost({ status: "SCHEDULED", scheduledAt: pastIso(HOUR_MS) }),
      );
    await expect(
      executeSocialTool(
        runtime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          text: "TOCTOU overdue edit",
        }),
        authorized,
      ),
    ).rejects.toThrow(TAINTED_SOCIAL_OVERDUE_UPDATE_DETAIL);
    expect(socialUpdateMock).not.toHaveBeenCalled();

    // Batch edit saves future SCHEDULED post and refuses overdue SCHEDULED post
    socialGetMock.mockImplementation(async ({ postId }: { postId: string }) =>
      postId === POST_ID
        ? makePost({
            id: POST_ID,
            status: "SCHEDULED",
            scheduledAt: futureIso(5 * DAY_MS),
          })
        : makePost({
            id: SECOND_POST_ID,
            status: "SCHEDULED",
            scheduledAt: pastIso(HOUR_MS),
          }),
    );
    const batchResult = await executeSocialTool(
      runtime,
      toolInput("update_social_posts", {
        projectId: PROJECT_ID,
        posts: [
          { postId: POST_ID, revision: 2, text: "Future post fix" },
          { postId: SECOND_POST_ID, revision: 2, text: "Overdue post fix" },
        ],
      }),
      authorized,
    );
    expect(batchResult).toMatchObject({
      saved: [{ postId: POST_ID, revision: 3 }],
      refused: [
        {
          postId: SECOND_POST_ID,
          problem: TAINTED_SOCIAL_OVERDUE_UPDATE_DETAIL,
        },
      ],
    });
    expect(socialUpdateMock).toHaveBeenCalledTimes(1);

    // Moving an overdue SCHEDULED post deliberately to a future slot IS preserved; moving to a past slot is refused
    const futureSlot = futureIso(3 * DAY_MS);
    socialGetMock.mockResolvedValue(
      makePost({ status: "SCHEDULED", scheduledAt: pastIso(HOUR_MS) }),
    );
    await expect(
      executeSocialTool(
        runtime,
        toolInput("schedule_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: pastIso(5 * 60 * 1000),
        }),
        authorized,
      ),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(socialScheduleMock).not.toHaveBeenCalled();

    await expect(
      executeSocialTool(
        runtime,
        toolInput("schedule_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: futureSlot,
        }),
        authorized,
      ),
    ).resolves.toMatchObject({
      id: POST_ID,
      status: "SCHEDULED",
      scheduledAt: futureSlot,
    });
    expect(socialScheduleMock).toHaveBeenCalledTimes(1);

    // Canceling an overdue SCHEDULED post IS preserved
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
  });

  it("blocks schedule_social_post and cancel_social_post atomically when dependent quotes would mutate an ineligible post", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);
    const parentSlot = futureIso(2 * DAY_MS);
    const movedParentSlot = futureIso(4 * DAY_MS);
    const quoteSlot = futureIso(3 * DAY_MS);

    const makeQuoteRow = (overrides: Record<string, unknown> = {}) => ({
      id: QUOTE_POST_ID,
      status: "PUBLISHING",
      scheduledAt: new Date(quoteSlot),
      publishedAt: null,
      publishedExternalId: null,
      publishingThreadPartPosition: null,
      leaseToken: null,
      threadParts: [],
      ...overrides,
    });

    socialGetMock.mockResolvedValue(
      makePost({ status: "SCHEDULED", provider: "x", scheduledAt: parentSlot }),
    );

    const ineligibleDependents: Array<[string, Record<string, unknown>]> = [
      ["PUBLISHING dependent quote", { status: "PUBLISHING" }],
      ["FAILED dependent quote", { status: "FAILED" }],
      ["MISSED dependent quote", { status: "MISSED" }],
      [
        "SCHEDULED dependent quote holding a leaseToken",
        { status: "SCHEDULED", leaseToken: "lease-1" },
      ],
      [
        "SCHEDULED dependent quote with published thread part",
        {
          status: "SCHEDULED",
          threadParts: [
            {
              publishedAt: new Date(pastIso(HOUR_MS)),
              externalPostId: "ext-1",
            },
          ],
        },
      ],
    ];

    // 1) Direct dependent quote blocks both schedule_social_post and cancel_social_post
    for (const [label, patch] of ineligibleDependents) {
      socialPostFindManyMock.mockResolvedValue([makeQuoteRow(patch)]);
      await expect(
        executeSocialTool(
          runtime,
          toolInput("schedule_social_post", {
            projectId: PROJECT_ID,
            postId: POST_ID,
            revision: 2,
            scheduledAt: movedParentSlot,
          }),
          authorized,
        ),
        `schedule / ${label}`,
      ).rejects.toThrow(SokoBotTaintedActionError);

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
        `cancel / ${label}`,
      ).rejects.toThrow(SokoBotTaintedActionError);
    }
    expect(socialScheduleMock).not.toHaveBeenCalled();
    expect(socialCancelMock).not.toHaveBeenCalled();

    // 2) Transitive quote chain (POST_ID -> SCHEDULED QUOTE_POST_ID -> PUBLISHING SECOND_QUOTE_POST_ID) blocks schedule_social_post
    socialPostFindManyMock.mockImplementation(
      async (args: { where?: { quotedPostId?: string } }) => {
        if (args.where?.quotedPostId === POST_ID) {
          return [
            makeQuoteRow({
              id: QUOTE_POST_ID,
              status: "SCHEDULED",
              scheduledAt: new Date(quoteSlot),
            }),
          ];
        }
        if (args.where?.quotedPostId === QUOTE_POST_ID) {
          return [
            makeQuoteRow({
              id: SECOND_QUOTE_POST_ID,
              status: "PUBLISHING",
              scheduledAt: new Date(futureIso(4.5 * DAY_MS)),
            }),
          ];
        }
        return [];
      },
    );
    await expect(
      executeSocialTool(
        runtime,
        toolInput("schedule_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: movedParentSlot,
        }),
        authorized,
      ),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(socialScheduleMock).not.toHaveBeenCalled();

    // 3) Mid-flight TOCTOU: dependent quote is SCHEDULED during pre-check, then PUBLISHING inside serializableTransaction
    socialPostFindManyMock
      .mockReset()
      .mockResolvedValueOnce([makeQuoteRow({ status: "SCHEDULED" })])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeQuoteRow({ status: "PUBLISHING" })]);
    await expect(
      executeSocialTool(
        runtime,
        toolInput("schedule_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: movedParentSlot,
        }),
        authorized,
      ),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(socialScheduleMock).not.toHaveBeenCalled();

    socialPostFindManyMock
      .mockReset()
      .mockResolvedValueOnce([makeQuoteRow({ status: "SCHEDULED" })])
      .mockResolvedValueOnce([makeQuoteRow({ status: "PUBLISHING" })]);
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
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(socialCancelMock).not.toHaveBeenCalled();

    // 4) Eligible unsent dependent quote (SCHEDULED, no publication/lease state) still succeeds for both schedule and cancel
    socialPostFindManyMock.mockImplementation(
      async (args: { where?: { quotedPostId?: string } }) =>
        args.where?.quotedPostId === POST_ID
          ? [makeQuoteRow({ status: "SCHEDULED" })]
          : [],
    );
    await expect(
      executeSocialTool(
        runtime,
        toolInput("schedule_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: movedParentSlot,
        }),
        authorized,
      ),
    ).resolves.toMatchObject({
      id: POST_ID,
      status: "SCHEDULED",
      scheduledAt: movedParentSlot,
    });
    expect(socialScheduleMock).toHaveBeenCalledTimes(1);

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
  });

  it("passes forbidOverdueScheduledReset to updateSocialPost and translates a post-lock deadline crossing to SokoBotTaintedActionError", async () => {
    const { OverdueScheduledPostResetError } = await import(
      "@/services/social-posts.service"
    );
    const { executeSocialTool } = await import("./social");
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);
    const futureSlot = futureIso(2 * HOUR_MS);
    socialGetMock.mockResolvedValue(
      makePost({
        status: "SCHEDULED",
        scheduledAt: futureSlot,
        nextAttemptAt: null,
      }),
    );
    socialUpdateMock.mockRejectedValueOnce(
      new OverdueScheduledPostResetError(),
    );

    await expect(
      executeSocialTool(
        runtime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          text: "Updated copy crossing deadline under lock",
        }),
        authorized,
      ),
    ).rejects.toThrow(
      new SokoBotTaintedActionError(
        "update_social_post",
        TAINTED_SOCIAL_OVERDUE_UPDATE_DETAIL,
      ),
    );
    expect(socialUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: POST_ID,
        forbidOverdueScheduledReset: true,
      }),
      expect.anything(),
    );
  });

  it("composes R11-B taint checks with draft-only scheduledAt updates (#8630 + #8643)", async () => {
    const authorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const runtime = makeRuntime(authorized);
    const nextSlot = futureIso(5 * DAY_MS);

    // 1) PUBLISHED / FAILED target post still throws SokoBotTaintedActionError (never downgraded).
    for (const status of ["PUBLISHED", "FAILED"] as const) {
      socialGetMock.mockResolvedValueOnce(
        makePost({
          status,
          publishedAt: status === "PUBLISHED" ? pastIso(HOUR_MS) : null,
        }),
      );
      await expect(
        executeSocialTool(
          runtime,
          toolInput("update_social_post", {
            projectId: PROJECT_ID,
            postId: POST_ID,
            revision: 2,
            scheduledAt: nextSlot,
          }),
          authorized,
        ),
        status,
      ).rejects.toThrow(
        new SokoBotTaintedActionError(
          "update_social_post",
          TAINTED_SOCIAL_UNSENT_DETAIL,
        ),
      );
    }
    expect(socialUpdateMock).not.toHaveBeenCalled();

    // 2) Future SCHEDULED target post refuses update_social_post({ scheduledAt }) with validation error directing to schedule_social_post.
    socialGetMock.mockResolvedValue(
      makePost({
        status: "SCHEDULED",
        scheduledAt: futureIso(2 * DAY_MS),
      }),
    );
    await expect(
      executeSocialTool(
        runtime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: nextSlot,
        }),
        authorized,
      ),
    ).rejects.toThrow(SokoBotRuntimeValidationError);
    expect(socialUpdateMock).not.toHaveBeenCalled();

    // 3) DRAFT target post with scheduledAt forwards both allowedQuoteStatuses (draft-only) and forbidOverdueScheduledReset,
    //    translating FAILED moved quotes to SokoBotTaintedActionError and SCHEDULED moved quotes to validation error.
    socialGetMock.mockResolvedValue(
      makePost({
        status: "DRAFT",
        scheduledAt: futureIso(2 * DAY_MS),
      }),
    );
    socialUpdateMock.mockRejectedValueOnce(
      new DisallowedMovedQuoteStatusError({
        id: QUOTE_POST_ID,
        status: "FAILED",
      }),
    );
    await expect(
      executeSocialTool(
        runtime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: nextSlot,
        }),
        authorized,
      ),
    ).rejects.toThrow(
      new SokoBotTaintedActionError(
        "update_social_post",
        TAINTED_SOCIAL_UNSENT_DETAIL,
      ),
    );
    expect(socialUpdateMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        postId: POST_ID,
        scheduledAt: new Date(nextSlot),
        forbidOverdueScheduledReset: true,
        allowedQuoteStatuses: new Set(["DRAFT", "NEEDS_APPROVAL"]),
      }),
      expect.anything(),
    );

    socialUpdateMock.mockRejectedValueOnce(
      new DisallowedMovedQuoteStatusError({
        id: QUOTE_POST_ID,
        status: "SCHEDULED",
      }),
    );
    await expect(
      executeSocialTool(
        runtime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 2,
          scheduledAt: nextSlot,
        }),
        authorized,
      ),
    ).rejects.toThrow(SokoBotRuntimeValidationError);
  });

  it("refuses out-of-scope update_social_post and update_social_posts during scoped cmo:production turns while resolving parent videoOf links, skipping media reads before rejection, failing closed on empty entryIds, and allowing in-scope posts and normal chat turns", async () => {
    const VERSION_ID = "01960001-0001-7001-8001-0000000000f1";
    const COPY_POST_ID = "01960001-0001-7001-8001-000000000043";
    const prodClientTurnId = `cmo:production:${BOT_ID}:1795249520088:1:0`;
    const authorized: AuthorizedSokoBotRuntime = {
      ...makeAuthorized({ versionId: "cmo-v25-r11b", source: "EVENT" }),
      turn: {
        ...makeAuthorized({ versionId: "cmo-v25-r11b", source: "EVENT" }).turn,
        clientTurnId: prodClientTurnId,
      },
    };
    const runtime = makeRuntime(authorized);

    turnFindUniqueMock.mockResolvedValue({
      ...makeTurnRow({ source: "EVENT" }),
      clientTurnId: prodClientTurnId,
    });
    let snapshotEntryIds: string[] = ["entry-new"];
    runtimeEventFindFirstMock.mockImplementation(
      async (args?: { where?: { type?: string } }) =>
        args?.where?.type === "cmo.production.snapshot"
          ? {
              data: {
                versionId: VERSION_ID,
                approvedAtMs: 1_795_249_520_088,
                postRevisions: {},
                entryIds: snapshotEntryIds,
              },
            }
          : null,
    );
    socialPostFindManyMock.mockImplementation(
      async (args?: { where?: { id?: { in?: string[] } } }) => {
        const ids = args?.where?.id?.in;
        const rows = [
          {
            id: POST_ID,
            planning: {
              id: "entry-new",
              title: "Scoped launch post",
              format: "post",
            },
          },
          {
            id: COPY_POST_ID,
            planning: {
              id: "entry-new-copy",
              title: "Scoped video copy",
              format: "talking_video",
              videoOf: POST_ID,
            },
          },
          {
            id: SECOND_POST_ID,
            planning: {
              id: "entry-untouched",
              title: "Untouched existing draft",
              format: "post",
            },
          },
        ];
        return ids ? rows.filter((row) => ids.includes(row.id)) : rows;
      },
    );
    socialUpdateMock.mockResolvedValue(
      makePost({ id: POST_ID, status: "DRAFT", revision: 2 }),
    );

    // Out-of-scope single update_social_post is rejected BEFORE resolveSocialPostMedia
    await expect(
      executeSocialTool(
        runtime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: SECOND_POST_ID,
          revision: 1,
          text: "Rewritten untouched post",
        }),
        authorized,
      ),
    ).rejects.toThrow(
      "This production run is scoped only to changed calendar entries; leave untouched posts alone.",
    );
    expect(runtime.resolveSocialPostMedia).not.toHaveBeenCalled();
    expect(socialUpdateMock).not.toHaveBeenCalled();

    // Persisted video copy whose planning.videoOf points to parent SocialPost UUID is allowed
    socialUpdateMock.mockResolvedValueOnce(
      makePost({ id: COPY_POST_ID, status: "DRAFT", revision: 2 }),
    );
    await expect(
      executeSocialTool(
        runtime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: COPY_POST_ID,
          revision: 1,
          text: "Updated video copy",
        }),
        authorized,
      ),
    ).resolves.toMatchObject({ id: COPY_POST_ID });

    // Mixed batch update_social_posts saves in-scope POST_ID and refuses out-of-scope SECOND_POST_ID
    const batchResult = (await executeSocialTool(
      runtime,
      toolInput("update_social_posts", {
        projectId: PROJECT_ID,
        posts: [
          { postId: POST_ID, revision: 1, text: "Updated scoped launch post" },
          {
            postId: SECOND_POST_ID,
            revision: 1,
            text: "Untouched existing draft",
          },
        ],
      }),
      authorized,
    )) as {
      saved: { postId: string }[];
      refused: { postId: string; problem: string }[];
    };
    expect(batchResult.saved).toEqual([
      expect.objectContaining({ postId: POST_ID }),
    ]);
    expect(batchResult.refused).toEqual([
      {
        postId: SECOND_POST_ID,
        problem:
          "This production run is scoped only to changed calendar entries; leave untouched posts alone.",
      },
    ]);

    // Explicit empty entryIds fails closed on update_social_post
    snapshotEntryIds = [];
    await expect(
      executeSocialTool(
        runtime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: POST_ID,
          revision: 1,
          text: "Blocked by empty scope",
        }),
        authorized,
      ),
    ).rejects.toThrow(
      "This production run is scoped only to changed calendar entries; leave untouched posts alone.",
    );

    // Normal CHAT turn remains unrestricted even for entry-untouched
    const chatAuthorized = makeAuthorized({ versionId: "cmo-v25-r11b" });
    const chatRuntime = makeRuntime(chatAuthorized);
    turnFindUniqueMock.mockResolvedValue(makeTurnRow());
    socialUpdateMock.mockResolvedValueOnce(
      makePost({ id: SECOND_POST_ID, status: "DRAFT", revision: 2 }),
    );
    await expect(
      executeSocialTool(
        chatRuntime,
        toolInput("update_social_post", {
          projectId: PROJECT_ID,
          postId: SECOND_POST_ID,
          revision: 1,
          text: "Edited in chat",
        }),
        chatAuthorized,
      ),
    ).resolves.toMatchObject({ id: SECOND_POST_ID });
  });
});
