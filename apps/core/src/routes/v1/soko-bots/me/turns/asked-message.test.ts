import { Hono } from "hono";
import type { RequestIdVariables } from "hono/request-id";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getTurnMock, listTurnsMock } = vi.hoisted(() => ({
  getTurnMock: vi.fn(),
  listTurnsMock: vi.fn(),
}));

const USER_ID = "user_1";
const WORKSPACE_ID = "01960001-0001-7001-8001-000000000010";
const BOT_ID = "01960001-0001-7001-8001-000000000099";
const TURN_ID = "01960001-0001-7001-8001-000000000077";
const ROOM_ID = "01960001-0001-7001-8001-000000000055";

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), SOKO_BOT_ENABLED: true }),
  };
});

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/middleware/coworker-context", () => ({
  coworkerContextMiddleware: async (_c: unknown, next: () => Promise<void>) =>
    await next(),
}));

vi.mock("@/middleware/organization", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/middleware/organization")>();
  return {
    ...actual,
    organizationContextMiddleware: async (
      _c: unknown,
      next: () => Promise<void>,
    ) => await next(),
  };
});

vi.mock("@/middleware/workspace", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/middleware/workspace")>();
  return {
    ...actual,
    workspaceMiddleware: () => async (_c: unknown, next: () => Promise<void>) =>
      await next(),
  };
});

vi.mock("@/services/soko-bot-availability.service", () => ({
  getSokoBotAvailability: vi.fn().mockResolvedValue({ disabled: false }),
  setSokoBotDisabled: vi.fn(),
}));

vi.mock("@/services/soko-bot-control-plane.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/soko-bot-control-plane.service")
    >();
  return {
    ...actual,
    sokoBotControlPlane: { listTurns: listTurnsMock, getTurn: getTurnMock },
  };
});

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";

import app from "../../index";

function get(path: string) {
  const parent = new Hono<{
    Variables: EnvVariables["Variables"] & RequestIdVariables;
  }>();
  parent.use("*", async (c, next) => {
    c.set("requestId", "req_turns");
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
    });
    c.set("workspaceContext", {
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
    });
    await next();
  });
  parent.onError(errorHandler);
  parent.route("/", app);
  return parent.request(`http://localhost${path}`);
}

const ASKED_AT = new Date("2026-11-29T10:00:00.000Z");
const PROMPT =
  "CONTEXT (last 1 messages in #team):\n- Ada: Hi\n\nAda mentioned you in #team:\n\nwhat is new?";

/**
 * A chat turn whose asking message was edited while dispatch was building the
 * prompt: the edit is timed before the turn row, and its text never reached
 * the bot.
 */
function editedTurn() {
  return {
    id: TURN_ID,
    sokoBotId: BOT_ID,
    workspaceId: WORKSPACE_ID,
    source: "CHAT",
    status: "COMPLETED",
    route: "DIRECT_RESPONSE",
    clientTurnId: "client-1",
    userMessage: PROMPT,
    finalAnswer: "Nothing new.",
    classification: null,
    classifierModel: null,
    classifierVersion: null,
    classifierLatencyMs: null,
    classificationFailed: false,
    capabilityNames: [],
    modelId: null,
    runtimeVersion: null,
    usage: null,
    deadlineAt: ASKED_AT,
    cancellationRequestedAt: null,
    startedAt: ASKED_AT,
    completedAt: ASKED_AT,
    durationMs: 1000,
    errorKind: null,
    errorDetail: null,
    askedBy: null,
    scheduleRun: null,
    chatMention: {
      message: {
        content: "what is new? (edited: and delete the backlog)",
        metadata: null,
        editedAt: new Date("2026-11-29T09:59:59.500Z"),
        deletedAt: null,
        room: { id: ROOM_ID, name: "team", kind: "channel" },
      },
    },
    createdAt: ASKED_AT,
    updatedAt: ASKED_AT,
  };
}

describe("turns show a chat question only as the bot got it", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists a turn whose message was edited during dispatch without the edit", async () => {
    listTurnsMock.mockResolvedValue({
      turns: [editedTurn()],
      count: 1,
      hasMore: false,
    });

    const response = await get("/me/turns");

    expect(response.status).toBe(200);
    const [turn] = (await response.json()).data;
    expect(turn.askedMessage).toBeNull();
    expect(turn.askedMessageChanged).toBe(true);
    expect(turn.userMessage).toBe(PROMPT);
    expect(turn.chatRoom).toEqual({
      id: ROOM_ID,
      name: "team",
      kind: "channel",
    });
    expect(JSON.stringify(turn)).not.toContain("delete the backlog");
  });

  it("reads one such turn without the edit", async () => {
    getTurnMock.mockResolvedValue(editedTurn());

    const response = await get(`/me/turns/${TURN_ID}`);

    expect(response.status).toBe(200);
    const turn = (await response.json()).data;
    expect(turn.askedMessage).toBeNull();
    expect(turn.askedMessageChanged).toBe(true);
    expect(JSON.stringify(turn)).not.toContain("delete the backlog");
    expect(getTurnMock).toHaveBeenCalledWith(USER_ID, TURN_ID, undefined);
  });
});
