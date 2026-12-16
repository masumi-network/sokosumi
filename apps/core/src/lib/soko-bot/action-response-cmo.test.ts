import type { SokoBotToolCall } from "@sokosumi/database";
import {
  ACTION_LABELS,
  SOKO_BOT_SEO_WRITE_CAPABILITIES,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getWebAppBaseUrl } from "@/config/env";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { ACTION_CAPABILITIES } from "@/lib/soko-bot/tool-effects";
import { buildActionResponse as buildScopedActionResponse } from "./action-response";

const db = vi.hoisted(() => ({
  sokoBotToolCall: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
  sokoBotTurn: { findUnique: vi.fn() },
  task: { findFirst: vi.fn(), findMany: vi.fn() },
  job: { findMany: vi.fn() },
}));
const scope = createNetworkScope("mainnet");
const buildActionResponse = buildScopedActionResponse.bind(null, scope);
vi.mock("@/lib/db/prisma", () => ({ default: db, networkPrisma: () => db }));

const projectId = "01a0f400-0000-7000-8000-000000000001";
const SEO = new Set<string>(SOKO_BOT_SEO_WRITE_CAPABILITIES);

/** A stored result rich enough that every receipt which can link does. */
function receipt(capability: string, index: number): SokoBotToolCall {
  const targetId = `01a0f400-0000-7000-8000-${String(index).padStart(12, "0")}`;
  const at = new Date(Date.UTC(2026, 10, 17, 12, 0, index));
  return {
    id: `receipt-${index}`,
    turnId: "turn-current",
    toolCallId: `call-${index}`,
    capability,
    actorBotId: "bot-one",
    inputHash: `hash-${index}`,
    input: {},
    result: {
      projectId,
      id: targetId,
      taskId: targetId,
      name: "Launch",
      filename: "hero.png",
      studioUrl: `/studio?projectId=${projectId}`,
      link: SEO.has(capability)
        ? `/seo?projectId=${projectId}&view=project`
        : "/ads/campaigns/campaign-one",
    },
    operationKey: `operation-${index}`,
    status: "COMPLETED",
    disposition: "APPLIED",
    verification: "LOCAL_TRANSACTION",
    targetId,
    effectEventId: `event-${index}`,
    observedVersion: null,
    committedAt: at,
    createdAt: at,
    updatedAt: at,
    errorKind: null,
    errorDetail: null,
    replayedReceiptId: null,
  };
}

const receipts = [...ACTION_CAPABILITIES].map(receipt);

/** What a reply in CMO.xyz must never hold: Sokosumi's routes, address, names. */
function sokosumiIn(text: string): string[] {
  return [
    /\]\(\/[^)]*\)/g,
    new RegExp(new URL(getWebAppBaseUrl()).host.replaceAll(".", "\\."), "g"),
    /sokosumi\.com\/\w+/g,
    /Sokosumi|Content Studio|Soko Bot/gi,
  ].flatMap((pattern) => text.match(pattern) ?? []);
}

async function replyOn(versionId: string, message: string) {
  db.sokoBotTurn.findUnique.mockResolvedValue({
    source: "CHAT",
    versionId,
    workspaceId: "workspace-one",
  });
  db.sokoBotToolCall.count.mockResolvedValue(0);
  db.sokoBotToolCall.findMany.mockResolvedValue(receipts);
  db.sokoBotToolCall.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) => {
      const found = receipts.find((item) => item.id === where.id);
      return found
        ? {
            ...found,
            turn: {
              requestedByUserId: "user-one",
              workspaceId: "workspace-one",
            },
          }
        : null;
    },
  );
  db.task.findFirst.mockImplementation(
    async ({ where }: { where: { id: string } }) => ({ id: where.id }),
  );
  db.task.findMany.mockResolvedValue(
    receipts.map(({ targetId }) => ({
      id: targetId,
      projectId,
      name: "Launch",
      assignee: { name: "Elena" },
      assigneeUser: null,
      assigneeSokoBot: null,
    })),
  );
  db.job.findMany.mockResolvedValue(
    receipts.map(({ targetId }) => ({ id: targetId, agentId: "agent-one" })),
  );
  const response = await buildActionResponse(prisma, "turn-current", "", true, {
    kind: "REPORT",
    message,
    question: null,
    observationToolCallIds: [],
  });
  return response.answerText;
}

