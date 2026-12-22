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

  it.each([
    ["no Mailbox", [], false],
    ["only one a manager cannot open", [{ access: null }], false],
    ["one Mailbox", [{ access: "read" }], true],
  ])("decides navigation for %s", async (_, mailboxes, shown) => {
    client.getMailboxesAvailability.mockResolvedValue({
      data: { enabled: true },
    });
    client.getMailboxes.mockResolvedValue({ data: { mailboxes } });
    await expect(mailboxService.hasOpenable()).resolves.toBe(shown);
  });

  it("hides navigation when the list read fails", async () => {
    client.getMailboxesAvailability.mockResolvedValue({
      data: { enabled: true },
    });
    client.getMailboxes.mockRejectedValue(new Error("down"));
    await expect(mailboxService.hasOpenable()).resolves.toBe(false);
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
