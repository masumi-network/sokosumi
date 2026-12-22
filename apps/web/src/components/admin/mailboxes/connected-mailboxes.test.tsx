import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/../messages/en.json";

const mocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
  close: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/actions/admin-mailboxes/action", () => ({
  closeAdminMailboxAction: mocks.close,
  disconnectAdminMailboxAction: mocks.disconnect,
}));

import { ConnectedMailboxes } from "./connected-mailboxes";

const MAILBOX = {
  id: "m-1",
  address: "sales@cmo.test",
  displayName: "Sales",
  organizationName: "Acme",
  closing: false,
};

async function open(
  mailbox: { organizationName?: string | null; closing?: boolean } = {},
  button = "Disconnect sales@cmo.test",
) {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ConnectedMailboxes mailboxes={[{ ...MAILBOX, ...mailbox }]} />
    </NextIntlClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: button }));
  return { user, dialog: within(await screen.findByRole("alertdialog")) };
}

describe("ConnectedMailboxes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("says what will happen and disconnects only with a reason", async () => {
    mocks.disconnect.mockResolvedValue({ ok: true, value: null });
    const { user, dialog } = await open();
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      /Nobody in Acme can open this mailbox anymore.*stay in Resend.*connected again/,
    );
    const confirm = dialog.getByRole("button", { name: "Disconnect" });
    expect(confirm).toBeDisabled();
    await user.type(dialog.getByLabelText("Reason"), "Pilot over");
    expect(mocks.disconnect).not.toHaveBeenCalled();
    await user.click(confirm);
    expect(mocks.disconnect).toHaveBeenCalledWith({
      id: "m-1",
      reason: "Pilot over",
    });
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
  });

  it("disconnects nothing when the admin cancels", async () => {
    const { user, dialog } = await open({ organizationName: null });
    await user.type(dialog.getByLabelText("Reason"), "Pilot over");
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mocks.disconnect).not.toHaveBeenCalled();
  });

  it.each([
    ["Core refuses", () => mocks.disconnect.mockResolvedValue({ ok: false })],
    ["no answer comes", () => mocks.disconnect.mockRejectedValue(new Error())],
  ])("keeps the dialog open when %s", async (_case, arrange) => {
    arrange();
    const { user, dialog } = await open();
    await user.type(dialog.getByLabelText("Reason"), "Pilot over");
    await user.click(dialog.getByRole("button", { name: "Disconnect" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "could not be disconnected",
    );
  });

  it("says what closing deletes and what Resend keeps, then closes only with a reason", async () => {
    mocks.close.mockResolvedValue({ ok: true, value: { closed: true } });
    const { user, dialog } = await open({}, "Close sales@cmo.test");
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      /can't be undone.*Deleted: the inbox in Resend.*Kept by Resend: its copies of received mail.*address stays taken/,
    );
    const confirm = dialog.getByRole("button", { name: "Close for good" });
    expect(confirm).toBeDisabled();
    await user.type(dialog.getByLabelText("Reason"), "Team is gone");
    await user.click(confirm);
    expect(mocks.close).toHaveBeenCalledWith({
      id: "m-1",
      reason: "Team is gone",
    });
    expect(mocks.disconnect).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(mocks.toast.success).toHaveBeenCalledWith(
      "sales@cmo.test is closed.",
    );
  });

  it("offers only to finish a close that did not, and never calls it closed", async () => {
    mocks.close.mockResolvedValue({ ok: true, value: { closed: false } });
    const { user, dialog } = await open(
      { closing: true },
      "Finish closing sales@cmo.test",
    );
    expect(screen.queryByText("Disconnect")).not.toBeInTheDocument();
    await user.type(dialog.getByLabelText("Reason"), "Again");
    await user.click(dialog.getByRole("button", { name: "Close for good" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledOnce());
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("keeps the close dialog open when Core refuses", async () => {
    mocks.close.mockResolvedValue({ ok: false });
    const { user, dialog } = await open({}, "Close sales@cmo.test");
    await user.type(dialog.getByLabelText("Reason"), "Team is gone");
    await user.click(dialog.getByRole("button", { name: "Close for good" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "wasn't confirmed",
    );
  });
});
