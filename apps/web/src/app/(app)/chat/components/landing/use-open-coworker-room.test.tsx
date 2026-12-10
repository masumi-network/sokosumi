import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  OpenCoworkerRoomProvider,
  useOpenCoworkerRoom,
} from "./use-open-coworker-room";

const ensureCoworkerDirectRoomAction = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/app/chat/actions", () => ({ ensureCoworkerDirectRoomAction }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/chat",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/components/chat/organization-chat-events", () => ({
  notifyOrganizationChatRoomsChanged: vi.fn(),
}));

function Cta() {
  const { isPending, openCoworkerRoom } = useOpenCoworkerRoom();
  return (
    <button type="button" onClick={() => openCoworkerRoom("coworker-1")}>
      {isPending ? "opening" : "open"}
    </button>
  );
}

describe("OpenCoworkerRoomProvider", () => {
  beforeEach(() => {
    ensureCoworkerDirectRoomAction.mockReset();
    toast.error.mockReset();
  });

  it("unlocks the CTA when the action rejects", async () => {
    ensureCoworkerDirectRoomAction.mockRejectedValue(new Error("offline"));
    render(
      <OpenCoworkerRoomProvider>
        <Cta />
      </OpenCoworkerRoomProvider>,
    );

    await act(async () => {
      screen.getByRole("button").click();
    });

    await waitFor(() =>
      expect(screen.getByRole("button")).toHaveTextContent("open"),
    );
    expect(toast.error).toHaveBeenCalledWith("cta.error");
  });
});