describe("Cuso's replies stay inside CMO.xyz", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  const message = `The picture is ready ([Open in Content Studio](/studio?projectId=${projectId})) and the post is [scheduled](${getWebAppBaseUrl()}/social?projectId=${projectId}). The file is [hero.png](https://sokosumi.com/drive/files/file-one). It goes live on [x.com](https://x.com/acme).`;

  it("carries no Sokosumi link or name, whatever Cuso did", async () => {
    const reply = await replyOn("cmo-v1", message);
    expect(sokosumiIn(reply)).toEqual([]);
    // Receipt lines are bookkeeping; the owner reads his words only.
    expect(reply).not.toContain("Started image.");
    expect(reply).not.toContain("Created task Launch → Elena");
    expect(reply).toBe(
      "The picture is ready and the post is scheduled. The file is hero.png. It goes live on [x.com](https://x.com/acme).",
    );
  });

  it("checks receipts that do link for a Soko Bot", async () => {
    const reply = await replyOn("v19", message);
    for (const route of [
      "/studio?",
      "/social?",
      "/tasks/",
      "/drive/files/",
      "/tables/",
      "/projects/",
      "/newsletter/issues/",
      "/ads/campaigns/",
      "/agents/agent-one/jobs/",
      "/seo?",
    ])
      expect(reply).toContain(`](${route}`);
  });

  it("stays silent beside the report card when a turn only delivered something", async () => {
    db.sokoBotTurn.findUnique.mockResolvedValue({
      source: "CHAT",
      versionId: "cmo-v1",
      workspaceId: "workspace-one",
    });
    // The video was fetched and reported; nothing was written.
    db.sokoBotToolCall.findMany.mockResolvedValue([]);
    db.sokoBotToolCall.count.mockImplementation(async ({ where }) =>
      where.capability === "report_update" ? 1 : 0,
    );
    db.task.findMany.mockResolvedValue([]);
    db.job.findMany.mockResolvedValue([]);

    const narrative = {
      kind: "REPORT",
      message: null,
      question: null,
      observationToolCallIds: [],
    };
    const response = await buildActionResponse(
      prisma,
      "turn-current",
      JSON.stringify(narrative),
      true,
      narrative,
    );

    expect(response.answerText).toBe("Nothing to add.");
  });

  it.each([
    [
      "a follow-up run posts its card alone",
      "turn-parent",
      "CHAT",
      "Nothing to add.",
    ],
    // "The daily update is below." sat under the card it pointed at.
    ["a schedule posts its card alone", null, "SCHEDULE", "Nothing to add."],
    [
      "a chat turn keeps its sentence beside the card",
      null,
      "CHAT",
      "The draft waits for you.",
    ],
  ])("%s", async (_name, parentTurnId, source, expected) => {
    db.sokoBotTurn.findUnique.mockResolvedValue({
      source,
      versionId: "cmo-v1",
      workspaceId: "workspace-one",
      parentTurnId,
    });
    db.sokoBotToolCall.findMany.mockResolvedValue([
      receipt("create_social_post", 1),
    ]);
    db.sokoBotToolCall.count.mockImplementation(async ({ where }) =>
      where.capability === "report_update" ? 1 : 0,
    );
    db.task.findMany.mockResolvedValue([]);
    db.job.findMany.mockResolvedValue([]);

    const response = await buildActionResponse(
      prisma,
      "turn-current",
      "The draft waits for you.",
      true,
      {
        kind: "REPORT",
        message: "The draft waits for you.",
        question: null,
        observationToolCallIds: [],
      },
    );

    expect(response.answerText).toBe(expected);
  });

  it("does not call a post update retried on its new revision unconfirmed", async () => {
    db.sokoBotTurn.findUnique.mockResolvedValue({
      source: "CHAT",
      versionId: "cmo-v1",
      workspaceId: "workspace-one",
    });
    const postId = "01a0f400-0000-7000-8000-0000000000aa";
    const first = receipt("update_social_post", 1);
    const retried = receipt("update_social_post", 2);
    db.sokoBotToolCall.findMany.mockResolvedValue([
      {
        ...first,
        status: "FAILED",
        disposition: "REFUSED",
        targetId: null,
        errorKind: "Error",
        errorDetail: "Social post was modified, reload and retry",
        input: { projectId, postId, revision: 3, text: "Gift sets" },
      },
      {
        ...retried,
        targetId: postId,
        input: { projectId, postId, revision: 4, text: "Gift sets" },
      },
    ]);
    db.sokoBotToolCall.count.mockResolvedValue(0);
    db.task.findMany.mockResolvedValue([]);
    db.job.findMany.mockResolvedValue([]);

    const response = await buildActionResponse(
      prisma,
      "turn-current",
      "",
      true,
      {
        kind: "REPORT",
        message: "Done.",
        question: null,
        observationToolCallIds: [],
      },
    );

    expect(response.answerText).not.toContain("Not confirmed");
  });

  it.each([
    [
      "a follow-up of Cuso's that changed nothing ends silent",
      "cmo-v1",
      "turn-parent",
      "Nothing to add.",
    ],
    [
      "a chat turn of Cuso's that changed nothing still says so",
      "cmo-v1",
      null,
      "Nothing was changed in this turn.",
    ],
    [
      "another bot's follow-up that changed nothing still says so",
      "v33",
      "turn-parent",
      "Nothing was changed in this turn.",
    ],
  ])("%s", async (_name, versionId, parentTurnId, expected) => {
    db.sokoBotTurn.findUnique.mockResolvedValue({
      source: "CHAT",
      versionId,
      workspaceId: "workspace-one",
      parentTurnId,
    });
    // The finished picture was fetched; nothing was written or reported.
    db.sokoBotToolCall.findMany.mockResolvedValue([]);
    db.sokoBotToolCall.count.mockResolvedValue(0);
    db.task.findMany.mockResolvedValue([]);
    db.job.findMany.mockResolvedValue([]);

    const response = await buildActionResponse(
      prisma,
      "turn-current",
      "Here is your picture.",
      true,
    );

    expect(response.answerText).toBe(expected);
  });

  it("names no Sokosumi product in a receipt's label", () => {
    expect(sokosumiIn(Object.values(ACTION_LABELS).join("\n"))).toEqual([]);
  });
});
