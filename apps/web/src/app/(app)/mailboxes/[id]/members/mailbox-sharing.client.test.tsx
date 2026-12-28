import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({ share: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/actions/mailbox/action", () => ({
  setMailboxSharedWithEveryoneAction: mocks.share,
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));

import { MailboxSharing } from "./mailbox-sharing.client";

describe("MailboxSharing", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks Core to share, and shows the saved state again when that fails", async () => {
    mocks.share.mockResolvedValue({ ok: false, error: { code: "NOT_FOUND" } });
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <MailboxSharing mailboxId="mb-1" sharedWithEveryone={false} />
      </NextIntlClientProvider>,
    );
    const control = screen.getByRole("switch", {
      name: "Share with everyone in the organization",
    });
    expect(control).toHaveAccessibleDescription(/earlier mail included/);
    await userEvent.click(control);
    expect(mocks.share).toHaveBeenCalledWith({
      mailboxId: "mb-1",
      sharedWithEveryone: true,
    });
    await waitFor(() => expect(mocks.error).toHaveBeenCalled());
    expect(control).not.toBeChecked();
  });
});
