import "@/test/chat-browser-mocks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { AppMobileChrome } from "@/app/components/app-mobile-chrome.client";
import { makeRoom } from "@/components/chat/__tests__/chat-room-fixtures";
import { SidebarProvider } from "@/components/ui/sidebar";
import { createFormats } from "@/i18n/time-format";
import messages from "@/messages/en.json";
import ChatPage from "./page";

function rooms() {
  return Array.from({ length: 40 }, (_, index) =>
    makeRoom({
      id: `room-${index}`,
      name: `channel-${index}`,
      slug: `channel-${index}`,
    }),
  );
}

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/chat/rooms",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/auth/auth.server", () => ({
  getSession: async () => ({
    user: { id: "user-1" },
    session: { activeOrganizationId: "org-1" },
  }),
}));
vi.mock("@/app/components/private-sidebar-cache", () => ({
  loadSidebarChatList: async () => ({
    rooms: rooms(),
    elsewherePins: Promise.resolve([]),
    deferred: new Promise(() => {}),
  }),
}));
vi.mock("@/app/components/sidebar/components/personal-assistant-nav", () => ({
  default: () => null,
}));
vi.mock("@/app/chat/actions", () => ({}));
vi.mock("@/lib/actions/badge-campaign/action", () => ({}));
vi.mock("@/components/chat/organization-chat-list.actions", () => ({}));
vi.mock("@/components/chat/fetch-sidebar-room-collection", () => ({
  fetchSidebarRoomCollection: async () => ({
    rooms: rooms(),
    nextCursor: null,
  }),
}));
vi.mock("@/app/chat/components/room-cache-provider", () => ({
  useChromePathname: () => "/chat/rooms",
  useRoomSelection: () => null,
  useRoomIntentPrefetch: () => undefined,
}));

it("scrolls the end of the chat list clear of the phone's tab bar", async () => {
  await page.viewport(375, 667);
  const chatPage = await ChatPage({ searchParams: Promise.resolve({}) });
  render(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      timeZone="UTC"
      formats={createFormats("h23")}
    >
      <QueryClientProvider client={new QueryClient()}>
        <SidebarProvider>
          {/* The scroller and gutter of the app frame's `main`. */}
          <main className="flex max-h-dvh min-h-dvh flex-1 flex-col overflow-x-hidden overflow-y-auto p-4">
            <div className="flex min-h-full flex-1 flex-col overflow-visible">
              <AppMobileChrome>{chatPage}</AppMobileChrome>
            </div>
          </main>
        </SidebarProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );

  const main = page.getByRole("main").element();
  await page.getByRole("button", { name: "Show 35 more" }).click();
  // The list's last line, under all the channels.
  const last = page.getByRole("button", { name: "Start a message" });
  main.scrollTop = main.scrollHeight;

  const tabBar = page
    .getByRole("navigation", { name: "Main navigation" })
    .element();
  expect(main.scrollTop).toBeGreaterThan(0);
  // Not merely uncovered: the list keeps its 12px above the bar.
  expect(
    tabBar.getBoundingClientRect().top -
      last.element().getBoundingClientRect().bottom,
  ).toBeGreaterThanOrEqual(12);
});
