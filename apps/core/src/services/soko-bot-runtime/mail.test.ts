import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
  turn: vi.fn(),
  active: vi.fn(),
  draftMessageId: vi.fn(),
  fetchMessage: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotMailDraft: {
      findUnique: mocks.findUnique,
      findMany: mocks.findMany,
      update: mocks.update,
    },
    sokoBotTurn: { findUniqueOrThrow: mocks.turn },
  },
}));
vi.mock("@/lib/soko-bot/mail-send-guard", () => ({
  mailSendRefusal: () => null,
  ownerAskedToSend: async () => true,
}));
vi.mock("@/services/soko-bot-integrations.service", () => ({
  activeIntegrationsForBot: mocks.active,
  inboxDraftMessageId: mocks.draftMessageId,
  fetchInboxMessage: mocks.fetchMessage,
  sendInboxDraft: mocks.send,
}));

import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";
import { SokoBotRefusedUnsentError } from "../soko-bot-runtime.service";
import { sendEmailDraft } from "./mail";

const gmail = { id: "int-1", provider: { id: "gmail", name: "Gmail" } };
const draft = {
  id: "row-1",
  sokoBotId: "bot-1",
  provider: "gmail",
  draftId: "r-777",
  to: ["email@omi.me"],
  subject: "Re: Order #32352 confirmed",
  turnId: "turn-draft",
  sentAt: null,
};
const authorized = {
  turn: { id: "turn-send", sokoBotId: "bot-1", source: "CHAT", chainDepth: 0 },
  askedByKind: "OWNER",
  reader: {},
} as never;
const runtime = {
  commitReceipt: vi.fn(async (_a, _t, _target, result) => result),
} as never;

const send = (draftId: string) =>
  sendEmailDraft(runtime, authorized, { draftId }, "call-1");

/**
 * Joseph, 2026-12-10: draft_email stored r-3046874614713417007 (subject
 * "Re: Order #32352 confirmed", a reply in thread 1a224cbb06973d71); the next
 * turn found it with search_inbox as message 1a2612cfe7f1b1bc, and Gmail's
 * get-draft answer gave no message id Core could read.
 */
const omiDraft = { ...draft, id: "row-omi", draftId: "r-3046874614713417007" };
const omiMessage = (
  labels: string[],
  subject = "Re: Re: Order #32352 confirmed",
) => ({
  provider: "gmail",
  id: "1a2612cfe7f1b1bc",
  threadId: "1a224cbb06973d71",
  from: "Patrick Tobler <patrick@yellowhouse.gmbh>",
  to: ["email@omi.me"],
  subject,
  snippet: "Hi Omi Support, I'm following up on order #32352.",
  receivedAt: "2026-12-10T18:17:48.000Z",
  unread: false,
  labels,
  body: "Hi Omi Support",
  attachments: [],
});

describe("sendEmailDraft, the production shapes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.turn.mockResolvedValue({ userMessage: "send that email to omi" });
    mocks.active.mockResolvedValue([gmail]);
    mocks.findUnique.mockResolvedValue(null);
    mocks.findMany.mockResolvedValue([omiDraft]);
    mocks.draftMessageId.mockResolvedValue(null);
  });

  it("sends the draft whose message search_inbox listed, by recipient and subject", async () => {
    mocks.fetchMessage.mockResolvedValue(omiMessage(["DRAFT"]));
    await expect(send("1a2612cfe7f1b1bc")).resolves.toMatchObject({
      sent: true,
    });
    expect(mocks.fetchMessage).toHaveBeenCalledWith(gmail, "1a2612cfe7f1b1bc");
    expect(mocks.send).toHaveBeenCalledWith(gmail, "r-3046874614713417007");
  });

  it("never sends for a message that is not a draft", async () => {
    mocks.fetchMessage.mockResolvedValue(omiMessage(["SENT"]));
    await expect(send("1a2443ea61cbc0a1")).rejects.toBeInstanceOf(
      SokoBotRefusedUnsentError,
    );
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("refuses when two unsent drafts fit the message", async () => {
    mocks.findMany.mockResolvedValue([
      omiDraft,
      { ...omiDraft, id: "row-omi-2", draftId: "r-2" },
    ]);
    mocks.fetchMessage.mockResolvedValue(omiMessage(["DRAFT"]));
    await expect(send("1a2612cfe7f1b1bc")).rejects.toBeInstanceOf(
      SokoBotRefusedUnsentError,
    );
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("refuses a draft on another subject", async () => {
    mocks.fetchMessage.mockResolvedValue(
      omiMessage(["DRAFT"], "Re: Something else"),
    );
    await expect(send("1a2612cfe7f1b1bc")).rejects.toBeInstanceOf(
      SokoBotRefusedUnsentError,
    );
  });
});

describe("sendEmailDraft", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.turn.mockResolvedValue({ userMessage: "send that email to omi" });
    mocks.active.mockResolvedValue([gmail]);
    mocks.findUnique.mockResolvedValue(null);
    mocks.findMany.mockResolvedValue([draft]);
    mocks.draftMessageId.mockResolvedValue("1a2612cfe7f1b1bc");
  });

  it("sends the bot's draft found by its message id from search_inbox", async () => {
    await expect(send("1a2612cfe7f1b1bc")).resolves.toMatchObject({
      sent: true,
      to: ["email@omi.me"],
    });
    expect(mocks.send).toHaveBeenCalledWith(gmail, "r-777");
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "row-1" } }),
    );
  });

  it("sends by the draft id without asking the mailbox", async () => {
    mocks.findUnique.mockResolvedValue(draft);
    await send("r-777");
    expect(mocks.draftMessageId).not.toHaveBeenCalled();
    expect(mocks.send).toHaveBeenCalledWith(gmail, "r-777");
  });

  it("refuses, unsent, an id that is no draft of the bot's", async () => {
    mocks.draftMessageId.mockResolvedValue("another-message");
    mocks.fetchMessage.mockRejectedValue(new Error("not found"));
    await expect(send("1a2612cfe7f1b1bc")).rejects.toBeInstanceOf(
      SokoBotRefusedUnsentError,
    );
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("reports a mailbox that answered with a refusal as refused, unsent", async () => {
    mocks.findUnique.mockResolvedValue(draft);
    mocks.send.mockRejectedValue(
      new SokoBotIntegrationError(
        "Gmail: Requested entity was not found.",
        "UPSTREAM",
        {
          operation: "GMAIL_SEND_DRAFT",
          status: 200,
        },
      ),
    );
    await expect(send("r-777")).rejects.toThrow(
      new SokoBotRefusedUnsentError(
        "Gmail did not send the draft: Gmail: Requested entity was not found.",
      ),
    );
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("keeps a timeout uncertain: the mail may have gone out", async () => {
    mocks.findUnique.mockResolvedValue(draft);
    const timeout = new SokoBotIntegrationError(
      "Composio (GMAIL_SEND_DRAFT): The operation was aborted due to timeout",
      "UPSTREAM",
      { operation: "GMAIL_SEND_DRAFT" },
    );
    mocks.send.mockRejectedValue(timeout);
    await expect(send("r-777")).rejects.toBe(timeout);
  });
});
