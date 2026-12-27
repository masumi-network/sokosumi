import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { Activity, type ComponentProps, startTransition } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createFormats } from "@/i18n/time-format";
import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({
  target: vi.fn(),
  send: vi.fn(),
  save: vi.fn(),
  read: vi.fn(),
  takeOver: vi.fn(),
  discard: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/actions/mailbox/action", () => ({
  getMailboxReplyTargetAction: mocks.target,
  sendMailboxReplyAction: mocks.send,
  sendMailboxForwardAction: vi.fn(),
  saveMailboxDraftAction: mocks.save,
  getMailboxDraftAction: mocks.read,
  takeOverMailboxDraftAction: mocks.takeOver,
  discardMailboxDraftAction: mocks.discard,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import {
  EmailActionsProvider,
  EmailHeaderActions,
  ReplyBar,
} from "./email-actions.client";
import { MailboxReply } from "./mailbox-reply.client";

const ANN = "ann@example.com";
const copy = en.App.Mailboxes.Reply;
const draftCopy = en.App.Mailboxes.Draft;

const saved = {
  id: "d1",
  emailId: "e1",
  threadId: "th",
  revision: 4,
  editor: { id: "u1", name: "Me" },
  isMine: true,
  savedAt: new Date(),
  to: [],
  cc: ["bea@example.com"],
  bcc: [],
  subject: "",
  text: "Dear Ann",
  truncated: false,
  formatted: false,
  files: [],
};
const bobs = { ...saved, editor: { id: "u2", name: "Bob" }, isMine: false };

const BAR = copy.bar.replace("{name}", "Ann");
const BOX = "team@cmo.xyz";

function tree(
  emailId = "e1",
  listedIds = ["e1"],
  canCopy = false,
  mode: "visible" | "hidden" = "visible",
  savedDraft?: ComponentProps<typeof MailboxReply>["savedDraft"],
) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={en}
      formats={createFormats("h23")}
      timeZone="UTC"
    >
      <Activity mode={mode}>
        <EmailActionsProvider>
          <MailboxReply
            email={{ mailboxId: "mb", threadId: "th", emailId }}
            name="Ann"
            time="Dec 3"
            mailboxAddress={BOX}
            forwardFiles={undefined}
            canCopy={canCopy}
            canAttach
            listedIds={listedIds}
            savedDraft={savedDraft}
          />
          <ReplyBar
            emailId={emailId}
            name="Ann"
            canReply
            canCopy={canCopy}
            canForward={false}
          />
        </EmailActionsProvider>
      </Activity>
    </NextIntlClientProvider>
  );
}

async function open(
  recipients = [ANN],
  from: string | null = ANN,
  others: { replyAll?: string[]; leftOff?: string[] } = {},
  canCopy?: boolean,
) {
  mocks.target.mockResolvedValue({
    ok: true,
    value: { recipients, from, ...others },
  });
  const user = userEvent.setup();
  const { rerender } = render(tree("e1", ["e1"], canCopy));
  await user.click(screen.getByRole("button", { name: BAR }));
  return Object.assign(user, { rerender });
}

const JONAS = "jonas@example.com";
const CUSO = "cuso@cmo.test";
const addresses = en.App.Mailboxes.Addresses;

/** An email to the Mailbox, Jonas and Cuso, answered with Reply all. */
async function openAll() {
  const user = await open(
    [ANN],
    ANN,
    { replyAll: [JONAS], leftOff: [CUSO] },
    true,
  );
  const text = await screen.findByLabelText(copy.label);
  await user.click(formReplyAll() as HTMLElement);
  await user.type(text, "Hi");
  return user;
}

/** The form's own "Reply all"; the bar below it has one too. */
const formReplyAll = () =>
  within(screen.getByRole("form")).queryByRole("button", {
    name: copy.openAll,
  });
const sendButton = () => screen.getByRole("button", { name: copy.send });
const drafts = () => mocks.send.mock.calls.map(([sent]) => sent.draftId);

