import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  push: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/app/chat/actions", () => ({ createDirectRoomAction: mocks.create }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));

import { MessageTeammate } from "./message-teammate.client";

async function press() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MessageTeammate userId="u-bea" name="Bea" />
    </NextIntlClientProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Message Bea" }));
}

beforeEach(() => void vi.clearAllMocks());

it("opens the direct chat with that teammate", async () => {
  mocks.create.mockResolvedValue({ ok: true, value: { id: "room-1" } });
  await press();
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    memberUserId: "u-bea",
  });
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith("/chat/rooms/room-1");
});

it.each([
  ["refuses", () => mocks.create.mockResolvedValue({ ok: false, error: {} })],
  ["cannot be reached", () => mocks.create.mockRejectedValue(new Error())],
])("stays and says so when Core %s", async (_name, answer) => {
  answer();
  await press();
  expect(mocks.push).not.toHaveBeenCalled();
  expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
    en.App.Mailboxes.Teammate.failed,
  );
});
