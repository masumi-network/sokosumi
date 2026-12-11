import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en.json";
import { SidebarGroup, SidebarProvider } from "@/components/ui/sidebar";
import { UnreadInboxSection } from "./chat-unread-inbox-section";
import { ChatUnreadsFilterChip } from "./chat-unread-nav-rows";

vi.mock("next/navigation", () => ({ usePathname: () => "/chat" }));
vi.mock("@/app/chat/actions", () => ({ markAllChatUnreadReadAction: vi.fn() }));
vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}));

/**
 * The real chip and the real caught-up message inside the real sidebar
 * group, as the chat list mounts them: focus moves between them by the
 * group's and the chip's own markers.
 */
function Sidebar({ unread }: { unread: boolean }) {
  const [unreadOnly, setUnreadOnly] = useState(true);
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <SidebarProvider>
        <SidebarGroup>
          <ChatUnreadsFilterChip
            unreadOnly={unreadOnly}
            onUnreadOnlyChange={setUnreadOnly}
          />
          <UnreadInboxSection
            caughtUp={unreadOnly && !unread}
            showsReadLabel={false}
            hasNeedsYou={false}
            needsYou={[]}
            other={[]}
            roomRowProps={() => {
              throw new Error("no rooms listed");
            }}
            onShowAll={() => setUnreadOnly(false)}
          />
        </SidebarGroup>
      </SidebarProvider>
    </NextIntlClientProvider>
  );
}

describe("UnreadInboxSection caught-up message", () => {
  it("turns the filter off from Show all and hands focus to the chip", async () => {
    render(<Sidebar unread={false} />);

    await userEvent.click(screen.getByRole("button", { name: "Show all" }));

    const chip = screen.getByRole("button", { name: "Unreads" });
    expect(chip).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(chip).toHaveFocus();
  });

  // An unread arriving takes the message away under the keyboard: focus
  // must not fall to the page.
  it("hands focus to the chip when an unread takes the message away", async () => {
    const { rerender } = render(<Sidebar unread={false} />);
    screen.getByRole("button", { name: "Show all" }).focus();

    rerender(<Sidebar unread />);

    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    const chip = screen.getByRole("button", { name: "Unreads" });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(chip).toHaveFocus();
  });
});