describe("MailboxReply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.mockResolvedValue({ ok: true, value: { emailId: "r1" } });
    mocks.save.mockResolvedValue({
      ok: true,
      value: { ...saved, revision: 1 },
    });
    mocks.discard.mockResolvedValue({ ok: true, value: { discarded: true } });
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
      shownIds: ["e1"],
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

  it.each([
    ["forward", "An earlier forward of yours"],
    [undefined, "An earlier reply of yours"],
  ])(
    "sends past an earlier unknown %s only after saying so",
    async (unresolvedKind, text) => {
      const user = await open();
      await user.type(await screen.findByLabelText(copy.label), "Hi");
      mocks.send.mockResolvedValueOnce({
        ok: false,
        error: {
          code: "BAD_INPUT",
          kind: "mailbox_reply_unresolved",
          status: 409,
          unresolvedReplyId: "earlier",
          unresolvedKind,
        },
      });
      await user.click(sendButton());
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      expect(mocks.send).toHaveBeenCalledTimes(1);
      await user.click(screen.getByRole("button", { name: copy.sendAnyway }));
      expect(mocks.send.mock.calls[1]?.[0]).toMatchObject({
        text: "Hi",
        unresolvedReplyId: "earlier",
      });
      expect(new Set(drafts()).size).toBe(2);
    },
  );

  it("warns once about an answer that came after the form opened", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    // The page refreshed on focus meanwhile and lists the other answer.
    user.rerender(tree("e1", ["e1", "other"]));
    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "BAD_INPUT",
        kind: "mailbox_thread_answered",
        status: 409,
        answersKey: "key-1",
      },
    });
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.answered);
    expect(mocks.send.mock.calls[0]?.[0].shownIds).toEqual(["e1"]);
    const field = screen.getByLabelText(copy.label);
    expect(field).toHaveValue("Hi");
    await user.type(field, " Ann");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(mocks.send).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: copy.sendAnyway }));
    expect(mocks.send.mock.calls[1]?.[0]).toMatchObject({
      text: "Hi Ann",
      shownIds: ["e1"],
      answersKey: "key-1",
    });
    expect(new Set(drafts()).size).toBe(1);
  });

  it("keeps the text of a reply that may be out locked past that warning", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    mocks.send
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        ok: false,
        error: {
          code: "BAD_INPUT",
          kind: "mailbox_thread_answered",
          status: 409,
          answersKey: "key-1",
        },
      });
    await user.click(sendButton());
    await user.click(
      await screen.findByRole("button", { name: copy.sendAgain }),
    );
    await screen.findByRole("button", { name: copy.sendAnyway });
    expect(screen.getByRole("alert")).toHaveTextContent(copy.answeredOrOwn);
    expect(screen.getByLabelText(copy.label)).toHaveAttribute("readonly");
  });

  it("names no more shown ids than Core takes", async () => {
    mocks.target.mockResolvedValue({
      ok: true,
      value: { recipients: [ANN], from: ANN },
    });
    const user = userEvent.setup();
    render(
      tree(
        "e1",
        Array.from({ length: 1_001 }, (_, index) => `e${index}`),
      ),
    );
    await user.click(screen.getByRole("button", { name: BAR }));
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    await user.click(sendButton());
    expect(mocks.send.mock.calls[0]?.[0].shownIds).toHaveLength(1_000);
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

  it("shows the reply at once, until the thread lists it", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi Ann");
    let answer = (_: unknown) => {};
    mocks.send.mockReturnValueOnce(new Promise((done) => (answer = done)));
    await user.click(sendButton());
    expect(await screen.findByText("Hi Ann")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(copy.sending);
    expect(screen.queryByLabelText(copy.label)).toBeNull();

    await act(async () => answer({ ok: true, value: { emailId: "r1" } }));
    expect(screen.getByText("Hi Ann")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(copy.sentStatus);
    expect(screen.getByRole("button", { name: BAR })).toHaveFocus();

    user.rerender(tree("e1", ["e1", "r1"]));
    expect(screen.queryByText("Hi Ann")).toBeNull();
  });

  it("does not hold back what is opened while it is sent", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    const sending = Promise.withResolvers<object>();
    mocks.send.mockReturnValueOnce(sending.promise);
    await user.click(sendButton());
    // How Next.js opens a page.
    startTransition(() => user.rerender(tree("e1", ["e1"], false, "hidden")));
    expect(screen.getByText(copy.sending)).not.toBeVisible();
    await act(async () =>
      sending.resolve({ ok: true, value: { emailId: "r1" } }),
    );
    user.rerender(tree());
    expect(screen.getByText("Hi")).toBeVisible();
    expect(screen.queryByLabelText(copy.label)).toBeNull();
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("puts the text back into the form when it was not sent", async () => {
    const user = await open();
    await user.type(await screen.findByLabelText(copy.label), "Hi");
    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: { code: "BAD_INPUT", status: 429 },
    });
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.busy);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByLabelText(copy.label)).toHaveValue("Hi");
    expect(screen.getByLabelText(copy.label)).toHaveFocus();
  });

  it.each(["Meta", "Control"])("sends with %s+Enter, once", async (key) => {
    const user = await open();
    await screen.findByLabelText(copy.label);
    await user.keyboard(`{${key}>}{Enter}{/${key}}`);
    expect(mocks.send).not.toHaveBeenCalled();
    await user.keyboard("Hi{Enter}there");
    expect(mocks.send).not.toHaveBeenCalled();
    await user.keyboard(`{${key}>}{Enter}{/${key}}`);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0]?.[0].text).toBe("Hi\nthere");
  });

  it("goes past an unknown earlier reply with the button only", async () => {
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
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await screen.findByRole("alert");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("asks before it discards text, and only then", async () => {
    const user = await open();
    const field = await screen.findByLabelText(copy.label);
    await user.type(field, "Hi");
    await user.click(screen.getByRole("button", { name: copy.cancel }));
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      copy.Discard.title,
    );
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(mocks.send).not.toHaveBeenCalled();
    if (!screen.queryByRole("alertdialog"))
      await user.click(screen.getByRole("button", { name: copy.cancel }));
    await user.click(
      screen.getByRole("button", { name: draftCopy.Discard.keep }),
    );
    expect(screen.getByLabelText(copy.label)).toHaveValue("Hi");
    await waitFor(() =>
      expect(screen.getByLabelText(copy.label)).toHaveFocus(),
    );

    await user.click(screen.getByRole("button", { name: copy.cancel }));
    await user.click(
      screen.getByRole("button", {
        name: draftCopy.Discard.confirm,
      }),
    );
    expect(screen.queryByLabelText(copy.label)).toBeNull();

    await user.click(screen.getByRole("button", { name: BAR }));
    await screen.findByLabelText(copy.label);
    await user.click(screen.getByRole("button", { name: copy.cancel }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByLabelText(copy.label)).toBeNull();
  });

  it("asks before it discards people alone", async () => {
    const user = await open([ANN], ANN, {}, true);
    await user.click(await screen.findByRole("button", { name: "Add Bcc" }));
    await user.type(screen.getByLabelText("Bcc"), "bea@example.com");
    await user.click(
      screen.getByRole("button", { name: draftCopy.Discard.confirm }),
    );
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  describe("with a saved draft", () => {
    const openSaved = async (draft: object, canCopy = true) => {
      mocks.read.mockResolvedValue({ ok: true, value: draft });
      return open([ANN], ANN, { draft: { id: "d1" } } as object, canCopy);
    };
    const button = (name: string) => screen.getByRole("button", { name });

    it("opens where it was left and sends it as that draft", async () => {
      const user = await openSaved({
        ...saved,
        files: [{ name: "offer.pdf", size: 5 }],
      });
      expect(await screen.findByLabelText(copy.label)).toHaveValue("Dear Ann");
      expect(button("Remove bea@example.com")).toBeInTheDocument();
      expect(screen.getByText("offer.pdf")).toBeInTheDocument();
      await user.click(sendButton());
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.send).toHaveBeenCalledWith(
        expect.objectContaining({
          text: "Dear Ann",
          cc: ["bea@example.com"],
          savedDraft: { id: "d1", revision: 4 },
        }),
      );
      expect(mocks.send.mock.calls[0]?.[0]).not.toHaveProperty("files");
    });

    it("saves what is typed and keeps it on Close", async () => {
      const user = await open([ANN], ANN, {}, true);
      await user.type(await screen.findByLabelText(copy.label), "Hi");
      await user.click(button(draftCopy.close));
      expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
        mailboxId: "mb",
        draftId: expect.any(String),
        reply: { threadId: "th", emailId: "e1" },
        text: "Hi",
        revision: 0,
      });
      expect(screen.queryByLabelText(copy.label)).toBeNull();
      expect(mocks.refresh).toHaveBeenCalled();
      expect(mocks.discard).not.toHaveBeenCalled();
    });

    it("stays open on Close while the text is not saved", async () => {
      mocks.save.mockRejectedValue(new Error("offline"));
      const user = await open([ANN], ANN, {}, true);
      await user.type(await screen.findByLabelText(copy.label), "Hi");
      await user.click(button(draftCopy.close));
      expect(screen.getByLabelText(copy.label)).toHaveValue("Hi");
      expect(screen.getByText(draftCopy.notSaved)).toBeInTheDocument();
    });

    it("sends nothing while Close is still saving", async () => {
      const user = await open([ANN], ANN, {}, true);
      const text = await screen.findByLabelText(copy.label);
      await user.type(text, "Hi");
      const saving = Promise.withResolvers<unknown>();
      mocks.save.mockReturnValueOnce(saving.promise);
      await user.click(button(draftCopy.close));
      expect(button(draftCopy.close)).toHaveAttribute("aria-busy", "true");
      expect(sendButton()).toBeDisabled();
      expect(button(draftCopy.Discard.confirm)).toBeDisabled();
      await user.type(text, " lost{Control>}{Enter}{/Control}");
      expect(text).toHaveValue("Hi");
      await act(async () => saving.reject(new Error("offline")));
      expect(mocks.send).not.toHaveBeenCalled();
      expect(sendButton()).toBeEnabled();
      expect(button(draftCopy.close)).not.toHaveAttribute("aria-busy");
    });

    it("loads once on Open draft", async () => {
      const target = Promise.withResolvers<unknown>();
      mocks.target.mockReturnValue(target.promise);
      const user = userEvent.setup();
      render(tree("e1", ["e1"], true, "visible", saved));
      await user.click(button(draftCopy.open));
      expect(button(draftCopy.open)).toHaveAttribute("aria-busy", "true");
      await user.click(button(draftCopy.open));
      expect(mocks.target).toHaveBeenCalledOnce();
      await act(async () => target.resolve(null));
      expect(button(draftCopy.open)).not.toHaveAttribute("aria-busy");
      expect(screen.getByRole("alert")).toHaveTextContent(copy.targetFailed);
    });

    it("shows someone else's draft, to take over or discard", async () => {
      const user = await openSaved(bobs);
      expect(await screen.findByText(/^Bob is writing/)).toBeInTheDocument();
      expect(screen.getByText("Dear Ann")).toBeInTheDocument();
      expect(screen.queryByLabelText(copy.label)).toBeNull();
      await user.click(button(draftCopy.Discard.confirm));
      expect(screen.getByRole("alertdialog")).toHaveTextContent(/^.*Bob is/);
      await user.click(button(draftCopy.Discard.keep));
      mocks.takeOver.mockResolvedValue({
        ok: true,
        value: { ...saved, text: "Dear Ann, hi", revision: 5 },
      });
      await user.click(button("Take over"));
      expect(await screen.findByLabelText(copy.label)).toHaveValue(
        "Dear Ann, hi",
      );
      expect(mocks.discard).not.toHaveBeenCalled();
    });

    it("keeps the text when someone took it over, and can take it back", async () => {
      const user = await openSaved(saved);
      const text = await screen.findByLabelText(copy.label);
      mocks.save.mockResolvedValueOnce({
        ok: false,
        error: {
          code: "CONFLICT",
          status: 409,
          kind: "mailbox_saved_draft_changed",
          draft: bobs,
        },
      });
      await user.type(text, " and Bea");
      await user.tab();
      await user.click(document.body);
      act(() => (document.activeElement as HTMLElement | null)?.blur());
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /^Bob is writing this draft now/,
      );
      expect(text).toHaveValue("Dear Ann and Bea");
      expect(text).toHaveAttribute("readonly");
      expect(screen.queryByRole("button", { name: copy.send })).toBeNull();
      // Locked, but still where it was.
      expect(screen.getByRole("button", { name: "Add Bcc" })).toBeDisabled();
      mocks.takeOver.mockResolvedValue({
        ok: true,
        value: { ...saved, revision: 9 },
      });
      // Files cannot be added now, but the rest of the form works.
      expect(
        button(draftCopy.takeBack).closest("[aria-disabled=true]"),
      ).toBeNull();
      await user.click(button(draftCopy.takeBack));
      expect(mocks.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: "Dear Ann and Bea", revision: 9 }),
      );
      expect(sendButton()).toBeEnabled();
    });

    it("does not offer to edit a draft that is too long", async () => {
      await openSaved({ ...bobs, truncated: true });
      expect(await screen.findByText(draftCopy.truncated)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    });
  });

  it("names everyone the reply leaves off", async () => {
    await open([ANN], ANN, {
      replyAll: [JONAS, "Ann@example.com"],
      leftOff: ["Team: bea@example.com;"],
    });
    expect(
      (await screen.findByText(copy.leftOff)).parentElement,
    ).toHaveTextContent(
      `${copy.leftOff} ${JONAS}, Ann@example.com, Team: bea@example.com;`,
    );
  });

  it("says nothing about others when nobody is left off", async () => {
    await open();
    await screen.findByLabelText(copy.label);
    expect(screen.queryByText(copy.leftOff)).toBeNull();
  });

  it("answers all: shows everyone in Cc, sends to them and names who is left off", async () => {
    const user = await openAll();
    expect(
      within(screen.getByRole("list", { name: "Cc" })).getByText(JONAS),
    ).toBeInTheDocument();
    expect(screen.getByText(copy.leftOff).parentElement).toHaveTextContent(
      `${copy.leftOff} ${CUSO}`,
    );
    await user.click(sendButton());
    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      expectedRecipients: [ANN],
      cc: [JONAS],
    });
    expect(mocks.send.mock.calls[0]?.[0]).not.toHaveProperty("bcc");
  });

  it("offers Reply all until everyone is in Cc, then goes back to the text", async () => {
    const user = await openAll();
    expect(formReplyAll()).toBeNull();
    expect(screen.getByLabelText(copy.label)).toHaveFocus();
    await user.click(screen.getByRole("button", { name: `Remove ${JONAS}` }));
    expect(formReplyAll()).toBeInTheDocument();
  });

  it("names a person taken out of Cc as left off", async () => {
    const user = await openAll();
    await user.click(screen.getByRole("button", { name: `Remove ${JONAS}` }));
    expect(screen.getByText(copy.leftOff).parentElement).toHaveTextContent(
      `${copy.leftOff} ${JONAS}, ${CUSO}`,
    );
    await user.click(sendButton());
    expect(mocks.send.mock.calls[0]?.[0]).not.toHaveProperty("cc");
  });

  it.each([
    ["the switch is off", { replyAll: [JONAS], leftOff: [] }, false],
    ["it would add nobody", { replyAll: [], leftOff: [CUSO] }, true],
  ])("offers no Reply all when %s", async (_case, others, canCopy) => {
    await open([ANN], ANN, others, canCopy);
    await screen.findByLabelText(copy.label);
    expect(formReplyAll()).toBeNull();
  });

  it("offers no Cc or Bcc while the switch is off", async () => {
    await open();
    await screen.findByLabelText(copy.label);
    expect(screen.queryByRole("button", { name: "Add Cc" })).toBeNull();
  });

  it("adds Bcc behind its button and says who sees it", async () => {
    const user = await openAll();
    expect(screen.queryByText(addresses.bccHint)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add Bcc" }));
    expect(screen.getByText(addresses.bccHint)).toBeInTheDocument();
    // Not ended with Enter: it goes out all the same.
    await user.type(screen.getByLabelText("Bcc"), "boss@example.com");
    await user.click(sendButton());
    expect(mocks.send.mock.calls[0]?.[0].bcc).toEqual(["boss@example.com"]);
  });

  it.each([
    ["mailbox_recipient_invalid", 422, `${JONAS} can't be used.`],
    ["mailbox_compose_paused", 409, `Remove ${JONAS}, then send again.`],
  ])("names the people a %s refusal is about", async (kind, status, text) => {
    const user = await openAll();
    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: { code: "BAD_INPUT", kind, status, recipients: [JONAS] },
    });
    await user.click(sendButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByLabelText(copy.label)).toHaveValue("Hi");
    expect(
      screen.getByRole("button", { name: `Remove ${JONAS}` }),
    ).toBeInTheDocument();
  });

  it("locks the people of a reply that may be out", async () => {
    const user = await openAll();
    mocks.send.mockRejectedValueOnce(new Error("offline"));
    await user.click(sendButton());
    const again = await screen.findByRole("button", { name: copy.sendAgain });
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
    await user.click(again);
    expect(mocks.send.mock.calls[1]).toEqual(mocks.send.mock.calls[0]);
  });

  it("answers all from the bar, with everyone in Cc at once", async () => {
    mocks.target.mockResolvedValue({
      ok: true,
      value: { recipients: [ANN], from: ANN, replyAll: [JONAS], leftOff: [] },
    });
    const user = userEvent.setup();
    render(tree("e1", ["e1"], true));
    await user.click(screen.getByRole("button", { name: copy.openAll }));
    expect(await screen.findByLabelText(copy.label)).toHaveFocus();
    expect(
      within(screen.getByRole("list", { name: "Cc" })).getByText(JONAS),
    ).toBeInTheDocument();
    expect(formReplyAll()).toBeNull();
  });

  describe("from the email's header", () => {
    const forward = en.App.Mailboxes.Forward;
    const replyIcon = () =>
      screen.getByRole("button", { name: "Reply to Ann" });
    const more = copy.more.replace("{name}", "Ann");
    const button = (name: string) => screen.getByRole("button", { name });
    const THREAD = [
      { id: "e1", name: "Ann" },
      { id: "e2", name: "Bea" },
    ];
    const actions = (index: number) => ({
      emailId: THREAD[index].id,
      name: THREAD[index].name,
      canReply: true,
      canCopy: true,
      canForward: true,
    });
    /** Ann's email, then Bea's, which the bar answers. */
    function show(files = [{ filename: "invoice.pdf", allowed: true }]) {
      mocks.target.mockResolvedValue({
        ok: true,
        value: { recipients: [ANN], from: ANN, replyAll: [JONAS], leftOff: [] },
      });
      render(
        <NextIntlClientProvider locale="en" messages={en}>
          <EmailActionsProvider>
            <ol>
              {THREAD.map(({ id, name }, index) => (
                <li key={id}>
                  <p>{`Email from ${name}`}</p>
                  <EmailHeaderActions {...actions(index)} />
                </li>
              ))}
              {THREAD.map(({ id, name }) => (
                <MailboxReply
                  key={id}
                  email={{ mailboxId: "mb", threadId: "th", emailId: id }}
                  name={name}
                  time="Dec 3"
                  mailboxAddress={BOX}
                  forwardFiles={files}
                  canCopy
                  canAttach
                  listedIds={["e1", "e2"]}
                />
              ))}
              <ReplyBar {...actions(1)} />
            </ol>
          </EmailActionsProvider>
        </NextIntlClientProvider>,
      );
      const user = userEvent.setup();
      return Object.assign(user, {
        pick: async (name: string) => {
          await user.click(button(more));
          await user.click(await screen.findByRole("menuitem", { name }));
        },
      });
    }
    const form = (name: string) => screen.findByRole("form", { name });
    const REPLY_ANN = "Reply to the email from Ann, Dec 3";
    const REPLY_BEA = "Reply to the email from Bea, Dec 3";
    const FORWARD_ANN = "Forward the email from Ann, Dec 3";

    it("opens the reply, scrolls to it and gives the focus back", async () => {
      const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
      onTestFinished(() => scroll.mockRestore());
      const user = show();
      await user.click(replyIcon());
      expect(await screen.findByLabelText(copy.label)).toHaveFocus();
      expect(scroll.mock.contexts).toEqual([
        (await form(REPLY_ANN)).parentElement,
      ]);
      await user.click(button(copy.cancel));
      expect(replyIcon()).toHaveFocus();
      expect(screen.queryByRole("form")).toBeNull();
    });

    it("keeps the text when Reply all and Forward follow", async () => {
      const user = show();
      await user.click(replyIcon());
      await user.type(await screen.findByLabelText(copy.label), "Hi");
      await user.pick(copy.openAll);
      expect(
        await screen.findByRole("button", { name: `Remove ${JONAS}` }),
      ).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByLabelText(copy.label)).toHaveFocus(),
      );
      await user.pick(forward.open);
      await waitFor(() =>
        expect(screen.getByLabelText(forward.to)).toHaveFocus(),
      );
      expect(screen.getByLabelText(copy.label)).toHaveValue("Hi");
      expect(mocks.target).toHaveBeenCalledOnce();
    });

    it("keeps an open form where it is, whatever else opens", async () => {
      const user = show();
      await user.click(replyIcon());
      const text = await screen.findByLabelText(copy.label);
      await user.type(text, "Hi Ann");
      const reply = await form(REPLY_ANN);
      const inOrder = (...nodes: Node[]) =>
        nodes.every(
          (node, index) =>
            index === 0 ||
            nodes[index - 1].compareDocumentPosition(node) &
              Node.DOCUMENT_POSITION_FOLLOWING,
        );
      const last = screen.getByText("Email from Bea");
      const bar = () => button("Reply to Bea…");
      expect(inOrder(last, reply, bar())).toBe(true);
      await user.pick(forward.open);
      const sentOn = await form(FORWARD_ANN);
      await user.click(bar());
      const other = await form(REPLY_BEA);
      expect(inOrder(last, reply, sentOn, other, bar())).toBe(true);
      expect(text).toBeInTheDocument();
      expect(text).toHaveValue("Hi Ann");
      // One closes, the others stay.
      await user.click(within(other).getByRole("button", { name: "Cancel" }));
      expect(bar()).toHaveFocus();
      await user.click(within(sentOn).getByRole("button", { name: "Cancel" }));
      expect(button(more)).toHaveFocus();
      expect(text).toHaveValue("Hi Ann");
    });

    it("goes to an open form from the bar, and back to what opened it", async () => {
      const user = show();
      await user.click(button("Reply to Bea"));
      const text = await screen.findByLabelText(copy.label);
      await user.type(text, "Hi");
      await user.click(button("Reply to Bea…"));
      expect(text).toHaveFocus();
      expect(text).toHaveValue("Hi");
      expect(mocks.target).toHaveBeenCalledOnce();
      // Leaving the form saved it.
      await user.click(button(draftCopy.close));
      expect(button("Reply to Bea")).toHaveFocus();
    });

    it("loads on the button that asked", async () => {
      const user = show();
      const target = Promise.withResolvers<unknown>();
      mocks.target.mockReturnValueOnce(target.promise);
      await user.pick(copy.openAll);
      const menu = screen.getByRole("button", { name: more });
      await waitFor(() => expect(menu).toHaveAttribute("aria-busy", "true"));
      expect(document.querySelectorAll("[aria-busy=true]")).toHaveLength(1);
      await act(async () => target.resolve(null));
      expect(screen.getByText(REPLY_ANN)).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(copy.targetFailed);
      expect(menu).not.toHaveAttribute("aria-busy");
      expect(menu).toHaveFocus();
    });

    it("gives the focus back to what opened each form", async () => {
      const user = show();
      const cancel = (name: string) =>
        user.click(screen.getByRole("button", { name }));
      const menu = () => screen.getByRole("button", { name: more });
      await user.pick(forward.open);
      await screen.findByLabelText(forward.to);
      await cancel(forward.cancel);
      expect(menu()).toHaveFocus();
      for (const name of [copy.openAll, forward.open]) {
        await user.click(screen.getByRole("button", { name }));
        if (name === forward.open) await cancel(forward.cancel);
        else {
          await screen.findByLabelText(copy.label);
          await cancel(copy.cancel);
          // Everyone in Cc counts as written.
          await cancel(draftCopy.Discard.confirm);
        }
        expect(screen.getByRole("button", { name })).toHaveFocus();
      }
    });

    it("says at the end why it cannot be answered or forwarded", async () => {
      const user = show([{ filename: "setup.exe", allowed: false }]);
      mocks.target.mockResolvedValue({
        ok: true,
        value: { recipients: [], from: null },
      });
      await user.click(replyIcon());
      expect(await screen.findByRole("alert")).toHaveTextContent(copy.none);
      await user.pick(forward.open);
      expect(await screen.findByText(/setup\.exe/)).toBeInTheDocument();
      expect(screen.getByText(FORWARD_ANN)).toBeInTheDocument();
      expect(screen.queryByLabelText(forward.to)).toBeNull();
    });
  });

  describe("with a file", () => {
    const files = en.App.Mailboxes.Files;
    const attach = () =>
      fireEvent.change(
        document.querySelector('input[type="file"]') as HTMLInputElement,
        { target: { files: [new File(["hello"], "offer.pdf")] } },
      );

    it("keeps and locks it while the reply is unconfirmed", async () => {
      const user = await open();
      await user.type(await screen.findByLabelText(copy.label), "Hi");
      attach();
      mocks.send.mockRejectedValueOnce(new Error("offline"));
      await user.click(sendButton());
      await screen.findByText(copy.unconfirmed);
      expect(screen.getByRole("button", { name: files.attach })).toBeDisabled();
      expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
      await user.click(screen.getByRole("button", { name: copy.sendAgain }));
      const [first, second] = mocks.send.mock.calls.map(([sent]) => sent);
      expect(second.draftId).toBe(first.draftId);
      expect(second.files[0].name).toBe("offer.pdf");
      expect(await second.files[0].text()).toBe("hello");
    });

    it("lets it change after a 413", async () => {
      const user = await open();
      await user.type(await screen.findByLabelText(copy.label), "Hi");
      attach();
      mocks.send.mockResolvedValueOnce({
        ok: false,
        error: { code: "BAD_INPUT", status: 413 },
      });
      await user.click(sendButton());
      await screen.findByText(files.tooLarge);
      await user.click(
        screen.getByRole("button", { name: "Remove offer.pdf" }),
      );
      expect(sendButton()).toBeEnabled();
    });

    it("asks before it is discarded, and starts the next reply without it", async () => {
      const user = await open();
      await screen.findByLabelText(copy.label);
      attach();
      await user.click(screen.getByRole("button", { name: copy.cancel }));
      await user.click(
        screen.getByRole("button", {
          name: draftCopy.Discard.confirm,
        }),
      );
      await user.click(screen.getByRole("button", { name: BAR }));
      await screen.findByLabelText(copy.label);
      expect(screen.queryByText("offer.pdf")).toBeNull();
    });
  });
});
