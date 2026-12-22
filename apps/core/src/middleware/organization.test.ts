import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

import { organizationContextMiddleware } from "./organization";

const {
  memberFindFirstMock,
  memberFindUniqueMock,
  setActiveOrganizationMock,
  getSessionMock,
  resolveFallbackOrganizationIdMock,
} = vi.hoisted(() => ({
  memberFindFirstMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  setActiveOrganizationMock: vi.fn(),
  getSessionMock: vi.fn(),
  resolveFallbackOrganizationIdMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      setActiveOrganization: setActiveOrganizationMock,
      getSession: getSessionMock,
    },
  },
}));

vi.mock("@/services/preferred-workspace.service", () => ({
  resolveFallbackOrganizationId: resolveFallbackOrganizationIdMock,
}));

vi.mock("@/lib/external-service-errors", () => ({
  captureExternalServiceError: vi.fn(),
}));

vi.mock("@/middleware/auth", () => ({
  setAuthContext: (
    c: {
      set: (key: "isAuthenticated" | "authContext", value: unknown) => void;
    },
    context: {
      isAuthenticated: boolean;
      authContext:
        | {
            actor: "user";
            userId: string;
            organizationId: string | null;
            role: string;
          }
        | {
            actor: "coworker";
            coworkerId: string;
            vendorId: string;
          };
    },
  ) => {
    c.set("isAuthenticated", context.isAuthenticated);
    c.set("authContext", context.authContext);
  },
  isUserAuthContext: (
    authContext:
      | {
          actor: "user";
          userId: string;
          organizationId: string | null;
          role: string;
        }
      | {
          actor: "coworker";
          coworkerId: string;
          vendorId: string;
        },
  ) => authContext.actor === "user",
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    member: {
      findFirst: memberFindFirstMock,
      findUnique: memberFindUniqueMock,
    },
  },
}));

type Variables = {
  isAuthenticated: boolean;
  authContext:
    | {
        actor: "user";
        userId: string;
        organizationId: string | null;
        role: string;
      }
    | {
        actor: "coworker";
        coworkerId: string;
        vendorId: string;
      };
};

function createUserApp(initialOrganizationId: string | null) {
  const app = new Hono<{
    Variables: Variables;
  }>();

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user_123",
      organizationId: initialOrganizationId,
      role: "user",
    });
    return await next();
  });

  app.use("*", organizationContextMiddleware);

  app.get("/", (c) => {
    return c.json(c.var.authContext);
  });

  return app;
}

function createCoworkerApp() {
  const app = new Hono<{
    Variables: Variables;
  }>();

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: TEST_VENDOR_ID,
    });
    return await next();
  });

  app.use("*", organizationContextMiddleware);

  app.get("/", (c) => {
    return c.json(c.var.authContext);
  });

  return app;
}

describe("organizationContextMiddleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveFallbackOrganizationIdMock.mockResolvedValue(null);
    setActiveOrganizationMock.mockResolvedValue({
      headers: new Headers({ "set-cookie": "better-auth.session_data=fresh" }),
      response: null,
    });
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org_removed" },
      user: { id: "user_123" },
    });
  });

  it("verifies current membership and ignores the header when organizationId is already set", async () => {
    memberFindUniqueMock.mockResolvedValue({ id: "member_1", role: "admin" });

    const app = createUserApp("org_existing");
    const response = await app.request("http://localhost/", {
      headers: {
        "x-organization-slug": "new-org",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: "org_existing",
      role: "user",
      activeOrganizationMembership: { id: "member_1", role: "admin" },
    });
    expect(memberFindUniqueMock).toHaveBeenCalledWith({
      where: {
        userId_organizationId: {
          userId: "user_123",
          organizationId: "org_existing",
        },
      },
      select: { id: true, role: true },
    });
    expect(memberFindFirstMock).not.toHaveBeenCalled();
  });

  it("switches the session to the personal workspace when the membership is gone", async () => {
    memberFindUniqueMock.mockResolvedValue(null);

    const app = createUserApp("org_removed");
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    });
    expect(setActiveOrganizationMock).toHaveBeenCalledWith({
      body: { organizationId: null },
      headers: expect.any(Headers),
      returnHeaders: true,
    });
    expect(response.headers.get("set-cookie")).toBe(
      "better-auth.session_data=fresh",
    );
  });

  it("switches to another organization when there is no personal workspace", async () => {
    memberFindUniqueMock.mockResolvedValue(null);
    resolveFallbackOrganizationIdMock.mockResolvedValue("org_other");

    const app = createUserApp("org_removed");
    const response = await app.request("http://localhost/");

    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: "org_other",
      role: "user",
    });
    expect(setActiveOrganizationMock).toHaveBeenCalledWith({
      body: { organizationId: "org_other" },
      headers: expect.any(Headers),
      returnHeaders: true,
    });
  });

  it("leaves a newer organization alone when the session already moved on", async () => {
    memberFindUniqueMock.mockResolvedValue(null);
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org_other" },
      user: { id: "user_123" },
    });

    const app = createUserApp("org_removed");
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    });
    expect(setActiveOrganizationMock).not.toHaveBeenCalled();
  });

  it("does not write again once the session is already clear", async () => {
    memberFindUniqueMock.mockResolvedValue(null);
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: null },
      user: { id: "user_123" },
    });

    const app = createUserApp("org_removed");
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    });
    expect(setActiveOrganizationMock).not.toHaveBeenCalled();
  });

  it("still drops the organization when the session switch fails", async () => {
    memberFindUniqueMock.mockResolvedValue(null);
    setActiveOrganizationMock.mockRejectedValue(new Error("better auth down"));

    const app = createUserApp("org_removed");
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    });
  });

  it("does not query organization when header is missing", async () => {
    const app = createUserApp(null);
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    });
    expect(memberFindFirstMock).not.toHaveBeenCalled();
  });

  it("sets organizationId when header slug is valid and user is a member", async () => {
    memberFindFirstMock.mockResolvedValue({
      organizationId: "org_new",
    });

    const app = createUserApp(null);
    const response = await app.request("http://localhost/", {
      headers: {
        "x-organization-slug": "new-org",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: "org_new",
      role: "user",
    });
    expect(memberFindFirstMock).toHaveBeenCalledWith({
      where: {
        userId: "user_123",
        organization: {
          slug: "new-org",
        },
      },
      select: { organizationId: true },
    });
  });

  it("does not resolve organization for coworker auth", async () => {
    const app = createCoworkerApp();
    const response = await app.request("http://localhost/", {
      headers: {
        "x-organization-slug": "new-org",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: TEST_VENDOR_ID,
    });
    expect(memberFindFirstMock).not.toHaveBeenCalled();
  });

  it("returns 403 when organization slug does not exist", async () => {
    memberFindFirstMock.mockResolvedValue(null);

    const app = createUserApp(null);
    const response = await app.request("http://localhost/", {
      headers: {
        "x-organization-slug": "missing-org",
      },
    });

    expect(response.status).toBe(403);
  });

  it("returns 403 when user is not a member of the organization", async () => {
    memberFindFirstMock.mockResolvedValue(null);

    const app = createUserApp(null);
    const response = await app.request("http://localhost/", {
      headers: {
        "x-organization-slug": "new-org",
      },
    });

    expect(response.status).toBe(403);
  });
});
