import { expect, it, vi } from "vitest";

import type { MailboxCaller } from "@/lib/mailbox/access";

import { notifyMailboxNote } from "./mailbox-notification.service";
import { asMailboxReplier } from "./mailbox-thread.service";

vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: { findUnique: async () => ({ name: "Ann" }) },
    mailboxThreadNote: {
      findMany: async () => [
        { authorUserId: "ben" },
        { authorUserId: "cem" },
        { authorUserId: "ann" },
      ],
    },
  },
}));
vi.mock("@/helpers/notifications", () => ({
  resolveDelivery: async () => ({}),
}));
vi.mock("./mailbox-thread.service", () => ({
  asMailboxReplier: vi.fn(),
  mailboxThreadStates: async () =>
    new Map([["thread", { assignee: { id: "dora" } }]]),
}));

/** Each alert holds a connection, and Core has ten for every request. */
it("alerts note recipients one at a time, and the rest when one fails", async () => {
  let open = 0;
  let most = 0;
  const alerted: unknown[] = [];
  vi.mocked(asMailboxReplier).mockImplementation(
    async (_caller, _mailboxId, _run, userId) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setImmediate(resolve));
      open--;
      alerted.push(userId);
      if (userId === "ben") throw new Error("ben failed");
    },
  );

  await expect(
    notifyMailboxNote(
      {
        userId: "ann",
        workspaceId: "workspace",
        mailboxes: [{ id: "mailbox", displayName: "Sales" }],
      } as unknown as MailboxCaller,
      { mailboxId: "mailbox", threadId: "thread" },
      { id: "note", createdAt: "2026-12-25T12:00:00.000Z" },
    ),
  ).rejects.toThrow("ben failed");

  expect(alerted).toEqual(["ben", "cem", "dora"]);
  expect(most).toBe(1);
});
