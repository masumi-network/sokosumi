import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Sidebar, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { SIDEBAR_ROW_LINK_CLASS } from "@/components/ui/sidebar-classes";
import { SIDEBAR_COMPACT_MEDIA_QUERY } from "@/lib/ui-preferences/sidebar-state";
import { GlobalRail } from "./global-rail.client";
import {
  SidebarContextPanel,
  SidebarMobileChatsDestination,
  SidebarPanelProvider,
  useSidebarPanel,
} from "./sidebar-context-panel";
import { NAV_DESTINATIONS, NAV_GROUPS } from "./sidebar-sections";

let pathname = "/chat/rooms/test";
const { pushMock, searchRef } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  searchRef: { current: "" },
}));
let mobile = false;
let compact = false;

beforeEach(() => {
  pushMock.mockClear();
  pathname = "/chat/rooms/test";
  mobile = false;
  compact = false;
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: compact && query === SIDEBAR_COMPACT_MEDIA_QUERY,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as MediaQueryList,
  );
});
afterEach(() => vi.restoreAllMocks());

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ prefetch: vi.fn(), push: pushMock }),
  useSearchParams: () => new URLSearchParams(searchRef.current),
}));
vi.mock("next/link", () => ({
  default: ({
    onNavigate,
    onClick,
    ...props
  }: ComponentProps<typeof import("next/link").default>) => (
    <a
      {...props}
      href={String(props.href)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        onNavigate?.({ preventDefault() {} });
      }}
    />
  ),
}));
vi.mock("@/app/components/project-scope/use-project-scope", () => ({
  useProjectScope: () => ({ hrefFor: (href: string) => href }),
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mobile }));
vi.mock("@/app/chat/components/use-chat-tab-unread-presence", () => ({
  useChatTabUnreadPresence: () => ({ showUnreadDot: false }),
}));

function Shell() {
  const { open, openMobile, setOpenMobile } = useSidebar();
  const { section } = useSidebarPanel();

  return (
    <>
      <button type="button" onClick={() => setOpenMobile(true)}>
        Open drawer
      </button>
      <output>{open || openMobile ? "open" : "closed"}</output>
      {!mobile && (
        <GlobalRail scope={{ userId: "alice", organizationId: "org-a" }} />
      )}
      <Sidebar>
        {mobile && <GlobalRail mobile />}
        <SidebarContextPanel
          chats={
            <>
              <SidebarMobileChatsDestination />
              <p>Room list</p>
            </>
          }
        >
          <button
            type="button"
            style={{ display: "none" }}
            ref={(button) => {
              if (button) button.checkVisibility = () => false;
            }}
          >
            Hidden project control
          </button>
          <a href="/social">{section} links</a>
        </SidebarContextPanel>
      </Sidebar>
      <textarea aria-label="Composer" defaultValue="Unsent message" />
    </>
  );
}

function Fixture() {
  return (
    <SidebarProvider defaultOpen={false}>
      <SidebarPanelProvider>
        <Shell />
      </SidebarPanelProvider>
    </SidebarProvider>
  );
}

it("opens a collapsed panel and preserves the draft until the route changes", () => {
  const { rerender } = render(<Fixture />);
  const composer = screen.getByRole("textbox", { name: "Composer" });
  const marketing = screen.getByRole("link", { name: "groups.marketing" });
  expect(screen.getByRole("status")).toHaveTextContent("closed");

  fireEvent.click(marketing);
  expect(screen.getByRole("status")).toHaveTextContent("open");
  expect(marketing).toHaveAttribute("data-panel-active");
  expect(marketing).not.toHaveAttribute("aria-current");
  const chats = screen.getByRole("button", { name: "chats" });
  expect(chats).toHaveAttribute("aria-current", "location");
  expect(chats).toHaveAttribute("aria-pressed", "false");
  expect(marketing).toHaveClass("bg-sidebar-accent");
  expect(marketing).not.toHaveClass("border-sidebar-border");
  expect(screen.getByText("marketing links")).toBeVisible();
  expect(screen.getByText("Room list")).not.toBeVisible();
  expect(screen.getByRole("textbox", { name: "Composer" })).toBe(composer);
  expect(composer).toHaveValue("Unsent message");

  pathname = "/social";
  rerender(<Fixture />);
  pathname = "/chat/rooms/test";
  rerender(<Fixture />);
  expect(marketing).not.toHaveAttribute("data-panel-active");
  expect(screen.getByText("Room list")).toBeVisible();
});

