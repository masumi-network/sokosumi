import "@/test/chat-browser-mocks";
import type { ChatRoom } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { makeRoom } from "@/components/chat/__tests__/chat-room-fixtures";
import { OrganizationChatList } from "@/components/chat/organization-chat-list.client";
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
vi.mock("@/components/chat/organization-chat-list.client", { spy: true });
vi.mock("@/lib/actions/badge-campaign/action", () => ({}));
vi.mock("@/components/chat/organization-chat-list.actions", () => ({}));
vi.mock("@/components/chat/fetch-sidebar-room-collection", () => ({
  fetchSidebarRoomCollection: async () => ({
    rooms: listedRooms,
    nextCursor: null,
  }),
}));

let listedRooms: ChatRoom[] = [];
beforeEach(() => {
  listedRooms = [];
});
vi.mock("@/app/chat/components/room-cache-provider", () => ({
  useRoomSelection: () => null,
  useRoomIntentPrefetch: () => undefined,
}));

function renderChatList(deferred: Promise<SidebarChatListDeferred>) {
  render(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      timeZone="UTC"
      formats={createFormats("h23")}
    >
      <QueryClientProvider client={new QueryClient()}>
        <SidebarProvider>
          <SidebarChatList
            rooms={listedRooms}
            deferred={deferred}
            currentUserId="user-1"
            organizationId="org-1"
          />
        </SidebarProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

it.each([
  ["phone", 375, 812],
  ["tablet", 768, 1024],
  ["desktop", 1440, 900],
] as const)(
  "keeps the first Create channel click on %s",
  async (_, width, height) => {
    await page.viewport(width, height);
    const pending = Promise.withResolvers<SidebarChatListDeferred>();
    renderChatList(pending.promise);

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

it.each([
  // 640-767 is still the phone layout.
  ["phone", 700, 44],
  ["tablet", 768, 32],
] as const)(
  "gives both + buttons a full target on %s, and opens in place",
  async (_, width, target) => {
    await page.viewport(width, 900);
    // The heading's + for a Direct needs a Direct in the list.
    listedRooms = [makeRoom({ kind: "direct", slug: null })];
    renderChatList(new Promise(() => {}));

    for (const name of ["Create channel", "New direct message"]) {
      const button = page.getByRole("button", { name, exact: true }).element();
      const { left, top, width: size } = button.getBoundingClientRect();
      const hit = (distance: number) =>
        button.contains(
          document.elementFromPoint(left + size / 2, top + size / 2 - distance),
        );
      expect(hit(target / 2 - 1)).toBe(true);
      expect(hit(target / 2 + 1)).toBe(false);
    }

    await page
      .getByRole("button", { name: "New direct message", exact: true })
      .click();
    await expect
      .element(page.getByRole("dialog", { name: "New direct message" }))
      .toBeVisible();
  },
);
