import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  target: vi.fn(),
  reply: vi.fn(),
  forward: vi.fn(),
}));
vi.mock("@/lib/actions/mailbox/action", () => ({
  saveMailboxNoteAction: mocks.save,
  deleteMailboxNoteAction: mocks.remove,
  getMailboxReplyTargetAction: mocks.target,
  sendMailboxReplyAction: mocks.reply,
  sendMailboxForwardAction: mocks.forward,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { EmailActionsProvider, ReplyBar } from "./email-actions.client";
import { DeleteNote, NoteForm } from "./internal-note.client";
import { MailboxReply } from "./mailbox-reply.client";

const copy = en.App.Mailboxes.Note;
const { Reply: replyCopy, Forward: forwardCopy } = en.App.Mailboxes;
const thread = { mailboxId: "mb", threadId: "th" };
const button = (name: string) => screen.getByRole("button", { name });
const field = () => screen.getByLabelText(copy.label);

function show() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <EmailActionsProvider>
        <MailboxReply
          email={{ ...thread, emailId: "e1" }}
          name="Ann"
          time="Dec 3"
          mailboxAddress="team@cmo.xyz"
          forwardFiles={[]}
          canCopy
          canAttach
          listedIds={["e1"]}
        />
        <NoteForm {...thread} />
        <ReplyBar emailId="e1" name="Ann" canReply canCopy canForward canNote />
      </EmailActionsProvider>
    </NextIntlClientProvider>,
  );
  return userEvent.setup();
}

async function write(text = "Call Ann first") {
  const user = show();
  await user.click(button(copy.name));
  await user.type(field(), text);
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  mocks.save.mockResolvedValue({ ok: true, value: { saved: true } });
  mocks.remove.mockResolvedValue({ ok: true, value: { deleted: true } });
});

describe("NoteForm", () => {
  it("says who sees it, saves and gives the focus back", async () => {
    const user = await write();
    expect(field()).toHaveAccessibleDescription(copy.hint);
    expect(screen.queryByRole("button", { name: /send/i })).toBeNull();
    await user.click(button(copy.save));
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
      ...thread,
      noteId: expect.any(String),
      text: "Call Ann first",
    });
    expect(toast.success).toHaveBeenCalledWith(copy.saved);
    expect(screen.queryByLabelText(copy.label)).toBeNull();
    expect(button(copy.name)).toHaveFocus();
  });

  it("never carries its text into a reply or a forward, nor theirs into it", async () => {
    mocks.target.mockResolvedValue({
      ok: true,
      value: {
        recipients: ["ann@example.com"],
        from: "ann@example.com",
        replyAll: [],
        leftOff: [],
      },
    });
    mocks.reply.mockResolvedValue({ ok: true, value: { emailId: "r1" } });
    mocks.forward.mockResolvedValue({ ok: true, value: { sent: true } });
    const user = await write("Secret");
    await user.click(button("Reply to Ann…"));
    const reply = await screen.findByLabelText(replyCopy.label);
    expect(reply).toHaveValue("");
    await user.click(button(forwardCopy.open));
    const message = screen.getByLabelText("Message (optional)");
    expect(message).toHaveValue("");
    await user.type(reply, "Hello");
    expect(field()).toHaveValue("Secret");

    await user.click(button(replyCopy.send));
    await user.type(
      within(message.closest("form") as HTMLElement).getByLabelText(
        forwardCopy.to,
      ),
      "bob@example.com",
    );
    await user.click(button(forwardCopy.send));
    expect(mocks.reply).toHaveBeenCalledOnce();
    expect(mocks.forward).toHaveBeenCalledOnce();
    expect(
      JSON.stringify([mocks.reply.mock.calls, mocks.forward.mock.calls]),
    ).not.toContain("Secret");
    expect(field()).toHaveValue("Secret");
  });

  it.each([
    ["full", { status: 422 }],
    ["gone", { status: 404 }],
    ["failed", { status: 500 }],
  ] as const)("says %s and keeps the text", async (notice, error) => {
    const user = await write();
    mocks.save.mockResolvedValueOnce({ ok: false, error });
    await user.click(button(copy.save));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy[notice]);
    expect(field()).toHaveValue("Call Ann first");
  });

  it("repeats an unconfirmed save under the same id, and a changed text under a new one", async () => {
    const user = await write();
    mocks.save.mockRejectedValue(new Error("offline"));
    await user.click(button(copy.save));
    await screen.findByRole("alert");
    await user.click(button(copy.save));
    await screen.findByRole("alert");
    await user.type(field(), "!");
    await user.click(button(copy.save));
    const [first, repeat, changed] = mocks.save.mock.calls.map(
      ([note]) => note.noteId,
    );
    expect(repeat).toBe(first);
    expect(changed).not.toBe(first);
  });

  it("asks before it drops a text, and keeps it when asked again", async () => {
    const user = await write();
    await user.click(button(copy.name));
    expect(field()).toHaveValue("Call Ann first");
    expect(field()).toHaveFocus();
    await user.click(button(copy.cancel));
    await user.click(button(copy.Discard.keep));
    expect(field()).toHaveValue("Call Ann first");
    await user.click(button(copy.cancel));
    await user.click(button(copy.Discard.confirm));
    expect(screen.queryByLabelText(copy.label)).toBeNull();
    await user.click(button(copy.name));
    expect(field()).toHaveValue("");
  });
});

describe("DeleteNote", () => {
  function showCards() {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ol>
          <li>
            <p tabIndex={-1}>before</p>
          </li>
          <li>
            <DeleteNote {...thread} noteId="n1" />
          </li>
        </ol>
      </NextIntlClientProvider>,
    );
    return userEvent.setup();
  }

  it("deletes only after a confirmation, then moves the focus on", async () => {
    const user = showCards();
    await user.click(button(copy.delete));
    await user.click(button(copy.Delete.keep));
    expect(mocks.remove).not.toHaveBeenCalled();
    await user.click(button(copy.delete));
    await user.click(button(copy.Delete.confirm));
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({
      ...thread,
      noteId: "n1",
    });
    await waitFor(() => expect(screen.getByText("before")).toHaveFocus());
  });

  it("says when it could not", async () => {
    mocks.remove.mockRejectedValueOnce(new Error("offline"));
    const user = showCards();
    await user.click(button(copy.delete));
    await user.click(button(copy.Delete.confirm));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(copy.deleteFailed),
    );
    await waitFor(() => expect(button(copy.delete)).toHaveFocus());
  });
});
