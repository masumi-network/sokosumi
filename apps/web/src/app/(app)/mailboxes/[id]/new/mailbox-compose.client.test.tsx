import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/actions/mailbox/action", () => ({
  sendMailboxEmailAction: mocks.send,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    refresh: mocks.refresh,
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

import { MailboxCompose } from "./mailbox-compose.client";

const copy = en.App.Mailboxes.Compose;
const button = (name: string) => screen.getByRole("button", { name });
const refuse = (error: object) =>
  mocks.send.mockResolvedValueOnce({
    ok: false,
    error: { code: "BAD_INPUT", ...error },
  });
const drafts = () => mocks.send.mock.calls.map(([sent]) => sent.draftId);

const page = (mode: "visible" | "hidden" = "visible") => (
  <NextIntlClientProvider locale="en" messages={en}>
    <Activity mode={mode}>
      <MailboxCompose mailboxId="mb" from="Sales <sales@cmo.xyz>" />
    </Activity>
  </NextIntlClientProvider>
);

async function write() {
  const user = userEvent.setup();
  const { rerender } = render(page());
  expect(button(copy.send)).toBeDisabled();
  await user.type(screen.getByLabelText(copy.to), "ann@example.com");
  await user.type(screen.getByLabelText(copy.subject), "Hello");
  await user.type(screen.getByLabelText(copy.message), "Hi Ann");
  return Object.assign(user, { rerender });
}

describe("MailboxCompose", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.mockResolvedValue({ ok: true, value: { sent: true } });
  });

  it("sends the email with the keyboard and opens Sent", async () => {
    const user = await write();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith({
      mailboxId: "mb",
      to: ["ann@example.com"],
      subject: "Hello",
      text: "Hi Ann",
      draftId: expect.any(String),
    });
    expect(mocks.replace).toHaveBeenCalledWith("/mailboxes/mb?folder=sent");
  });

  it("sends to several people in To, Cc and Bcc, each once", async () => {
    const user = await write();
    await user.type(
      screen.getByLabelText(copy.to),
      "{Enter}bob@example.com, ANN@example.com;",
    );
    expect(mocks.send).not.toHaveBeenCalled();
    await user.click(button("Add Cc"));
    await user.type(screen.getByLabelText("Cc"), "cleo@example.com");
    await user.click(button("Add to Cc"));
    expect(button("Remove cleo@example.com")).toBeInTheDocument();
    await user.click(button("Add Bcc"));
    await user.type(screen.getByLabelText("Bcc"), "dan@example.com");
    await user.click(button(copy.send));
    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      to: ["ann@example.com", "bob@example.com"],
      cc: ["cleo@example.com"],
      bcc: ["dan@example.com"],
    });
  });

  it("sends nothing while a field holds what is not an address", async () => {
    const user = await write();
    await user.type(screen.getByLabelText(copy.to), ", bob");
    await user.click(button(copy.send));
    await user.type(screen.getByLabelText(copy.message), "{Control>}{Enter}");
    expect(mocks.send).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: copy.to })).toHaveValue("bob");
  });

  it("keeps every pasted address and sends only once ten or fewer are left", async () => {
    const user = await write();
    await user.click(screen.getByLabelText(copy.to));
    await user.paste(
      `,${Array.from({ length: 10 }, (_, i) => `p${i}@example.com`).join(",")}`,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("at most 10 people");
    expect(button(copy.send)).toBeDisabled();
    await user.click(button("Remove p0@example.com"));
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(button(copy.send));
    expect(mocks.send.mock.calls[0]?.[0].to).toHaveLength(10);
  });

  it("names the addresses Core refuses", async () => {
    const user = await write();
    refuse({
      status: 422,
      kind: "mailbox_recipient_invalid",
      recipients: ["ann@example.com"],
    });
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "ann@example.com can't be used.",
    );
  });

  it.each([
    ["invalid", { status: 422 }],
    ["busy", { status: 429 }],
    ["gone", { status: 404 }],
    ["draftChanged", { status: 409, kind: "mailbox_draft_changed" }],
    ["paused", { status: 409, kind: "mailbox_compose_paused" }],
  ] as const)("says %s and keeps the text", async (notice, error) => {
    const user = await write();
    refuse(error);
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy[notice]);
    expect(screen.getByLabelText(copy.message)).toHaveValue("Hi Ann");
    expect(mocks.replace).not.toHaveBeenCalled();
    // Only a pause changes what the page around it says.
    expect(mocks.refresh).toHaveBeenCalledTimes(notice === "paused" ? 1 : 0);
  });

  it("sends the kept text after a pause that ended while the page was hidden", async () => {
    const user = await write();
    refuse({ status: 409, kind: "mailbox_compose_paused" });
    await user.click(button(copy.send));
    await screen.findByRole("alert");
    user.rerender(page("hidden"));
    user.rerender(page("visible"));
    await user.click(button(copy.send));
    expect(mocks.send.mock.calls[1]).toEqual(mocks.send.mock.calls[0]);
    expect(mocks.replace).toHaveBeenCalledWith("/mailboxes/mb?folder=sent");
  });

  it("repeats an unconfirmed email unchanged, under the same draft", async () => {
    const user = await write();
    mocks.send.mockRejectedValueOnce(new Error("offline"));
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.unconfirmed,
    );
    for (const label of [copy.to, copy.subject, copy.message])
      await user.type(screen.getByLabelText(label), "x");
    await user.click(button(copy.sendAgain));
    expect(mocks.send.mock.calls[1]).toEqual(mocks.send.mock.calls[0]);
  });

  it("sends past an earlier unconfirmed email only by the button", async () => {
    const user = await write();
    refuse({
      status: 409,
      kind: "mailbox_reply_unresolved",
      unresolvedReplyId: "earlier",
    });
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.unresolved);
    await user.type(screen.getByLabelText(copy.message), "{Control>}{Enter}");
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await user.click(button(copy.sendAnyway));
    expect(mocks.send.mock.calls[1]?.[0].unresolvedReplyId).toBe("earlier");
    expect(new Set(drafts()).size).toBe(2);
  });

  it("never sends an unconfirmed email under a new id because of another tab's", async () => {
    const user = await write();
    mocks.send.mockRejectedValueOnce(new Error("offline"));
    await user.click(button(copy.send));
    refuse({
      status: 409,
      kind: "mailbox_reply_unresolved",
      unresolvedReplyId: "other-tab",
    });
    await user.click(
      await screen.findByRole("button", { name: copy.sendAgain }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.draftChanged,
    );
    expect(screen.queryByRole("button", { name: copy.sendAnyway })).toBeNull();
    await user.click(button(copy.sendAgain));
    expect(mocks.send.mock.calls[2]).toEqual(mocks.send.mock.calls[0]);
  });

  it("asks before it discards text", async () => {
    const user = await write();
    await user.click(button(copy.discard));
    await user.click(button(copy.Discard.keep));
    expect(mocks.push).not.toHaveBeenCalled();
    expect(screen.getByLabelText(copy.message)).toHaveValue("Hi Ann");
    await user.click(button(copy.discard));
    await user.click(button(copy.Discard.confirm));
    expect(mocks.push).toHaveBeenCalledWith("/mailboxes/mb");
  });
});
