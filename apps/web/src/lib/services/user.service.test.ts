import { beforeEach, describe, expect, it, vi } from "vitest";

export {};

vi.mock("server-only", () => ({}));

const getSessionMock = vi.fn();
const getMyMembersWithOrganizationsMock = vi.fn();
const getMyMemberInOrganizationMock = vi.fn();
const getMyWorkspacesMock = vi.fn();
const getOrganizationByIdMock = vi.fn();

vi.mock("@/lib/clients/core.client", () => {
  class CoreApiRequestError extends Error {
    details?: unknown;
    status?: number;

    constructor(
      message: string,
      options?: { details?: unknown; status?: number },
    ) {
      super(message);
      this.name = "CoreApiRequestError";
      this.details = options?.details;
      this.status = options?.status;
    }
  }

  return {
    CoreApiRequestError,
    coreClient: {
      getMyMembersWithOrganizations: (...args: unknown[]) =>
        getMyMembersWithOrganizationsMock(...args),
      getMyMemberInOrganization: (...args: unknown[]) =>
        getMyMemberInOrganizationMock(...args),
      getMyWorkspaces: (...args: unknown[]) => getMyWorkspacesMock(...args),
      getOrganizationById: (...args: unknown[]) =>
        getOrganizationByIdMock(...args),
    },
  };
});

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: (...args: unknown[]) => getSessionMock(...args),
}));

vi.mock("next/cache", () => ({ cacheLife: () => undefined }));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
}));

