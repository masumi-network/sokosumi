import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CoreApiRequestError } from "@/lib/clients/core.request";

const service = vi.hoisted(() => ({
  setMember: vi.fn(),
  removeMember: vi.fn(),
  setSharedWithEveryone: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/services/mailbox.service", () => ({ mailboxService: service }));
vi.mock(
  "@/lib/clients/core.client",
  async () => import("@/lib/clients/core.request"),
);
vi.mock("@/middleware/auth-middleware", () => ({
  withSession: (handler: (params: unknown) => Promise<unknown>) => handler,
}));

import {
  removeMailboxMemberAction,
  setMailboxMembersAction,
  setMailboxSharedWithEveryoneAction,
} from "./action";

const mailboxId = "0193a5b0-0000-7000-8000-0000000000a1";

describe("Mailbox roster actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.setMember.mockResolvedValue(undefined);
    service.removeMember.mockResolvedValue(undefined);
  });

  it("grants each person once and reports those Core refused", async () => {
    service.setMember.mockImplementation(
      async (_id: string, userId: string) => {
        if (userId === "u7")
          throw new CoreApiRequestError("no", { status: 422 });
      },
    );
    const userIds = Array.from({ length: 12 }, (_, index) => `u${index}`);
    await expect(
      setMailboxMembersAction({
        mailboxId,
        userIds: [...userIds, "u0"],
        access: "reply",
      }),
    ).resolves.toEqual({ ok: true, value: { failedUserIds: ["u7"] } });
    expect(service.setMember.mock.calls).toEqual(
      userIds.map((userId) => [mailboxId, userId, "reply"]),
    );
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
  });

  it("refuses a malformed request before calling Core", async () => {
    const result = await setMailboxMembersAction({
      mailboxId,
      userIds: ["u1"],
      access: "admin" as "read",
    });
    expect(result.ok).toBe(false);
    expect(service.setMember).not.toHaveBeenCalled();
  });

  it("returns Core's refusal of a removal", async () => {
    service.removeMember.mockRejectedValue(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    const result = await removeMailboxMemberAction({ mailboxId, userId: "u1" });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("switches sharing, and returns Core's refusal", async () => {
    const request = { mailboxId, sharedWithEveryone: true };
    await expect(
      setMailboxSharedWithEveryoneAction(request),
    ).resolves.toMatchObject({ ok: true });
    expect(service.setSharedWithEveryone).toHaveBeenCalledWith(mailboxId, true);
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
    service.setSharedWithEveryone.mockRejectedValue(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    await expect(
      setMailboxSharedWithEveryoneAction(request),
    ).resolves.toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});
