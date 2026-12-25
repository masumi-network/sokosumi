import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const readHtml = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions/mailbox/action", () => ({
  getMailboxEmailHtmlAction: readHtml,
}));

// happy-dom cannot run DOMPurify; `formatted-mail.browser.test.ts` covers it.
vi.mock("./formatted-mail", () => ({
  formattedMailDocument: (html: string) => `cleaned:${html}`,
}));

import { MailboxEmailBody } from "./mailbox-email-body.client";

const copy = en.App.Mailboxes.Formatted;
const email = { mailboxId: "mb", threadId: "th", emailId: "e1" };

function open() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MailboxEmailBody {...email} subject="Offer">
        <p>plain text</p>
      </MailboxEmailBody>
    </NextIntlClientProvider>,
  );
  return userEvent.click(screen.getByRole("button", { name: copy.show }));
}

describe("MailboxEmailBody", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the cleaned email in a frame without scripts or our origin, and goes back", async () => {
    readHtml.mockResolvedValue({
      ok: true,
      value: { html: "<b>Hi</b>", truncated: false },
    });
    await open();
    const frame = await screen.findByTitle(copy.title);
    expect(readHtml).toHaveBeenCalledWith(email);
    expect(frame).toHaveAttribute(
      "sandbox",
      "allow-popups allow-popups-to-escape-sandbox",
    );
    expect(frame).not.toHaveAttribute("src");
    expect(frame).toHaveAttribute("srcdoc", "cleaned:<b>Hi</b>");
    expect(screen.queryByText("plain text")).toBeNull();
    expect(screen.getByText(copy.imagesBlocked)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: copy.hide }));
    expect(screen.getByText("plain text")).toBeInTheDocument();
    expect(screen.queryByTitle(copy.title)).toBeNull();
  });

  it("says when a long email is cut", async () => {
    readHtml.mockResolvedValue({
      ok: true,
      value: { html: "<b>Hi</b>", truncated: true },
    });
    await open();
    expect(await screen.findByText(copy.truncated)).toBeInTheDocument();
  });

  it.each([
    ["Core refuses", () => readHtml.mockResolvedValue({ ok: false })],
    ["the request fails", () => readHtml.mockRejectedValue(new Error("x"))],
  ])("keeps the plain text and says so when %s", async (_case, arrange) => {
    arrange();
    await open();
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.failed);
    expect(screen.getByText("plain text")).toBeInTheDocument();
  });
});