describe("user.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getActiveOrganization", () => {
    it("returns the organization from Core for the active organization id", async () => {
      getSessionMock.mockResolvedValue({
        session: { activeOrganizationId: "org-1" },
        user: { id: "user-1" },
      });
      const organization = { id: "org-1", name: "Org", slug: "org" };
      getOrganizationByIdMock.mockResolvedValue({ data: organization });

      const { userService } = await import("./user.service");
      const result = await userService.getActiveOrganization();

      expect(getOrganizationByIdMock).toHaveBeenCalledWith("org-1");
      expect(result).toEqual(organization);
    });

    it("returns null when there is no session", async () => {
      getSessionMock.mockResolvedValue(null);

      const { userService } = await import("./user.service");
      const result = await userService.getActiveOrganization();

      expect(getOrganizationByIdMock).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    it("returns null when the session has no active organization", async () => {
      getSessionMock.mockResolvedValue({
        session: { activeOrganizationId: null },
        user: { id: "user-1" },
      });

      const { userService } = await import("./user.service");
      const result = await userService.getActiveOrganization();

      expect(getOrganizationByIdMock).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    it("returns null when Core does not know the organization (404 -> null)", async () => {
      getSessionMock.mockResolvedValue({
        session: { activeOrganizationId: "org-gone" },
        user: { id: "user-1" },
      });
      getOrganizationByIdMock.mockResolvedValue(null);

      const { userService } = await import("./user.service");
      const result = await userService.getActiveOrganization();

      expect(result).toBeNull();
    });

    it("returns null when the user is no longer a member (Core 403)", async () => {
      const { CoreApiRequestError } = await import("@/lib/clients/core.client");
      getSessionMock.mockResolvedValue({
        session: { activeOrganizationId: "org-stale" },
        user: { id: "user-1" },
      });
      getOrganizationByIdMock.mockRejectedValue(
        new CoreApiRequestError("Forbidden", { status: 403 }),
      );

      const { userService } = await import("./user.service");
      const result = await userService.getActiveOrganization();

      expect(result).toBeNull();
    });

    it("rethrows unexpected Core errors", async () => {
      const { CoreApiRequestError } = await import("@/lib/clients/core.client");
      getSessionMock.mockResolvedValue({
        session: { activeOrganizationId: "org-1" },
        user: { id: "user-1" },
      });
      getOrganizationByIdMock.mockRejectedValue(
        new CoreApiRequestError("Boom", { status: 500 }),
      );

      const { userService } = await import("./user.service");

      await expect(userService.getActiveOrganization()).rejects.toThrow("Boom");
    });
  });

  describe("getMyMembersWithOrganizations", () => {
    it("returns the memberships from Core for the session user", async () => {
      getSessionMock.mockResolvedValue({ user: { id: "user-1" } });
      const members = [
        { id: "member-1", organizationId: "org-1", role: "owner" },
      ];
      getMyMembersWithOrganizationsMock.mockResolvedValue({ data: members });

      const { userService } = await import("./user.service");
      const result = await userService.getMyMembersWithOrganizations();

      expect(getMyMembersWithOrganizationsMock).toHaveBeenCalledTimes(1);
      expect(result).toEqual(members);
    });

    it("returns an empty array when there is no session", async () => {
      getSessionMock.mockResolvedValue(null);

      const { userService } = await import("./user.service");
      const result = await userService.getMyMembersWithOrganizations();

      expect(getMyMembersWithOrganizationsMock).not.toHaveBeenCalled();
      expect(result).toEqual([]);
    });
  });

  describe("getMyMemberInOrganization", () => {
    it("returns the membership record from Core", async () => {
      getSessionMock.mockResolvedValue({ user: { id: "user-1" } });
      const member = { id: "member-1", organizationId: "org-1", role: "admin" };
      getMyMemberInOrganizationMock.mockResolvedValue({ data: member });

      const { userService } = await import("./user.service");
      const result = await userService.getMyMemberInOrganization("org-1");

      expect(getMyMemberInOrganizationMock).toHaveBeenCalledWith("org-1");
      expect(result).toEqual(member);
    });

    it("returns null when Core reports the user is not a member", async () => {
      getSessionMock.mockResolvedValue({ user: { id: "user-1" } });
      getMyMemberInOrganizationMock.mockResolvedValue(null);

      const { userService } = await import("./user.service");
      const result = await userService.getMyMemberInOrganization("org-1");

      expect(result).toBeNull();
    });

    it("returns null when there is no session", async () => {
      getSessionMock.mockResolvedValue(null);

      const { userService } = await import("./user.service");
      const result = await userService.getMyMemberInOrganization("org-1");

      expect(getMyMemberInOrganizationMock).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });
  });

  describe("getRenderWorkspaces", () => {
    it("reads the reader's Workspaces from Core", async () => {
      const workspaces = { workspaces: [], pendingInvitationCount: 0 };
      getMyWorkspacesMock.mockResolvedValueOnce({ data: workspaces });

      const { userService } = await import("./user.service");

      await expect(userService.getRenderWorkspaces()).resolves.toEqual(
        workspaces,
      );
    });

    it("rejects with Core's failure, so the outage is not kept", async () => {
      getMyWorkspacesMock.mockRejectedValueOnce(new Error("core down"));

      const { userService } = await import("./user.service");

      await expect(userService.getRenderWorkspaces()).rejects.toThrow(
        "core down",
      );
    });
  });

  describe("getWorkspaceAccess", () => {
    it("returns null when there is no session, even when Core refuses the read", async () => {
      getSessionMock.mockResolvedValue(null);
      getMyWorkspacesMock.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

      const { userService } = await import("./user.service");
      const result = await userService.getWorkspaceAccess();

      expect(result).toBeNull();
    });

    it("asks Core for the workspaces before the session read answers", async () => {
      let answerSession: (session: unknown) => void = () => {};
      getSessionMock.mockReturnValueOnce(
        new Promise((resolve) => {
          answerSession = resolve;
        }),
      );
      getMyWorkspacesMock.mockResolvedValueOnce({
        data: { workspaces: [], pendingInvitationCount: 0 },
      });

      const { userService } = await import("./user.service");
      const access = userService.getWorkspaceAccess();
      await vi.waitFor(() => expect(getSessionMock).toHaveBeenCalled());
      expect(getMyWorkspacesMock).toHaveBeenCalledOnce();

      answerSession({ session: { id: "session-1" }, user: { id: "user-1" } });
      await expect(access).resolves.not.toBeNull();
    });

    it("rethrows the Core failure when there is a session", async () => {
      getSessionMock.mockResolvedValue({
        session: { id: "session-1" },
        user: { id: "user-1" },
      });
      getMyWorkspacesMock.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

      const { userService } = await import("./user.service");
      await expect(userService.getWorkspaceAccess()).rejects.toThrow(
        "NEXT_REDIRECT",
      );
    });

    it("derives the gate from the session user's workspaces", async () => {
      getSessionMock.mockResolvedValue({
        session: { id: "session-1" },
        user: { id: "user-1" },
      });
      getMyWorkspacesMock.mockResolvedValue({
        data: {
          workspaces: [{ id: "ws-1", kind: "personal" }],
          pendingInvitationCount: 0,
        },
      });

      const { userService } = await import("./user.service");
      const result = await userService.getWorkspaceAccess();

      expect(getMyWorkspacesMock).toHaveBeenCalledOnce();
      expect(result).toEqual({
        gate: "ready",
        hasPersonalWorkspace: true,
        hasOrganizationMembership: false,
      });
    });
  });
});
