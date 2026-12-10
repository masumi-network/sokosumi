import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
  turn: vi.fn(),
  active: vi.fn(),
  draftMessageId: vi.fn(),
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
