import { beforeEach, describe, expect, it, vi } from "vitest";
import { forbidden } from "@/helpers/error";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";
import mountGetAgentReviews from "../reviews/get";
import mountGetAgentJobs from "./get";

const { requireAvailableAgentMock, getWorkspaceGrantMock } = vi.hoisted(() => ({
  requireAvailableAgentMock: vi.fn(),
  getWorkspaceGrantMock: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  getUserJobsMock,
  requireAssignedOrganizationSeatMock,
  workspaceRepositoryMock,
} = vi.hoisted(() => ({
  getUserJobsMock: vi.fn(),
  requireAssignedOrganizationSeatMock: vi.fn(),
  workspaceRepositoryMock: {
    resolveWorkspaceForContext: vi.fn(),
  },
}));

vi.mock("@/helpers/organization-assigned-seat", () => ({
  requireAssignedOrganizationSeat: requireAssignedOrganizationSeatMock,
}));

// Sibling route (GET /{id}/reviews) dependencies, used by the
// "gate does not spread" test.
vi.mock("@/lib/agent-catalog/availability", () => ({
  requireAvailableAgent: requireAvailableAgentMock,
}));

const { agentRatingMock, prismaMock } = vi.hoisted(() => ({
  agentRatingMock: {
    getAgentRatingDistribution: vi.fn(),
    getRecentAgentReviews: vi.fn(),
  },
  prismaMock: {
    agent: {
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/helpers/agent-rating", () => agentRatingMock);

vi.mock("@/lib/db/prisma", () => ({
  default: prismaMock,
  networkPrisma: () => prismaMock,
}));

vi.mock("@sokosumi/database/repositories", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@sokosumi/database/repositories")>();
  return {
    ...actual,
    workspaceRepository: workspaceRepositoryMock,
  };
});

vi.mock("@/helpers/vendor-grants", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/vendor-grants")>();
  return {
    ...actual,
    getWorkspaceGrant: getWorkspaceGrantMock,
  };
});

vi.mock("@/helpers/job", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/helpers/job")>();
  return { ...actual, getUserJobs: getUserJobsMock };
});

function createApp() {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user_123",
      organizationId: "org_123",
      role: "user",
    });
    c.set("workspaceContext", null);

    return await next();
  });

  mountGetAgentJobs(app);
  return app;
}

beforeEach(() => {
  requireAvailableAgentMock.mockResolvedValue(undefined);
  getWorkspaceGrantMock.mockResolvedValue({
    id: "grant_123",
    status: "GRANTED",
    permission: "WORKSPACE",
  });
});

