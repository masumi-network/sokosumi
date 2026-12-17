import "@/test/chat-browser-mocks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { OrganizationChatList } from "@/components/chat/organization-chat-list.client";
import { Sheet } from "@/components/ui/sheet";
import { SidebarProvider } from "@/components/ui/sidebar";
import { createFormats } from "@/i18n/time-format";
import messages from "@/messages/en.json";
import type { SidebarChatListDeferred } from "./private-sidebar-cache";
import { SidebarChatList } from "./sidebar-chat-list.client";

vi.mock("@/app/chat/actions", () => ({
  loadChatComposeRosterAction: async () => {
    const { EMPTY_CHAT_COMPOSE_ROSTER } = await import(
      "@/app/chat/components/chat-compose-dialog"
    );
    return {
      ok: true,
      value: {
        ...EMPTY_CHAT_COMPOSE_ROSTER,
        hasOrganization: true,
        currentUserId: "user-1",
      },
    };
  },
  checkChannelSlugAvailabilityAction: async () => ({
    ok: true,
    value: { status: "available" },
  }),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));
vi.mock("@/components/chat/organization-chat-list.client", { spy: true });
vi.mock("@/lib/actions/badge-campaign/action", () => ({}));
vi.mock("@/components/chat/organization-chat-list.actions", () => ({}));
vi.mock("@/components/chat/fetch-sidebar-room-collection", () => ({
  fetchSidebarRoomCollection: async () => ({ rooms: [], nextCursor: null }),
}));
vi.mock("@/app/chat/components/room-cache-provider", () => ({
  useRoomSelection: () => null,
  useRoomIntentPrefetch: () => undefined,
}));
vi.mock("./sidebar/components/sidebar-context-panel", () => ({
  SidebarMobileChatsDestination: () => null,
}));

it.each([
  ["phone", 375, 812],
  ["tablet", 768, 1024],
  ["desktop", 1440, 900],
] as const)(
  "keeps the first Create channel click on %s",
  async (device, width, height) => {
    await page.viewport(width, height);
    const pending = Promise.withResolvers<SidebarChatListDeferred>();
    render(
      <NextIntlClientProvider
        locale="en"
        messages={messages}
        timeZone="UTC"
        formats={createFormats("h23")}
      >
        <QueryClientProvider client={new QueryClient()}>
          <SidebarProvider>
            <Sheet>
              <SidebarChatList
                rooms={[]}
                deferred={pending.promise}
                currentUserId="user-1"
                organizationId="org-1"
                variant={device === "phone" ? "page" : "sidebar"}
              />
            </Sheet>
          </SidebarProvider>
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );

    await page
      .getByRole("button", { name: "Create channel", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Create a channel" });
    const input = dialog.getByRole("textbox", { name: "Name", exact: true });
    await input.fill("Launch plans");
    const original = input.element();

    // Wait for the real list to receive this response before checking its dialog.
    const archivedRooms: SidebarChatListDeferred["archivedRooms"] = [];
    pending.resolve({ archivedRooms, isOrgOwnerOrAdmin: true });
    await expect
      .poll(
        () =>
          vi.mocked(OrganizationChatList).mock.lastCall?.[0].archivedRooms ===
          archivedRooms,
      )
      .toBe(true);
    await expect.element(dialog).toBeVisible();
    expect(input.element()).toBe(original);
    await expect.element(input).toHaveValue("Launch plans");
  },
);
