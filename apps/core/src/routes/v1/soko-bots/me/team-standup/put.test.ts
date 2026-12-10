import { Hono } from "hono";
import type { RequestIdVariables } from "hono/request-id";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getStateMock, resolveMock, updateManyMock } = vi.hoisted(() => ({
  getStateMock: vi.fn(),
  resolveMock: vi.fn(),
  updateManyMock: vi.fn(),
}));

const USER_ID = "user_1";
const WORKSPACE_ID = "01960001-0001-7001-8001-000000000010";
const BOT_ID = "01960001-0001-7001-8001-000000000099";
const NOW = new Date("2026-12-02T09:00:00.000Z");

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

vi.mock("@/helpers/soko-bot-resolver", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/soko-bot-resolver")>();
  return { ...actual, memberSokoBot: resolveMock };
});

vi.mock("@/services/soko-bot-availability.service", () => ({
  getSokoBotAvailability: getSokoBotAvailabilityMock,
  setSokoBotDisabled: vi.fn(),
}));

vi.mock("@/services/soko-bot-state.service", () => ({
  getSokoBotState: getStateMock,
  getSokoBotActivity: vi.fn(),
  listSharedSokoBots: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: { sokoBot: { updateMany: updateManyMock } },
}));

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";

import app from "../../index";

const getSokoBotAvailabilityMock = vi.hoisted(() => vi.fn());

function makeBotState(overrides: Record<string, unknown> = {}) {
  return {
    id: BOT_ID,
    userId: USER_ID,
    projectId: null,
    name: "Juno",
    avatarSeed: null,
    personalityTone: null,
    personalityDetail: null,
    personalityStyle: null,
    status: "IDLE",
    runtimeVersion: null,
    lastSandboxStatus: null,
    memoryVersion: 1,
    memoryHash: null,
    lastActivityAt: NOW,
    lastTurnAt: NOW,
    lastSucceededAt: NOW,
    lastFailedAt: null,
    consecutiveTurnFailures: 0,
    leftTeamStandupAt: null,
    shareWorkContextInStandup: true,
    memoryRevisions: [],
    meetingPrepInBrief: true,
    meetingGuestResearch: true,
    meetingResearchCredits: 50,
    schedules: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function put(path: string, body: unknown) {
  const parent = new Hono<{
    Variables: EnvVariables["Variables"] & RequestIdVariables;
  }>();
  parent.use("*", async (c, next) => {
    c.set("requestId", "req_team_standup");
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
      organizationId: "org_1",
    });
    await next();
  });
  parent.onError(errorHandler);
  parent.route("/", app);
  return parent.request(`http://localhost${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  getSokoBotAvailabilityMock.mockResolvedValue({ disabled: false });
});

describe("PUT /me/team-standup and /{sokoBotId}/team-standup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveMock.mockResolvedValue({
      id: BOT_ID,
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
    });
    updateManyMock.mockResolvedValue({ count: 1 });
  });

  it("keeps { enabled } backward compatible without touching shareWorkContextInStandup", async () => {
    getStateMock.mockResolvedValue(makeBotState({ leftTeamStandupAt: NOW }));

    const response = await put("/me/team-standup", { enabled: false });

    expect(response.status).toBe(200);
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: BOT_ID, archivedAt: null },
      data: { leftTeamStandupAt: expect.any(Date) },
    });
    const json = await response.json();
    expect(json.data.joinsTeamStandup).toBe(false);
    expect(json.data.shareWorkContextInStandup).toBe(true);
  });

  it("updates only shareWorkContextInStandup when { shareWorkContext } is passed", async () => {
    getStateMock.mockResolvedValue(
      makeBotState({ shareWorkContextInStandup: false }),
    );

    const response = await put("/me/team-standup", {
      shareWorkContext: false,
    });

    expect(response.status).toBe(200);
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: BOT_ID, archivedAt: null },
      data: { shareWorkContextInStandup: false },
    });
    const json = await response.json();
    expect(json.data.joinsTeamStandup).toBe(true);
    expect(json.data.shareWorkContextInStandup).toBe(false);
  });

  it("updates both fields on /{sokoBotId}/team-standup", async () => {
    getStateMock.mockResolvedValue(
      makeBotState({
        leftTeamStandupAt: null,
        shareWorkContextInStandup: true,
      }),
    );

    const response = await put(`/${BOT_ID}/team-standup`, {
      enabled: true,
      shareWorkContext: true,
    });

    expect(response.status).toBe(200);
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: BOT_ID, archivedAt: null },
      data: { leftTeamStandupAt: null, shareWorkContextInStandup: true },
    });
  });

  it("rejects an empty body with 422", async () => {
    const response = await put("/me/team-standup", {});

    expect(response.status).toBe(422);
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the bot does not exist", async () => {
    resolveMock.mockResolvedValue(null);

    const response = await put("/me/team-standup", {
      shareWorkContext: false,
    });

    expect(response.status).toBe(404);
  });
});
