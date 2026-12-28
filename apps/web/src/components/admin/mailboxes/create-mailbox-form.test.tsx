import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/../messages/en.json";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock("@/lib/actions/admin-mailboxes/action", () => ({
  createAdminMailboxAction: mocks.create,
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

import { CreateMailboxForm } from "./create-mailbox-form";

const BODY = {
  localPart: "support",
  displayName: "Acme Support",
  organizationId: "create-organization-1",
  memberUserId: "create-member-1",
  memberAccess: "reply",
  reason: "Pilot",
};

async function fill() {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CreateMailboxForm />
    </NextIntlClientProvider>,
  );
  await user.type(screen.getByLabelText("Address"), "support");
  await user.type(screen.getByLabelText("Name"), "Acme Support");
  await user.click(screen.getByText("pick create-organization"));
  await user.click(screen.getByText("pick create-member"));
  const submit = screen.getByRole("button", { name: "Create mailbox" });
  expect(submit).toBeDisabled();
  await user.type(screen.getByLabelText("Reason"), "Pilot");
  return { user, submit };
}

describe("CreateMailboxForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("asks why a reserved address may be used, creates, then clears", async () => {
    mocks.create
      .mockResolvedValueOnce({
        ok: false,
        error: { kind: "mailbox_reserved_reason_required" },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: { id: "m-1", address: "support@cmo.test" },
      });
    const { user, submit } = await fill();
    await user.click(submit);
    expect(mocks.create).toHaveBeenLastCalledWith({ body: BODY });
    await user.type(
      await screen.findByLabelText("Reason to use a reserved address"),
      "Own team",
    );
    await user.click(submit);
    expect(mocks.create).toHaveBeenLastCalledWith({
      body: { ...BODY, allowReserved: "Own team" },
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Address")).toHaveValue(""),
    );
    expect(submit).toBeDisabled();
  });

  it.each([
    [
      "Core's refusal",
      () =>
        mocks.create.mockResolvedValue({
          ok: false,
          error: { message: "The Workspace is at its Mailbox cap" },
        }),
      "at its Mailbox cap",
    ],
    [
      "that no answer came",
      () => mocks.create.mockRejectedValue(new Error()),
      "wasn't confirmed",
    ],
  ])("keeps the form and shows %s", async (_case, arrange, text) => {
    arrange();
    const { user, submit } = await fill();
    await user.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByLabelText("Address")).toHaveValue("support");
  });
});