describe("GET /agents/{id}/jobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    workspaceRepositoryMock.resolveWorkspaceForContext.mockResolvedValue({
      id: "ws_list_agent_jobs",
    });
    getUserJobsMock.mockResolvedValue({
      jobs: [],
      count: 0,
      hasMore: false,
    });
    requireAssignedOrganizationSeatMock.mockResolvedValue(undefined);
    agentRatingMock.getAgentRatingDistribution.mockResolvedValue({
      "1": 0,
      "2": 0,
      "3": 0,
      "4": 0,
      "5": 0,
    });
    agentRatingMock.getRecentAgentReviews.mockResolvedValue([]);
    prismaMock.agent.findFirst.mockResolvedValue({ id: "agent_123" });
  });

  it("returns 403 when workspaceContext is missing", async () => {
    const app = createApp();

    const response = await app.request("http://localhost/agent_123/jobs");

    expect(response.status).toBe(403);
    expect(getUserJobsMock).not.toHaveBeenCalled();
  });

  it("defaults to owned scope for agent job lists", async () => {
    const app = new OpenAPIHonoWithAuth();

    app.use("*", async (c, next) => {
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: "user_123",
        organizationId: "org_123",
        role: "user",
      });
      c.set("workspaceContext", {
        workspaceId: "11111111-1111-7111-8111-111111111111",
        userId: null,
        organizationId: "org_123",
      });

      return await next();
    });

    mountGetAgentJobs(app);

    const response = await app.request("http://localhost/agent_123/jobs");

    expect(response.status).toBe(200);
    expect(getUserJobsMock).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      expect.objectContaining({
        userContext: {
          source: "session",
          actor: "user",
          userId: "user_123",
          organizationId: "org_123",
          role: "user",
        },
      }),
      {
        agentId: "agent_123",
        scope: "owned",
        cursor: undefined,
        take: 20,
        skip: undefined,
      },
    );
  });

  it("passes scope=workspace for agent job lists", async () => {
    const app = new OpenAPIHonoWithAuth();

    app.use("*", async (c, next) => {
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: "user_123",
        organizationId: "org_123",
        role: "user",
      });
      c.set("workspaceContext", {
        workspaceId: "11111111-1111-7111-8111-111111111111",
        userId: null,
        organizationId: "org_123",
      });

      return await next();
    });

    mountGetAgentJobs(app);

    const response = await app.request(
      "http://localhost/agent_123/jobs?scope=workspace",
    );

    expect(response.status).toBe(200);
    expect(getUserJobsMock).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      expect.any(Object),
      expect.objectContaining({
        agentId: "agent_123",
        scope: "workspace",
      }),
    );
  });

  it("accepts delegated coworker context when workspaceContext is resolved", async () => {
    const app = new OpenAPIHonoWithAuth();

    app.use("*", async (c, next) => {
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
        context: {
          userId: "user_123",
          organizationId: "org_123",
        },
      });
      c.set("workspaceContext", {
        workspaceId: "11111111-1111-7111-8111-111111111111",
        userId: null,
        organizationId: "org_123",
      });

      return await next();
    });

    mountGetAgentJobs(app);

    const response = await app.request("http://localhost/agent_123/jobs");

    expect(response.status).toBe(200);
    expect(getUserJobsMock).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      {
        userContext: {
          source: "context",
          userId: "user_123",
          organizationId: "org_123",
        },
        workspaceContext: {
          workspaceId: "11111111-1111-7111-8111-111111111111",
          userId: null,
          organizationId: "org_123",
        },
      },
      {
        agentId: "agent_123",
        scope: "owned",
        coworkerId: "cow_123",
        coworkerVendorId: TEST_VENDOR_ID,
        cursor: undefined,
        take: 20,
        skip: undefined,
      },
    );
  });

  it("returns 403 when the human user has no assigned organization seat", async () => {
    requireAssignedOrganizationSeatMock.mockRejectedValue(
      forbidden("An assigned seat is required to use this organization"),
    );

    const app = new OpenAPIHonoWithAuth();

    app.use("*", async (c, next) => {
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: "user_123",
        organizationId: "org_123",
        role: "user",
      });
      c.set("workspaceContext", {
        workspaceId: "11111111-1111-7111-8111-111111111111",
        userId: null,
        organizationId: "org_123",
      });

      return await next();
    });

    mountGetAgentJobs(app);

    const response = await app.request("http://localhost/agent_123/jobs");

    expect(response.status).toBe(403);
    expect(requireAssignedOrganizationSeatMock).toHaveBeenCalledWith(
      "user_123",
      "org_123",
    );
    expect(getUserJobsMock).not.toHaveBeenCalled();
  });

  it("does not gate the sibling reviews route on the same router", async () => {
    requireAssignedOrganizationSeatMock.mockRejectedValue(
      forbidden("An assigned seat is required to use this organization"),
    );

    const app = new OpenAPIHonoWithAuth();

    app.use("*", async (c, next) => {
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: "user_123",
        organizationId: "org_123",
        role: "user",
      });
      c.set("workspaceContext", {
        workspaceId: "11111111-1111-7111-8111-111111111111",
        userId: null,
        organizationId: "org_123",
      });

      return await next();
    });

    mountGetAgentJobs(app);
    mountGetAgentReviews(app);

    const jobsResponse = await app.request("http://localhost/agent_123/jobs");
    const reviewsResponse = await app.request(
      "http://localhost/agent_123/reviews",
    );

    expect(jobsResponse.status).toBe(403);
    expect(getUserJobsMock).not.toHaveBeenCalled();
    expect(reviewsResponse.status).toBe(200);
    expect(requireAssignedOrganizationSeatMock).toHaveBeenCalledTimes(1);
  });
});