it("keeps the mobile drawer open across section selections", () => {
  mobile = true;
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "Open drawer" }));
  fireEvent.click(screen.getByRole("button", { name: "groups.marketing" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "backToRooms" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(screen.getByText("Room list")).toBeVisible();
});

it("uses one Escape to dismiss the phone drawer and restores focus", () => {
  mobile = true;
  render(<Fixture />);
  const trigger = screen.getByRole("button", { name: "Open drawer" });
  trigger.focus();
  fireEvent.click(trigger);
  const drawer = screen.getByRole("dialog");
  const marketing = within(drawer).getByRole("button", {
    name: "groups.marketing",
  });
  fireEvent.click(marketing);
  marketing.focus();
  expect(within(drawer).queryByRole("tooltip")).toBeNull();
  fireEvent.keyDown(marketing, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps Chats out of the phone rail and provides an All chats destination", () => {
  mobile = true;
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "Open drawer" }));
  const drawer = screen.getByRole("dialog");
  expect(within(drawer).queryByRole("button", { name: "chats" })).toBeNull();
  const rail = within(drawer).getByRole("navigation");
  // Work, Calendar, Records, Company, Marketing and the close control.
  expect(within(rail).getAllByRole("button")).toHaveLength(6);
  expect(
    within(drawer).getByRole("link", { name: "allChats" }),
  ).toHaveAttribute("href", "/chat/rooms");
});

it("overlays the compact panel and dismisses it on second click, Escape or navigation", () => {
  compact = true;
  const { container, rerender } = render(<Fixture />);
  const marketing = screen.getByRole("link", { name: "groups.marketing" });
  expect(container.querySelector('[data-slot="sidebar-gap"]')).toHaveClass(
    "max-lg:w-0",
  );

  fireEvent.click(marketing);
  expect(screen.getByText("marketing links")).toBeVisible();
  fireEvent.click(marketing);
  expect(marketing).not.toHaveAttribute("data-panel-active");

  fireEvent.click(marketing);
  fireEvent.keyDown(marketing, { key: "Escape" });
  expect(marketing).not.toHaveAttribute("data-panel-active");

  fireEvent.click(marketing);
  pathname = "/social";
  rerender(<Fixture />);
  expect(marketing).not.toHaveAttribute("data-panel-active");
});

it("hands keyboard focus directly to the open Chats panel", async () => {
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "chats" }), {
    detail: 0,
  });
  await waitFor(() =>
    expect(screen.getByRole("link", { name: "home" })).toHaveFocus(),
  );
});

it("keeps rail icons distinct from destination icons", () => {
  for (const { Icon } of NAV_GROUPS) {
    expect(NAV_DESTINATIONS.map((item) => item.Icon)).not.toContain(Icon);
  }
});

it("starts unknown and Home routes in Chats with Home first", () => {
  pathname = "/chat";
  render(<Fixture />);
  const chats = screen.getByRole("button", { name: "chats" });
  expect(chats).toHaveAttribute("aria-current", "location");
  fireEvent.click(chats);
  const [home] = within(
    document.getElementById("app-sidebar-panel") as HTMLElement,
  ).getAllByRole("link");
  expect(home).toHaveAttribute("href", "/chat");
  expect(home).toHaveAttribute("aria-current", "page");
  expect(home).toHaveClass(...SIDEBAR_ROW_LINK_CLASS.split(" "));
});

it("rests Home like the rooms below it when another page is open", () => {
  render(<Fixture />);
  const [home] = within(
    document.getElementById("app-sidebar-panel") as HTMLElement,
  ).getAllByRole("link");
  expect(home).not.toHaveAttribute("aria-current");
  expect(home).toHaveClass(...SIDEBAR_ROW_LINK_CLASS.split(" "));
});

it("gives every group a 16px glyph, Agents the bot", () => {
  render(<Fixture />);
  const rail = within(screen.getByRole("navigation"));
  for (const button of [
    ...rail.getAllByRole("button"),
    ...rail.getAllByRole("link"),
  ]) {
    expect(button).toHaveClass("h-12", "w-16");
    const icon = button.querySelector("svg");
    expect(icon).toHaveAttribute("stroke-width", "2");
    expect(icon).toHaveClass("size-4", "md:size-3.5");
    if (button.getAttribute("aria-label") === "groups.work") {
      expect(icon).toHaveClass("lucide-bot");
    }
  }
});

it("opens the Calendar at once, on the view last used, when its rail icon is clicked", () => {
  localStorage.setItem("sokosumi.calendar.view", "month");
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "groups.calendar" }));
  expect(pushMock).toHaveBeenCalledWith("/calendar?view=month");
  localStorage.removeItem("sokosumi.calendar.view");
  fireEvent.click(screen.getByRole("button", { name: "groups.calendar" }));
  expect(pushMock).toHaveBeenLastCalledWith("/calendar");
});

it("links Company to the last committed page even after leaving and remounting", () => {
  const { rerender, unmount } = render(<Fixture />);
  const company = () => screen.getByRole("link", { name: "groups.company" });
  expect(company()).toHaveAttribute("href", "/company");

  pathname = "/company/holidays";
  rerender(<Fixture />);
  expect(company()).toHaveAttribute("href", "/company/holidays");
  pathname = "/studio";
  rerender(<Fixture />);
  unmount();
  render(<Fixture />);

  expect(company()).toHaveAttribute("href", "/company/holidays");
});
