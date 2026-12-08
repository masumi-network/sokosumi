import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import type { WorkspaceVariables } from "@/middleware/workspace";
import { cusoLock, cusoLockedBotId } from "./cuso-lock";

const CUSO = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000c0";
const ASSISTANT = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000a0";

const CUSO_WORKSPACE = "ws-cuso";

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBot: {
      findFirst: async ({
        where,
      }: {
        where: { id: string; workspaceId: string };
      }) =>
        where.id === CUSO && where.workspaceId === CUSO_WORKSPACE
          ? { id: CUSO }
          : null,
    },
  },
}));

const sokoBotsRouter = (await import("./index")).default;

/**
 * Every by-id write route of the Soko Bots router, as `METHOD /path`: any
 * route whose first segment is a parameter, whatever it is named.
 */
const byIdWrites = [
  ...new Set(
    sokoBotsRouter.routes
      .filter(
        ({ method, path }) =>
          !["GET", "ALL"].includes(method) && path.startsWith("/:"),
      )
      .map(({ method, path }) => `${method} ${path}`),
  ),
];

function lockedRoute(route: string) {
  const [method = "", path = ""] = route.split(" ");
  const concrete = path.replace(/^\/:[^/]+/, `/${CUSO}`);
  return cusoLockedBotId(method, `/v1/soko-bots${concrete}`) !== null;
}

/**
 * Every by-id write is listed in exactly one of these, so a new write route
 * fails here until someone decides whether it changes Cuso (ADR 0066).
 */
const LOCKED = [
  "DELETE /:sokoBotId",
  "POST /:sokoBotId",
  "PUT /:sokoBotId/name",
  "PUT /:sokoBotId/avatar-code",
  "PUT /:sokoBotId/version",
  "POST /:sokoBotId/integrations/:provider/connect",
  "DELETE /:sokoBotId/integrations/:provider",
  "POST /:sokoBotId/memory/reset",
  "DELETE /:sokoBotId/permanent",
  "PUT /:sokoBotId/proactive",
  "PUT /:sokoBotId/board-following",
  "PUT /:sokoBotId/team-standup",
  "POST /:sokoBotId/schedules",
  "PATCH /:sokoBotId/schedules/:scheduleId",
  "DELETE /:sokoBotId/schedules/:scheduleId",
];

/**
 * Writes the path lock leaves open on Cuso: chat, decisions and integration
 * completion. `sokoBotControlPlane.cancelTurn` locks Cuso's runs that are not member chat.
 */
const OPEN = [
  "POST /:sokoBotId/integrations/complete-auth",
  "POST /:sokoBotId/turns",
  "POST /:sokoBotId/turns/:turnId/cancel",
  "POST /:sokoBotId/decisions/:decisionId",
];

/**
 * Writes the path lock leaves to the route: API keys call `requireNotCuso`
 * (listed in `DIRECT_LOCKED`), and keys, setup and MCP servers refuse every
 * shared bot through `requireOwnedPersonalSokoBot`.
 */
const GUARDED_IN_ROUTE = [
  "POST /:id/api-keys",
  "PATCH /:id/api-keys/:keyId",
  "DELETE /:id/api-keys/:keyId",
  "PUT /:id/secrets/:name",
  "DELETE /:id/secrets/:name",
  "PUT /:id/sandbox-setup",
  "POST /:id/mcp-servers",
  "POST /:id/mcp-servers/:serverId/refresh",
  "POST /:id/mcp-servers/:serverId/sign-in",
  "PATCH /:id/mcp-servers/:serverId/tools",
  "DELETE /:id/mcp-servers/:serverId",
];

describe("cusoLockedBotId on the Soko Bots router", () => {
  it("locks the writes that change Cuso", () => {
    expect(byIdWrites.filter(lockedRoute).sort()).toEqual([...LOCKED].sort());
  });

  it("leaves chat, decisions, integration completion and route-guarded writes to the route", () => {
    expect(byIdWrites.filter((route) => !lockedRoute(route)).sort()).toEqual(
      [...OPEN, ...GUARDED_IN_ROUTE].sort(),
    );
  });
});

describe("cusoLock", () => {
  function app(workspaceId = CUSO_WORKSPACE) {
    const hono = new Hono<{ Variables: WorkspaceVariables }>();
    hono.use("*", async (c, next) => {
      c.set("workspaceContext", {
        workspaceId,
        userId: "user-1",
        organizationId: "org-1",
      });
      await next();
    });
    hono.use("*", cusoLock);
    hono.all("*", (c) => c.text("route reached"));
    hono.onError(errorHandler);
    return hono;
  }

  it("answers a rename of Cuso with 409 and lets other bots through", async () => {
    const cuso = await app().request(`/v1/soko-bots/${CUSO}/name`, {
      method: "PUT",
    });
    expect(cuso.status).toBe(409);
    expect(await cuso.json()).toMatchObject({
      kind: "cmo_project_read_only",
    });

    const assistant = await app().request(`/v1/soko-bots/${ASSISTANT}/name`, {
      method: "PUT",
    });
    expect(assistant.status).toBe(200);
  });

  it("leaves a stranger's request to the route's own 404", async () => {
    const response = await app("ws-other").request(
      `/v1/soko-bots/${CUSO}/name`,
      { method: "PUT" },
    );
    expect(response.status).toBe(200);
  });

  it("keeps CMO's measurement connection open", async () => {
    const response = await app().request(
      `/v1/soko-bots/${CUSO}/integrations/complete-auth`,
      { method: "POST" },
    );
    expect(response.status).toBe(200);
  });
});
