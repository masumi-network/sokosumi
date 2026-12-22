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
    ["no Mailbox", [], []],
    ["only one a manager cannot open", [listed("a", null)], []],
    ["one Mailbox", [listed("a", "read")], ["a"]],
    [
      "several, one of them closed to the reader",
      [listed("a", "read"), listed("b", null), listed("c", "read")],
      ["a", "c"],
    ],
  ])("lists for navigation with %s", async (_, mailboxes, ids) => {
    client.getMailboxesAvailability.mockResolvedValue({
      data: { enabled: true },
    });
    client.getMailboxes.mockResolvedValue({ data: { mailboxes } });
    // No address leaves the service for the navigation.
    await expect(mailboxService.openable()).resolves.toStrictEqual(
      ids.map((id) => ({ id, displayName: id })),
    );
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
    await expect(mailboxService.openable()).resolves.toEqual([]);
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
