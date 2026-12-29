import "@/test/chat-browser-mocks";
import type { Member } from "@sokosumi/core-client";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { makeRoom } from "@/components/chat/__tests__/chat-room-fixtures";
import messages from "@/messages/en.json";
import { EditChannelDialog } from "./edit-channel-dialog";
import { ParticipantCheckboxes } from "./participant-checkboxes";

vi.mock("@/app/chat/actions", () => ({}));

const LONG = "Donaudampfschifffahrtsgesellschaftskapitaen".repeat(3);

beforeEach(async () => {
  await page.viewport(320, 640);
});

it("fits channel settings in a 320px window", async () => {
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <EditChannelDialog
        channel={makeRoom({ kind: "channel", name: LONG, slug: LONG })}
        open
        onOpenChange={() => {}}
      >
        <button type="button">Settings</button>
      </EditChannelDialog>
    </NextIntlClientProvider>,
  );

  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  const box = dialog.element().getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(320);
  for (const control of dialog.element().querySelectorAll("button, input")) {
    const { left, right } = control.getBoundingClientRect();
    expect(left).toBeGreaterThanOrEqual(box.left);
    expect(right).toBeLessThanOrEqual(box.right);
  }
});

it("keeps every checkbox in reach beside a long name", async () => {
  const member: Member = {
    id: "member-1",
    organizationId: "org-1",
    role: "member",
    seatAssignedAt: null,
    lastSeenAt: null,
    createdAt: new Date("2026-07-01T12:00:00.000Z"),
    user: {
      id: "user-1",
      name: LONG,
      email: `${LONG}@example.com`,
      image: null,
    },
  };
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <div data-testid="panel" style={{ width: 272 }}>
        <ParticipantCheckboxes
          members={[member]}
          coworkers={[]}
          memberIds={[]}
          coworkerIds={[]}
          onMemberIdsChange={() => {}}
          onCoworkerIdsChange={() => {}}
          membersLoadFailed={false}
        />
      </div>
    </NextIntlClientProvider>,
  );

  const panel = page.getByTestId("panel").element().getBoundingClientRect();
  const checkbox = page.getByRole("checkbox").element().getBoundingClientRect();
  expect(checkbox.width).toBeGreaterThanOrEqual(16);
  expect(checkbox.right).toBeLessThanOrEqual(panel.right);
});
