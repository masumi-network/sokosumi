import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({ send: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/actions/mailbox/action", () => ({
  getMailboxReplyTargetAction: vi.fn(),
  sendMailboxReplyAction: vi.fn(),
  sendMailboxForwardAction: mocks.send,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

import { ReplyBar, ThreadEmails } from "./email-actions.client";
import { MailboxReply } from "./mailbox-reply.client";

const copy = en.App.Mailboxes.Forward;
const email = { mailboxId: "mb", threadId: "th", emailId: "e1" };
const button = (name: string) => screen.getByRole("button", { name });
const refuse = (error: object) =>
  mocks.send.mockResolvedValueOnce({
    ok: false,
    error: { code: "BAD_INPUT", ...error },
  });

async function open(files = [{ filename: "invoice.pdf", allowed: true }]) {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ThreadEmails
        answeredId="e1"
        bar={
          <ReplyBar
            emailId="e1"
            name="Ann"
            canReply={false}
            canCopy
            canForward
          />
        }
        emails={[
          {
            id: "e1",
            email: null,
            forms: (
              <MailboxReply
                email={email}
                mailboxAddress="team@cmo.xyz"
                forwardFiles={files}
                canCopy
                canAttach
                listedIds={["e1"]}
              />
            ),
          },
        ]}
      />
    </NextIntlClientProvider>,
  );
  await user.click(button(copy.open));
  return user;
}

async function write() {
  const user = await open();
  await user.type(screen.getByLabelText(copy.to), "ann@example.com");
  await user.type(screen.getByLabelText(copy.note), "Please pay");
  return user;
}

describe("MailboxForward", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.mockResolvedValue({ ok: true, value: { sent: true } });
  });

  it("names every file that goes out and sends without a note", async () => {
    const user = await open([
      { filename: "invoice.pdf", allowed: true },
      { filename: "logo.png", allowed: true },
    ]);
    const files = within(screen.getByRole("list", { name: copy.files }));
    expect(
      files.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["invoice.pdf", "logo.png"]);
    expect(button(copy.send)).toBeDisabled();
    await user.type(screen.getByLabelText(copy.to), "ann@example.com");
    await user.click(button("Add Cc"));
    await user.type(screen.getByLabelText("Cc"), "bob@example.com");
    await user.click(button(copy.send));
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith({
      ...email,
      to: ["ann@example.com"],
      cc: ["bob@example.com"],
      draftId: expect.any(String),
    });
    expect(toast.success).toHaveBeenCalledWith(copy.sent);
    expect(button(copy.open)).toHaveFocus();
  });

  it.each([
    { filename: "setup.exe", allowed: false },
    // An older Core allowed it.
    { filename: "app.js", allowed: true },
  ])(
    "opens no form for an email with $filename, and names it",
    async (file) => {
      await open([{ filename: "invoice.pdf", allowed: true }, file]);
      expect(screen.getByRole("alert")).toHaveTextContent(file.filename);
      expect(screen.getByRole("alert")).not.toHaveTextContent("invoice.pdf");
      expect(screen.queryByLabelText(copy.to)).toBeNull();
    },
  );

  it.each([
    ["refused", { status: 422, kind: "mailbox_forward_refused" }],
    ["paused", { status: 409, kind: "mailbox_compose_paused" }],
    ["busy", { status: 429 }],
    ["gone", { status: 404 }],
  ] as const)("says %s and keeps the note", async (notice, error) => {
    const user = await write();
    refuse(error);
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy[notice]);
    expect(screen.getByLabelText(copy.note)).toHaveValue("Please pay");
  });

  it("repeats an unconfirmed forward unchanged, under the same draft", async () => {
    const user = await write();
    mocks.send.mockRejectedValueOnce(new Error("offline"));
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.unconfirmed,
    );
    await user.type(screen.getByLabelText(copy.note), "x");
    await user.click(button(copy.sendAgain));
    expect(mocks.send.mock.calls[1]).toEqual(mocks.send.mock.calls[0]);
  });

  it.each([
    ["forward", "An earlier forward of yours"],
    [undefined, "An earlier reply of yours"],
  ])(
    "goes past an unconfirmed earlier %s only by the button",
    async (unresolvedKind, text) => {
      const user = await write();
      refuse({
        status: 409,
        kind: "mailbox_reply_unresolved",
        unresolvedReplyId: "earlier",
        unresolvedKind,
      });
      await user.click(button(copy.send));
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      await user.type(screen.getByLabelText(copy.note), "{Control>}{Enter}");
      expect(mocks.send).toHaveBeenCalledTimes(1);
      await user.click(button(copy.sendAnyway));
      const [first, second] = mocks.send.mock.calls.map(([sent]) => sent);
      expect(second.unresolvedReplyId).toBe("earlier");
      expect(second.draftId).not.toBe(first.draftId);
    },
  );

  it("asks before it discards what was written, and starts empty again", async () => {
    const user = await write();
    await user.click(button(copy.cancel));
    await user.click(button(copy.Discard.keep));
    expect(screen.getByLabelText(copy.note)).toHaveValue("Please pay");
    await user.click(button(copy.cancel));
    await user.click(button(copy.Discard.confirm));
    await user.click(button(copy.open));
    expect(screen.getByLabelText(copy.note)).toHaveValue("");
  });
});
