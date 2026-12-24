import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { Activity } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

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
const files = en.App.Mailboxes.Files;
const button = (name: string) => screen.getByRole("button", { name });
const refuse = (error: object) =>
  mocks.send.mockResolvedValueOnce({
    ok: false,
    error: { code: "BAD_INPUT", ...error },
  });
const drafts = () => mocks.send.mock.calls.map(([sent]) => sent.draftId);

const page = (mode: "visible" | "hidden" = "visible", canAttach = true) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <Activity mode={mode}>
      <MailboxCompose
        mailboxId="mb"
        from="Sales <sales@cmo.xyz>"
        canAttach={canAttach}
      />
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

const file = (name: string, content = "hello") => new File([content], name);
const attach = (...picked: File[]) =>
  fireEvent.change(
    document.querySelector('input[type="file"]') as HTMLInputElement,
    { target: { files: picked } },
  );
const sentFiles = (call: number): File[] =>
  mocks.send.mock.calls[call]?.[0].files;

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

  it("asks before a link to another Mailbox page takes the draft", async () => {
    const link = document.createElement("a");
    link.href = "/mailboxes/mb/threads/t1";
    const followed = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener("click", followed);
    document.body.append(link);
    onTestFinished(() => link.remove());
    const user = await write();

    await user.click(link);
    expect(followed.mock.calls[0]?.[0].defaultPrevented).toBe(true);
    await user.click(button(copy.Discard.keep));
    expect(screen.getByLabelText(copy.message)).toHaveValue("Hi Ann");

    // A new tab leaves the draft where it is.
    fireEvent.click(link, { metaKey: true });
    expect(screen.queryByRole("alertdialog")).toBeNull();

    followed.mockClear();
    await user.click(link);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(button(copy.Discard.confirm));
    // Once held back, once followed; the form does not come back with the page.
    expect(followed).toHaveBeenCalledTimes(2);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(screen.getByLabelText(copy.message)).toHaveValue("");
    await user.click(link);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("offers no files until Core takes them", () => {
    render(page("visible", false));
    expect(screen.queryByRole("button", { name: files.attach })).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(button(copy.send)).toBeInTheDocument();
  });

  it("sends the files that were not removed", async () => {
    const user = await write();
    attach(file("offer.pdf"));
    attach(file("photo.png"));
    await user.click(button("Remove photo.png"));
    expect(button(files.attach)).toHaveFocus();
    await user.click(button(copy.send));
    expect(sentFiles(0).map(({ name }) => name)).toEqual(["offer.pdf"]);
    expect(await sentFiles(0)[0]?.text()).toBe("hello");
  });

  it.each([
    ["tooLarge", [file("big.pdf", "x".repeat(4_000_001))]],
    ["tooMany", Array.from({ length: 6 }, (_, i) => file(`${i}.pdf`))],
    ["empty", [file("empty.pdf", "")]],
    ["type", [file("script.js")]],
  ] as const)("takes none of a pick that is %s", async (problem, picked) => {
    render(page());
    attach(file("offer.pdf"));
    attach(...picked);
    expect(screen.getByRole("alert")).toHaveTextContent(files[problem]);
    const rows = within(screen.getByRole("list", { name: files.list }));
    expect(rows.getAllByRole("listitem")).toHaveLength(1);
    expect(rows.getByText("offer.pdf")).toBeInTheDocument();
  });

  it("locks the files of an unconfirmed email and repeats the same bytes", async () => {
    const user = await write();
    attach(file("offer.pdf"));
    mocks.send.mockRejectedValueOnce(new Error("offline"));
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.unconfirmed,
    );
    expect(button(files.attach)).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
    await user.click(button(copy.sendAgain));
    expect(sentFiles(1)[0]?.name).toBe("offer.pdf");
    expect(await sentFiles(1)[0]?.text()).toBe("hello");
    expect(new Set(drafts()).size).toBe(1);
  });

  it.each([
    ["tooLarge", { status: 413 }],
    ["refused", { status: 422, kind: "mailbox_files_refused" }],
  ] as const)("says %s and lets the files change", async (notice, error) => {
    const user = await write();
    attach(file("offer.pdf"));
    refuse(error);
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(files[notice]);
    await user.click(button("Remove offer.pdf"));
    await user.click(button(copy.send));
    expect(mocks.send.mock.calls[1]?.[0]).not.toHaveProperty("files");
  });

  it("sends nothing when a file can no longer be read, and stays open", async () => {
    const user = await write();
    const gone = file("offer.pdf");
    gone.arrayBuffer = () => Promise.reject(new Error("NotReadableError"));
    attach(gone);
    await user.click(button(copy.send));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      files.unreadable,
    );
    expect(mocks.send).not.toHaveBeenCalled();
    expect(button("Remove offer.pdf")).toBeEnabled();
  });

  it("asks before it discards files alone", async () => {
    const user = userEvent.setup();
    render(page());
    attach(file("offer.pdf"));
    await user.click(button(copy.discard));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("leaves pasted and dragged text to the field", () => {
    render(page());
    const message = screen.getByLabelText(copy.message);
    // As a spreadsheet copies cells: the text and a picture of it.
    const cells = {
      types: ["text/plain", "text/html", "Files"],
      items: [{ kind: "file", getAsFile: () => file("image.png") }],
    };
    // `fireEvent` returns false for a prevented event.
    expect(fireEvent.paste(message, { clipboardData: cells })).toBe(true);
    const text = { types: ["text/plain"], files: [] };
    expect(fireEvent.drop(message, { dataTransfer: text })).toBe(true);
    expect(screen.queryByRole("list", { name: files.list })).toBeNull();
  });
});
