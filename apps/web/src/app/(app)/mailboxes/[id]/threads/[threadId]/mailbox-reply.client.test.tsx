import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({ target: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/actions/mailbox/action", () => ({
  getMailboxReplyTargetAction: mocks.target,
  sendMailboxReplyAction: mocks.send,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

import { MailboxReply } from "./mailbox-reply.client";

const ANN = "ann@example.com";
const copy = en.App.Mailboxes.Reply;

async function open(recipients = [ANN], from: string | null = ANN) {
  mocks.target.mockResolvedValue({ ok: true, value: { recipients, from } });
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MailboxReply mailboxId="mb" threadId="th" emailId="e1" />
    </NextIntlClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: copy.open }));
  return user;
}

const sendButton = () => screen.getByRole("button", { name: copy.send });
const drafts = () => mocks.send.mock.calls.map(([sent]) => sent.draftId);

describe("MailboxReply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.mockResolvedValue({ ok: true, value: { sent: true } });
  });

  it("shows who gets the reply, sends to exactly them and closes", async () => {
    const user = await open();
    expect(await screen.findByText(ANN)).toBeInTheDocument();
    expect(screen.queryByText(/not to the sender/)).toBeNull();
    expect(sendButton()).toBeDisabled();
    await user.type(screen.getByLabelText(copy.label), "Hi");
    await user.click(sendButton());
    expect(mocks.send).toHaveBeenCalledWith({
      mailboxId: "mb",
      threadId: "th",
      emailId: "e1",
      expectedRecipients: [ANN],
      text: "Hi",
      draftId: expect.any(String),
    });
    expect(screen.queryByLabelText(copy.label)).toBeNull();
  });

  it("warns when the reply goes to another address than the sender's", async () => {
    await open(["collector@evil.test"]);
    expect(
      await screen.findByText(
        /goes to collector@evil\.test, not to the sender's address ann@example\.com/,
      ),
    ).toBeInTheDocument();
  });

  it("opens no reply box for an email that takes none", async () => {
    await open([]);
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.none);
    expect(screen.queryByLabelText(copy.label)).toBeNull();
  });

  it("shows changed recipients and asks again, keeping text and draft", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "BAD_INPUT",
        kind: "mailbox_recipients_changed",
        status: 409,
        recipients: ["bob@example.com"],
      },
    });
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.recipientsChanged,
    );
    expect(screen.getByText("bob@example.com")).toBeInTheDocument();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await user.click(sendButton());
    expect(mocks.send.mock.calls[1]?.[0]).toMatchObject({
      expectedRecipients: ["bob@example.com"],
      text: "Hi",
    });
    expect(new Set(drafts()).size).toBe(1);
  });

  it("repeats an unconfirmed reply under the same draft, with its text locked", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    mocks.send.mockRejectedValueOnce(new Error("offline"));
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.unconfirmed,
    );
    await user.type(screen.getByLabelText(copy.label), " again");
    await user.click(screen.getByRole("button", { name: copy.sendAgain }));
    expect(mocks.send.mock.calls[1]?.[0].text).toBe("Hi");
    expect(new Set(drafts()).size).toBe(1);
  });

  it("never swaps a changed draft for a new one by itself", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: { code: "BAD_INPUT", kind: "mailbox_draft_changed", status: 409 },
    });
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.draftChanged,
    );
    await user.click(sendButton());
    expect(new Set(drafts()).size).toBe(1);
  });

  it("sends past an earlier unknown reply only after saying so", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "BAD_INPUT",
        kind: "mailbox_reply_unresolved",
        status: 409,
        unresolvedReplyId: "earlier",
      },
    });
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.unresolved);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: copy.sendAnyway }));
    expect(mocks.send.mock.calls[1]?.[0]).toMatchObject({
      text: "Hi",
      unresolvedReplyId: "earlier",
    });
    expect(new Set(drafts()).size).toBe(2);
  });

  it("says so when the email takes no reply any more, and keeps the text", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "BAD_INPUT",
        kind: "mailbox_email_takes_no_reply",
        status: 422,
      },
    });
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You can't reply to this email from here after all.",
    );
    expect(screen.getByLabelText(copy.label)).toHaveValue("Hi");
    expect(screen.queryByRole("button", { name: copy.send })).toBeNull();
  });

  it("calls only a refused text empty or too long", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: { code: "BAD_INPUT", status: 422 },
    });
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.tooLong);
    expect(sendButton()).toBeEnabled();
  });
});
