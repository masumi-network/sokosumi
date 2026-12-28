import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({ save: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/actions/mailbox/action", () => ({
  setMailboxNewMailAlertsAction: mocks.save,
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));

import { NewMailAlerts } from "./new-mail-alerts.client";

describe("NewMailAlerts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks Core to switch them on, and shows the saved state again when that fails", async () => {
    mocks.save.mockResolvedValue({ ok: false, error: { code: "NOT_FOUND" } });
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <NewMailAlerts mailboxId="mb-1" enabled={false} />
      </NextIntlClientProvider>,
    );
    const control = screen.getByRole("switch", { name: "New mail alerts" });
    await userEvent.click(control);
    expect(mocks.save).toHaveBeenCalledWith({
      mailboxId: "mb-1",
      newMailAlerts: true,
    });
    await waitFor(() => expect(mocks.error).toHaveBeenCalled());
    expect(control).not.toBeChecked();
  });
});
