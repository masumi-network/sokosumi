import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  session: { current: null as unknown },
  check: vi.fn(),
  connect: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    (handler: (params: unknown) => Promise<unknown>) =>
    async (params: Record<string, unknown>) =>
      await handler({ ...params, session: mocks.session.current }),
}));
vi.mock("@/lib/auth/auth.server", () => ({ getSessionOrRedirect: vi.fn() }));
vi.mock("@/lib/services/admin-mailbox.service", () => ({
  adminMailboxService: { check: mocks.check, connect: mocks.connect },
}));

import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";

import { checkAdminMailboxAction, connectAdminMailboxAction } from "./action";

const body = {
  inboxId: "inbox-a",
  organizationId: "org-1",
  memberUserId: "user-1",
  memberAccess: "reply" as const,
  reason: "Pilot",
  confirmed: { address: "sales@cmo.test", hasHistory: false },
};

describe("admin Mailbox actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.current = { user: { id: "admin_1", role: "admin" } };
  });

  it("refuses a non-admin before calling Core", async () => {
    mocks.session.current = { user: { id: "user_1", role: "user" } };
    for (const action of [checkAdminMailboxAction, connectAdminMailboxAction])
      expect(await action({ body })).toMatchObject({
        ok: false,
        error: { code: CommonErrorCode.UNAUTHORIZED },
      });
    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("connects and refreshes the inbox list", async () => {
    expect(await connectAdminMailboxAction({ body })).toMatchObject({
      ok: true,
    });
    expect(mocks.connect).toHaveBeenCalledWith(body);
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
});
