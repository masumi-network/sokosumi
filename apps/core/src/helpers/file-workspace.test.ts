import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  memberFindUniqueMock,
  resolveWorkspaceForContextMock,
  resolveWorkspaceForContextOrNotFoundMock,
} = vi.hoisted(() => ({
  memberFindUniqueMock: vi.fn(),
  resolveWorkspaceForContextMock: vi.fn(),
  resolveWorkspaceForContextOrNotFoundMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    member: {
      findUnique: memberFindUniqueMock,
    },
  },
}));

vi.mock("@sokosumi/database/repositories", () => ({
  workspaceRepository: {
    resolveWorkspaceForContext: resolveWorkspaceForContextMock,
  },
}));

vi.mock("@/helpers/personal-workspace-error", () => ({
  resolveWorkspaceForContextOrNotFound:
    resolveWorkspaceForContextOrNotFoundMock,
}));

import type { AuthenticationContext } from "@/middleware/auth";

import { resolveFileRequestContext } from "./file-workspace";

describe("resolveFileRequestContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("checks live membership for org scope and reuses matching workspaceContext", async () => {
    memberFindUniqueMock.mockResolvedValue({ id: "member-1" });

    const authContext: AuthenticationContext = {
      actor: "user",
      userId: "user-1",
      organizationId: "org-1",
      role: "user",
      authenticationMethod: "session",
      activeOrganizationMembership: {
        id: "member-1",
        role: "member",
      },
    };

    const result = await resolveFileRequestContext({
      authContext,
      scope: "org",
      organizationId: "org-1",
      workspaceContext: {
        workspaceId: "ws-org-1",
        userId: null,
        organizationId: "org-1",
      },
    });

    expect(result).toEqual({
      workspaceId: "ws-org-1",
      actor: {
        userId: "user-1",
        organizationId: "org-1",
        kind: "interactive",
      },
      scope: "organization",
      ownerId: "org-1",
    });
    expect(memberFindUniqueMock).toHaveBeenCalledTimes(1);
    expect(resolveWorkspaceForContextMock).not.toHaveBeenCalled();
  });

  it("rejects org scope when membership was revoked after earlier middleware ran", async () => {
    memberFindUniqueMock.mockResolvedValue(null);

    const authContext: AuthenticationContext = {
      actor: "user",
      userId: "user-1",
      organizationId: "org-1",
      role: "user",
      authenticationMethod: "session",
      activeOrganizationMembership: {
        id: "member-1",
        role: "member",
      },
    };

    await expect(
      resolveFileRequestContext({
        authContext,
        scope: "org",
        organizationId: "org-1",
        workspaceContext: {
          workspaceId: "ws-org-1",
          userId: null,
          organizationId: "org-1",
        },
      }),
    ).rejects.toMatchObject({
      status: 403,
      message:
        "You can only access organization drive files if you are a member",
    });
    expect(memberFindUniqueMock).toHaveBeenCalledTimes(1);
    expect(resolveWorkspaceForContextMock).not.toHaveBeenCalled();
  });

  it("reuses personal workspaceContext without DB queries", async () => {
    const authContext: AuthenticationContext = {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
    };

    const result = await resolveFileRequestContext({
      authContext,
      scope: "me",
      workspaceContext: {
        workspaceId: "ws-user-1",
        userId: "user-1",
        organizationId: null,
      },
    });

    expect(result).toEqual({
      workspaceId: "ws-user-1",
      actor: {
        userId: "user-1",
        organizationId: null,
        kind: "interactive",
      },
      scope: "user",
      ownerId: "user-1",
    });
    expect(resolveWorkspaceForContextOrNotFoundMock).not.toHaveBeenCalled();
  });

  it("checks membership before resolving workspace for an API key org request", async () => {
    memberFindUniqueMock.mockResolvedValue(null);

    await expect(
      resolveFileRequestContext({
        authContext: {
          actor: "user",
          userId: "user-1",
          organizationId: null,
          role: "user",
          authenticationMethod: "api_key",
        },
        scope: "org",
        organizationId: "org-2",
        workspaceContext: {
          workspaceId: "ws-user-1",
          userId: "user-1",
          organizationId: null,
        },
      }),
    ).rejects.toMatchObject({
      status: 403,
      message:
        "You can only access organization drive files if you are a member",
    });
    expect(resolveWorkspaceForContextMock).not.toHaveBeenCalled();
  });

  it("rejects scope=org without organizationId with 422", async () => {
    await expect(
      resolveFileRequestContext({
        authContext: {
          actor: "user",
          userId: "user-1",
          organizationId: "org-1",
          role: "user",
          authenticationMethod: "session",
        },
        scope: "org",
      }),
    ).rejects.toMatchObject({
      status: 422,
      message: "organizationId is required when scope=org",
    });
  });
});
