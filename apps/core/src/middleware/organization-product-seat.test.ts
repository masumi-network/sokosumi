import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EnvVariables } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";

const { requireAssignedOrganizationSeatMock } = vi.hoisted(() => ({
  requireAssignedOrganizationSeatMock: vi.fn(),
}));

vi.mock("@/helpers/organization-assigned-seat", () => ({
  requireAssignedOrganizationSeat: requireAssignedOrganizationSeatMock,
}));

import {
  organizationProductSeatMiddleware,
  resolveOrganizationProductSeatUser,
} from "./organization-product-seat";

function createSeatApp(authContext: AuthenticationContext) {
  const app = new Hono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    await next();
  });
  app.use("*", organizationProductSeatMiddleware);
  app.get("/", (c) => c.json({ ok: true }));
  return app;
}

describe("organizationProductSeatMiddleware", () => {
  beforeEach(() => {
    requireAssignedOrganizationSeatMock
      .mockReset()
      .mockResolvedValue(undefined);
  });

  it("skips the DB check when activeOrganizationMembership already has a seat", async () => {
    const app = createSeatApp({
      actor: "user",
      userId: "user-1",
      organizationId: "org-1",
      role: "user",
      activeOrganizationMembership: {
        id: "member-1",
        role: "member",
        seatAssignedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    });

    const response = await app.request("http://localhost/");
    expect(response.status).toBe(200);
    expect(requireAssignedOrganizationSeatMock).not.toHaveBeenCalled();
  });

  it("falls back to requireAssignedOrganizationSeat when seatAssignedAt is null", async () => {
    const app = createSeatApp({
      actor: "user",
      userId: "user-1",
      organizationId: "org-1",
      role: "user",
      activeOrganizationMembership: {
        id: "member-1",
        role: "member",
        seatAssignedAt: null,
      },
    });

    const response = await app.request("http://localhost/");
    expect(response.status).toBe(200);
    expect(requireAssignedOrganizationSeatMock).toHaveBeenCalledWith(
      "user-1",
      "org-1",
    );
  });
});

describe("resolveOrganizationProductSeatUser", () => {
  it("requires a seat for interactive org members", () => {
    expect(
      resolveOrganizationProductSeatUser({
        actor: "user",
        userId: "user-1",
        organizationId: "org-1",
        role: "user",
      }),
    ).toEqual({ organizationId: "org-1", userId: "user-1" });
  });

  it("skips personal workspace", () => {
    expect(
      resolveOrganizationProductSeatUser({
        actor: "user",
        userId: "user-1",
        organizationId: null,
        role: "user",
      }),
    ).toBeNull();
  });

  it("skips coworker actors so in-flight work can continue", () => {
    expect(
      resolveOrganizationProductSeatUser({
        actor: "coworker",
        coworkerId: "cow-1",
        vendorId: "vendor-1",
        context: { userId: "user-1", organizationId: "org-1" },
      }),
    ).toBeNull();
  });

  it("keeps the owner seat check for a personal Soko Bot", () => {
    expect(
      resolveOrganizationProductSeatUser({
        actor: "sokoBot",
        scope: "personal",
        sokoBotId: "bot-1",
        userId: "user-1",
        workspaceId: "ws-1",
        organizationId: "org-1",
      }),
    ).toEqual({ organizationId: "org-1", userId: "user-1" });
  });

  it("skips a shared Soko Bot, which has no seat of its own", () => {
    expect(
      resolveOrganizationProductSeatUser({
        actor: "sokoBot",
        scope: "workspace",
        sokoBotId: "bot-1",
        userId: null,
        workspaceId: "ws-1",
        organizationId: "org-1",
        projectId: null,
      }),
    ).toBeNull();
  });
});
