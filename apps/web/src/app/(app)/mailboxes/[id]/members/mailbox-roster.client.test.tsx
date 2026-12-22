import type { MailboxMember } from "@sokosumi/core-client";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({
  set: vi.fn(),
  remove: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/actions/mailbox/action", () => ({
  setMailboxMembersAction: mocks.set,
  removeMailboxMemberAction: mocks.remove,
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));

import { MailboxRoster } from "./mailbox-roster.client";

const person = (userId: string, name: string) => ({
  userId,
  name,
  email: `${userId}@example.com`,
  image: null,
});
const ANN: MailboxMember = {
  ...person("ann", "Ann"),
  access: "read",
  gateOpen: true,
};
const PEOPLE = [
  person("ann", "Ann"),
  person("ben", "Ben"),
  person("cleo", "Cleo"),
  person("dan", "Dan"),
];

function renderRoster(members: MailboxMember[] = [ANN]) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MailboxRoster
        mailboxId="mb-1"
        mailboxName="Sales"
        members={members}
        people={PEOPLE}
      />
    </NextIntlClientProvider>,
  );
}

describe("MailboxRoster", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.set.mockResolvedValue({ ok: true, value: { failedUserIds: [] } });
    mocks.remove.mockResolvedValue({ ok: true, value: { removed: true } });
  });

  it("adds several people in one go and offers only those not on the list", async () => {
    const user = userEvent.setup();
    renderRoster();
    await user.click(screen.getByRole("button", { name: "Add members" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText("Ann")).toBeNull();
    await user.click(within(dialog).getByRole("checkbox", { name: /Ben/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: /Dan/ }));
    await user.click(
      within(dialog).getByRole("button", { name: "Add 2 people" }),
    );
    expect(mocks.set).toHaveBeenCalledWith({
      mailboxId: "mb-1",
      userIds: ["ben", "dan"],
      access: "read",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.toast.success).toHaveBeenCalledWith("Added 2 people.");
  });

  it("selects everyone the search shows, and names who was not added", async () => {
    mocks.set.mockResolvedValue({
      ok: true,
      value: { failedUserIds: ["cleo"] },
    });
    const user = userEvent.setup();
    renderRoster();
    await user.click(screen.getByRole("button", { name: "Add members" }));
    await user.type(screen.getByRole("searchbox"), "cleo");
    await user.click(screen.getByRole("button", { name: "Select all" }));
    await user.click(screen.getByRole("button", { name: "Add 1 person" }));
    expect(mocks.set.mock.calls[0]?.[0].userIds).toEqual(["cleo"]);
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        expect.stringContaining("Not added: Cleo."),
      ),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("says who does not see the Mailbox yet, and only for them", () => {
    renderRoster([
      ANN,
      { ...person("ben", "Ben"), access: "reply", gateOpen: false },
    ]);
    const [ann, ben] = screen.getAllByRole("listitem");
    expect(ann).not.toHaveTextContent("Can't see this Mailbox yet");
    expect(ben).toHaveTextContent("Can't see this Mailbox yet");
  });

  it("removes a person and keeps focus on the page", async () => {
    const user = userEvent.setup();
    renderRoster();
    await user.click(screen.getByRole("button", { name: "Remove Ann" }));
    expect(mocks.remove).toHaveBeenCalledWith({
      mailboxId: "mb-1",
      userId: "ann",
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add members" })).toHaveFocus(),
    );
  });
});
