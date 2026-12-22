import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/../messages/en.json";

const mocks = vi.hoisted(() => ({ check: vi.fn(), connect: vi.fn() }));

vi.mock("@/lib/actions/admin-mailboxes/action", () => ({
  checkAdminMailboxAction: mocks.check,
  connectAdminMailboxAction: mocks.connect,
}));
vi.mock("@/lib/actions/admin-search/client", () => ({
  searchOrganizationsClient: vi.fn(),
  searchUsersClient: vi.fn(),
}));
// The pickers have their own tests; here each is a button that picks.
vi.mock("@/components/admin/async-search-combobox", () => ({
  buildComboboxLabels: () => ({}),
  AsyncSearchCombobox: ({
    id,
    onChange,
    disabled,
  }: {
    id: string;
    onChange: (value: object) => void;
    disabled: boolean;
  }) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange({ id: `${id}-1`, name: id })}
    >
      pick {id}
    </button>
  ),
}));
vi.mock("@/components/ui/select", () => ({
  Select: ({
    onValueChange,
    value,
    children,
  }: {
    onValueChange: (value: string) => void;
    value: string;
    children: React.ReactNode;
  }) => (
    <div>
      {children}
      <button type="button" onClick={() => onValueChange("inbox-a")}>
        pick from {value || "inboxes"}
      </button>
    </div>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: () => null,
  SelectItem: () => null,
}));

import { ConnectInboxForm } from "./connect-inbox-form";

const PLAN = {
  address: "support@cmo.test",
  displayName: "Support",
  organizationName: "Acme",
  organizationSlug: "acme",
  memberName: "Ada",
  memberEmail: "ada@example.com",
  hasHistory: true,
  isReserved: true,
  memberCanOpen: true,
  confirmation: "signed",
};
const BODY = {
  inboxId: "inbox-a",
  organizationId: "organization-1",
  memberUserId: "member-1",
  memberAccess: "reply",
  reason: "Pilot",
};

async function fill() {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ConnectInboxForm
        inboxes={[{ id: "inbox-a", address: PLAN.address, name: "Support" }]}
      />
    </NextIntlClientProvider>,
  );
  await user.click(screen.getByText("pick from inboxes"));
  await user.click(screen.getByText("pick organization"));
  await user.click(screen.getByText("pick member"));
  await user.type(screen.getByLabelText("Reason"), "Pilot");
  return user;
}

describe("ConnectInboxForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("asks for each missing reason, then connects only after the confirmation", async () => {
    const refusal = (kind: string) => ({ ok: false, error: { kind } });
    mocks.check
      .mockResolvedValueOnce(refusal("mailbox_reserved_reason_required"))
      .mockResolvedValueOnce(refusal("mailbox_history_reason_required"))
      .mockResolvedValueOnce({ ok: true, value: PLAN });
    mocks.connect.mockResolvedValue({ ok: true, value: null });
    const user = await fill();
    const check = screen.getByRole("button", { name: "Check inbox" });

    await user.click(check);
    await user.type(
      await screen.findByLabelText("Reason to use a reserved address"),
      "Own inbox",
    );
    await user.click(check);
    await user.type(
      await screen.findByLabelText("Reason to show earlier mail"),
      "Agreed",
    );
    await user.click(check);

    const dialog = await screen.findByRole("alertdialog");
    for (const text of [
      "support@cmo.test",
      "Acme (acme)",
      "Ada (ada@example.com)",
      "Read and reply",
      "This is a reserved address.",
      "The mailbox will show mail the inbox already holds.",
    ])
      expect(dialog).toHaveTextContent(text);
    expect(dialog).not.toHaveTextContent("not switched on");
    expect(mocks.connect).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", { name: "Connect inbox" }),
    );
    expect(mocks.connect).toHaveBeenCalledWith({
      body: {
        ...BODY,
        allowReserved: "Own inbox",
        historyAuthorized: "Agreed",
        confirmation: "signed",
      },
    });
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Reason")).toHaveValue("");
  });

  it("warns when Mailboxes are not switched on for the first member", async () => {
    mocks.check.mockResolvedValue({
      ok: true,
      value: { ...PLAN, memberCanOpen: false },
    });
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Check inbox" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "Mailboxes are not switched on for the first member, so they cannot open it yet.",
    );
  });

  it("connects nothing when the admin cancels", async () => {
    mocks.check.mockResolvedValue({ ok: true, value: PLAN });
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Check inbox" }));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("shows Core's refusal and opens no confirmation", async () => {
    mocks.check.mockResolvedValue({
      ok: false,
      error: { message: "The inbox has agent settings" },
    });
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Check inbox" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The inbox has agent settings",
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
