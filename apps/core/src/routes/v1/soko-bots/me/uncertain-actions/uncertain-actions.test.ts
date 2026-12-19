import { Hono } from "hono";
import type { RequestIdVariables } from "hono/request-id";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { resolveBotMock, listMock, resolveActionMock } = vi.hoisted(() => ({
  resolveBotMock: vi.fn(),
  listMock: vi.fn(),
  resolveActionMock: vi.fn(),
}));

const USER_ID = "user_1";
const WORKSPACE_ID = "01960001-0001-7001-8001-000000000010";
const BOT_ID = "01960001-0001-7001-8001-000000000099";
const ACTION_ID = "01960001-0001-7001-8001-0000000000a1";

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
  return { ...actual, memberSokoBot: resolveBotMock };
});
vi.mock("@/services/soko-bot-availability.service", () => ({
  getSokoBotAvailability: async () => ({ disabled: false }),
  setSokoBotDisabled: vi.fn(),
}));
vi.mock("@/services/soko-bot-uncertain-action.service", async (load) => ({
  ...(await load<
    typeof import("@/services/soko-bot-uncertain-action.service")
  >()),
  listUncertainSokoBotActions: listMock,
  resolveUncertainSokoBotAction: resolveActionMock,
}));

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";
import app from "../../index";

function request(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  actor: "user" | "sokoBot" = "user",
) {
  const parent = new Hono<{
    Variables: EnvVariables["Variables"] & RequestIdVariables;
  }>();
  parent.use("*", async (c, next) => {
    c.set("requestId", "req_uncertain");
    c.set("isAuthenticated", true);
    c.set(
      "authContext",
      actor === "user"
        ? {
            actor: "user" as const,
            userId: USER_ID,
            organizationId: null,
            role: "user",
            authenticationMethod: "api_key",
          }
        : {
            // A personal bot carries its owner's user id.
            actor: "sokoBot" as const,
            sokoBotId: BOT_ID,
            workspaceId: WORKSPACE_ID,
            scope: "personal" as const,
            userId: USER_ID,
            organizationId: "org_1",
          },
    );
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
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const mine = { id: BOT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID };
const action = {
  id: ACTION_ID,
  turnId: "01960001-0001-7001-8001-000000000001",
  server: "Linear",
  tool: "create_issue",
  createdAt: new Date("2026-12-19T10:00:00Z"),
};

describe("/me/uncertain-actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveBotMock.mockResolvedValue(mine);
    listMock.mockResolvedValue([action]);
    resolveActionMock.mockResolvedValue({ ...action, outcome: "RAN" });
  });

  it("lists the owner's open uncertain MCP writes", async () => {
    const response = await request("GET", "/me/uncertain-actions");

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([
      { ...action, createdAt: "2026-12-19T10:00:00.000Z" },
    ]);
    expect(listMock).toHaveBeenCalledWith(BOT_ID, undefined);
  });

  it("looks up one turn's open writes", async () => {
    const response = await request(
      "GET",
      `/me/uncertain-actions?turnId=${action.turnId}`,
    );

    expect(response.status).toBe(200);
    expect(listMock).toHaveBeenCalledWith(BOT_ID, action.turnId);
  });

  it("answers 422 for a turn id that is not a uuid", async () => {
    expect(
      (await request("GET", "/me/uncertain-actions?turnId=nope")).status,
    ).toBe(422);
  });

  it("documents the 409 a lost settle race returns", () => {
    const post = app.getOpenAPIDocument({
      openapi: "3.0.0",
      info: { title: "t", version: "1" },
    }).paths?.["/me/uncertain-actions/{actionId}"]?.post;

    expect(post?.responses).toHaveProperty("409");
  });

  it("settles one on the owner's word", async () => {
    const response = await request(
      "POST",
      `/me/uncertain-actions/${ACTION_ID}`,
      { outcome: "RAN" },
    );

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ outcome: "RAN" });
    expect(resolveActionMock).toHaveBeenCalledWith(BOT_ID, ACTION_ID, "RAN");
  });

  it("answers 404 when the caller has no personal bot here", async () => {
    resolveBotMock.mockResolvedValue(null);

    expect(
      (
        await request("POST", `/me/uncertain-actions/${ACTION_ID}`, {
          outcome: "RAN",
        })
      ).status,
    ).toBe(404);
    expect(resolveActionMock).not.toHaveBeenCalled();
  });

  it("answers 404 for an action that is not open on the caller's bot", async () => {
    resolveActionMock.mockResolvedValue(null);

    expect(
      (
        await request("POST", `/me/uncertain-actions/${ACTION_ID}`, {
          outcome: "DID_NOT_RUN",
        })
      ).status,
    ).toBe(404);
  });

  it("refuses the bot settling its own uncertain write", async () => {
    const response = await request(
      "POST",
      `/me/uncertain-actions/${ACTION_ID}`,
      { outcome: "DID_NOT_RUN" },
      "sokoBot",
    );

    expect(response.status).toBe(403);
    expect(resolveActionMock).not.toHaveBeenCalled();
  });

  it("answers 422 for an unknown outcome", async () => {
    expect(
      (
        await request("POST", `/me/uncertain-actions/${ACTION_ID}`, {
          outcome: "MAYBE",
        })
      ).status,
    ).toBe(422);
  });
});
