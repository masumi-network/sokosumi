import { beforeEach, describe, expect, it, vi } from "vitest";

import { OpenAPIHonoWithAuth } from "@/lib/hono";

const { findFirst, refresh } = vi.hoisted(() => ({
  findFirst: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { sokoBotIntegration: { findFirst } },
}));
vi.mock("@/services/connected-calendar-events", async (load) => ({
  ...(await load<object>()),
  connectedCalendarEvents: { refresh },
}));

import mount from "./post";

const CONNECTION = "22222222-2222-7222-8222-222222222222";
const SYNCED_AT = new Date("2026-12-15T09:00:00.000Z");

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "req_refresh");
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "owner",
      organizationId: null,
      role: "user",
    });
    c.set("workspaceContext", {
      workspaceId: "11111111-1111-7111-8111-111111111111",
      userId: "owner",
      organizationId: null,
    });
    return await next();
  });
  mount(app);
  return app;
}

const press = () =>
  createApp().request(
    `http://localhost/calendar/connections/${CONNECTION}/refresh`,
    {
      method: "POST",
    },
  );

beforeEach(() => {
  findFirst.mockReset();
  refresh.mockReset();
  findFirst.mockResolvedValue({
    id: CONNECTION,
    provider: "googlecalendar",
    hiddenCalendarEventIds: [],
  });
});

describe("POST /workspaces/calendar/connections/{id}/refresh", () => {
  it("starts a sync of the caller's own calendar and answers with its state", async () => {
    refresh.mockResolvedValue({
      refreshed: true,
      status: { state: "read", syncedAt: SYNCED_AT, refreshAvailableAt: null },
    });
    const response = await press();
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      state: "read",
      syncedAt: SYNCED_AT.toISOString(),
      refreshAvailableAt: null,
    });
    expect(refresh).toHaveBeenCalledWith(CONNECTION, "owner");
    // Only the caller's own, active calendar connection is looked up.
    expect(findFirst.mock.calls[0][0].where).toMatchObject({
      id: CONNECTION,
      status: "ACTIVE",
      sokoBot: { userId: "owner" },
    });
  });

  it("answers 404 for a teammate's calendar and starts nothing", async () => {
    findFirst.mockResolvedValue(null);
    expect((await press()).status).toBe(404);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("answers 429 inside the minute after a press", async () => {
    refresh.mockResolvedValue({ refreshed: false, retryAfterSeconds: 42 });
    expect((await press()).status).toBe(429);
  });

  it("answers 404 while calendar sync is off", async () => {
    refresh.mockResolvedValue(null);
    expect((await press()).status).toBe(404);
  });
});
