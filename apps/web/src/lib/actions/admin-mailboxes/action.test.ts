import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  session: { current: null as unknown },
  check: vi.fn(),
  connect: vi.fn(),
  create: vi.fn(),
  disconnect: vi.fn(),
  close: vi.fn(),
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
  adminMailboxService: {
    check: mocks.check,
    connect: mocks.connect,
    create: mocks.create,
    disconnect: mocks.disconnect,
    close: mocks.close,
  },
}));

import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";

import {
  checkAdminMailboxAction,
  closeAdminMailboxAction,
  connectAdminMailboxAction,
  createAdminMailboxAction,
  disconnectAdminMailboxAction,
} from "./action";

const body = {
  inboxId: "inbox-a",
  organizationId: "org-1",
  memberUserId: "user-1",
  memberAccess: "reply" as const,
  reason: "Pilot",
  confirmation: "signed",
};

const createBody = {
  localPart: "sales",
  displayName: "Sales",
  organizationId: "org-1",
  memberUserId: "user-1",
  memberAccess: "reply" as const,
  reason: "Pilot",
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
    expect(
      await disconnectAdminMailboxAction({ id: "m-1", reason: "Over" }),
    ).toMatchObject({
      ok: false,
      error: { code: CommonErrorCode.UNAUTHORIZED },
    });
    expect(
      await closeAdminMailboxAction({ id: "m-1", reason: "Over" }),
    ).toMatchObject({
      ok: false,
      error: { code: CommonErrorCode.UNAUTHORIZED },
    });
    expect(mocks.close).not.toHaveBeenCalled();
    expect(await createAdminMailboxAction({ body: createBody })).toMatchObject({
      ok: false,
      error: { code: CommonErrorCode.UNAUTHORIZED },
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.disconnect).not.toHaveBeenCalled();
    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("disconnects and refreshes both lists", async () => {
    expect(
      await disconnectAdminMailboxAction({ id: "m-1", reason: "Over" }),
    ).toMatchObject({ ok: true });
    expect(mocks.disconnect).toHaveBeenCalledWith("m-1", "Over");
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("answers whether a close finished and refreshes the list either way", async () => {
    mocks.close.mockResolvedValue({ closed: false });
    expect(
      await closeAdminMailboxAction({ id: "m-1", reason: "Over" }),
    ).toMatchObject({ ok: true, value: { closed: false } });
    expect(mocks.close).toHaveBeenCalledWith("m-1", "Over");
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("creates and refreshes the page", async () => {
    const mailbox = { id: "m-1", address: "sales@cmo.test" };
    mocks.create.mockResolvedValue(mailbox);
    expect(await createAdminMailboxAction({ body: createBody })).toMatchObject({
      ok: true,
      value: mailbox,
    });
    expect(mocks.create).toHaveBeenCalledWith(createBody);
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("connects and refreshes the inbox list", async () => {
    expect(await connectAdminMailboxAction({ body })).toMatchObject({
      ok: true,
    });
    expect(mocks.connect).toHaveBeenCalledWith(body);
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
});
