import { expectConsole } from "@sokosumi/utils/test-console";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { client } = vi.hoisted(() => ({
  client: {
    getMailboxesAvailability: vi.fn(),
    getMailboxes: vi.fn(),
    getMailboxThreads: vi.fn(),
    getMailboxThread: vi.fn(),
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/clients/core.client", async () => {
  const { CoreApiRequestError } = await import("@/lib/clients/core.request");
  return { CoreApiRequestError, coreClient: client };
});

import { CoreApiRequestError } from "@/lib/clients/core.request";
import { mailboxService } from "./mailbox.service";

describe("mailboxService", () => {
  beforeEach(() => vi.clearAllMocks());

  it("hides the feature when the availability read fails", async () => {
    client.getMailboxesAvailability.mockRejectedValue(new Error("down"));
    await expect(mailboxService.isEnabled()).resolves.toBe(false);
  });

  const listed = (id: string, access: "read" | null) => ({
    id,
    displayName: id,
    address: `${id}@mail.test`,
    access,
  });

  it.each([
    ["a member with none", [], undefined, [], false],
    ["a manager with none", [], 3, [], false],
    ["a manager who can open none", [listed("a", null)], 3, [], true],
    ["a member with one", [listed("a", "read")], undefined, ["a"], false],
    [
      "a manager who can open some",
      [listed("a", "read"), listed("b", null), listed("c", "read")],
      3,
      ["a", "c"],
      true,
    ],
  ])("navigation for %s", async (_, mailboxes, cap, ids, manages) => {
    client.getMailboxesAvailability.mockResolvedValue({
      data: { enabled: true },
    });
    client.getMailboxes.mockResolvedValue({ data: { mailboxes, cap } });
    // No address leaves the service for the navigation.
    await expect(mailboxService.navigation()).resolves.toStrictEqual({
      openable: ids.map((id) => ({ id, displayName: id })),
      manages,
    });
  });

  it("hides navigation when the list read fails", async () => {
    client.getMailboxesAvailability.mockResolvedValue({
      data: { enabled: true },
    });
    client.getMailboxes.mockRejectedValue(
      new CoreApiRequestError("a@b.test is down", {
        status: 500,
        requestId: "req-1",
      }),
    );
    const warnings = expectConsole("warn", /^\[mailbox\.service\]/);
    await expect(mailboxService.navigation()).resolves.toEqual({
      openable: [],
      manages: false,
    });
    expect(warnings).toEqual([
      [
        expect.any(String),
        { errorName: "CoreApiRequestError", requestId: "req-1" },
      ],
    ]);
  });

  it.each([403, 404])(
    "answers null on %i so the page drops the Mailbox",
    async (status) => {
      client.getMailboxThread.mockRejectedValue(
        new CoreApiRequestError("gone", { status }),
      );
      await expect(mailboxService.thread("mb", "th")).resolves.toBeNull();
    },
  );

  it("rethrows other failures", async () => {
    client.getMailboxThreads.mockRejectedValue(
      new CoreApiRequestError("busy", { status: 429 }),
    );
    await expect(mailboxService.threads("mb")).rejects.toThrow("busy");
  });
});
