import type { ChatRoom } from "@sokosumi/core-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import Link from "next/link";
import type { ComponentProps } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { publishMembershipVisibleRooms } from "@/components/chat/membership-visible-rooms-store";
import { Sidebar, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { SIDEBAR_ROW_LINK_CLASS } from "@/components/ui/sidebar-classes";
import {
  RAIL_COLLAPSED_ATTRIBUTE,
  RAIL_COLLAPSED_BOOT_SCRIPT,
} from "@/lib/ui-preferences/rail-collapsed";
import { SIDEBAR_COMPACT_MEDIA_QUERY } from "@/lib/ui-preferences/sidebar-state";
import { GlobalRail } from "./global-rail.client";
import {
  SidebarContextPanel,
  SidebarMobileChatsDestination,
  SidebarPanelProvider,
  useSidebarPanel,
} from "./sidebar-context-panel";
import { rememberSidebarDestination } from "./sidebar-destination-memory";
import { NAV_DESTINATIONS, NAV_GROUPS } from "./sidebar-sections";

const SCOPE = { userId: "alice", organizationId: "org-a" };
let pathname = "/chat/rooms/test";
const { pushMock, searchRef } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  searchRef: { current: "" },
}));
let mobile = false;
let compact = false;

beforeEach(() => {
  pushMock.mockImplementation((href: string) => {
    pathname = new URL(href, window.location.origin).pathname;
  });
  localStorage.clear();
  publishMembershipVisibleRooms(
    [workspaceRoom("test", SCOPE.organizationId)],
    SCOPE.organizationId,
  );
  pathname = "/chat/rooms/test";
  mobile = false;
  compact = false;
  sidebarAlreadyCompact = false;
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

function workspaceRoom(id: string, organizationId: string): ChatRoom {
  return {
    id,
    organizationId,
    kind: "channel",
    discoverability: "public",
    myAccess: "member",
    coworkerMembers: [],
    sokoBotMembers: [],
  } as unknown as ChatRoom;
}

let sidebarAlreadyCompact = false;
vi.mock("@/components/ui/sidebar", async (importOriginal) => {
  const sidebar =
    await importOriginal<typeof import("@/components/ui/sidebar")>();
  return {
    ...sidebar,
    useSidebar: () => {
      const context = sidebar.useSidebar();
      return sidebarAlreadyCompact
        ? { ...context, isCompact: true, open: false }
        : context;
    },
  };
});
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ prefetch: vi.fn(), push: pushMock }),
  useSearchParams: () => new URLSearchParams(searchRef.current),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    onNavigate,
    onClick,
    ...props
  }: ComponentProps<typeof import("next/link").default>) => (
    <a
      {...props}
      href={String(href)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        let cancelled = false;
        onNavigate?.({
          preventDefault() {
            cancelled = true;
          },
        });
        if (!cancelled) pushMock(String(href));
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

type RailProps = ComponentProps<typeof GlobalRail>;

function Shell({ railProps }: { railProps: RailProps }) {
  const { open, openMobile, setOpenMobile } = useSidebar();
  const { section } = useSidebarPanel();

  return (
    <>
      <button type="button" onClick={() => setOpenMobile(true)}>
        Open drawer
      </button>
      <output>{open || openMobile ? "open" : "closed"}</output>
      {!mobile && <GlobalRail {...railProps} />}
      <Sidebar>
        {mobile && <GlobalRail mobile mailboxes={railProps.mailboxes} />}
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
          <Link href="/social">{section} links</Link>
        </SidebarContextPanel>
      </Sidebar>
      <textarea aria-label="Composer" defaultValue="Unsent message" />
    </>
  );
}

function Fixture({ railProps = { scope: SCOPE } }: { railProps?: RailProps }) {
  return (
    <SidebarProvider defaultOpen={false}>
      <SidebarPanelProvider>
        <Shell railProps={railProps} />
      </SidebarPanelProvider>
    </SidebarProvider>
  );
}

// The rail has its own Suspense boundary, so it can first hydrate after the
// provider's layout effects have already read the compact media query.
it("hydrates the server rail when the sidebar is already compact", async () => {
  const container = document.createElement("div");
  container.innerHTML = renderToString(<Fixture />);
  document.body.append(container);
  sidebarAlreadyCompact = true;
  const onRecoverableError = vi.fn();

  const root = await act(async () =>
    hydrateRoot(container, <Fixture />, { onRecoverableError }),
  );

  expect(onRecoverableError).not.toHaveBeenCalled();
  // Once hydrated, the compact rail takes over.
  expect(
    within(container).getByRole("button", { name: "groups.marketing" }),
  ).toBeInTheDocument();
  act(() => root.unmount());
  container.remove();
});

it("opens the desktop destination and preserves the composer draft", () => {
  const { rerender } = render(<Fixture />);
  const composer = screen.getByRole("textbox", { name: "Composer" });
  const marketing = screen.getByRole("link", { name: "groups.marketing" });
  expect(screen.getByRole("status")).toHaveTextContent("closed");

  fireEvent.click(marketing);
  rerender(<Fixture />);
  expect(pathname).toBe("/studio");
  expect(screen.getByRole("status")).toHaveTextContent("open");
  expect(marketing).toHaveAttribute("data-panel-active");
  expect(marketing).toHaveAttribute("aria-current", "location");
  const chats = screen.getByRole("link", { name: "chats" });
  expect(chats).not.toHaveAttribute("aria-current");
  expect(chats).toHaveAttribute("href", "/chat/rooms/test");
  expect(marketing).toHaveClass("bg-sidebar-accent");
  expect(marketing).not.toHaveClass("border-sidebar-border");
  expect(screen.getByText("marketing links")).toBeVisible();
  expect(screen.getByText("Room list")).not.toBeVisible();
  expect(screen.getByRole("textbox", { name: "Composer" })).toBe(composer);
  expect(composer).toHaveValue("Unsent message");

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
  // Work, Calendar, Records, Company, Marketing.
  expect(within(rail).getAllByRole("button")).toHaveLength(5);
  expect(
    within(drawer).getByRole("link", { name: "allChats" }),
  ).toHaveAttribute("href", "/chat/rooms");
});

it("keeps compact icon clicks on the page and closes the overlay when a row commits navigation", () => {
  compact = true;
  const { container, rerender } = render(<Fixture />);
  const marketing = screen.getByLabelText("groups.marketing");
  expect(container.querySelector('[data-slot="sidebar-gap"]')).toHaveClass(
    "max-lg:w-0",
  );

  fireEvent.click(marketing);
  rerender(<Fixture />);
  expect(pathname).toBe("/chat/rooms/test");
  expect(screen.getByText("marketing links")).toBeVisible();
  fireEvent.click(marketing);
  rerender(<Fixture />);
  expect(pathname).toBe("/chat/rooms/test");
  expect(marketing).not.toHaveAttribute("data-panel-active");

  fireEvent.click(marketing);
  fireEvent.keyDown(marketing, { key: "Escape" });
  expect(marketing).not.toHaveAttribute("data-panel-active");

  fireEvent.click(marketing);
  fireEvent.click(screen.getByRole("link", { name: "marketing links" }));
  rerender(<Fixture />);
  expect(pathname).toBe("/social");
  expect(marketing).not.toHaveAttribute("data-panel-active");
});

it("hands keyboard focus directly to the open compact Chats panel", async () => {
  compact = true;
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "chats" }), {
    detail: 0,
  });
  await waitFor(() =>
    expect(screen.getByRole("link", { name: "home" })).toHaveFocus(),
  );
});

it("keeps rail icons distinct from destination icons except Work", () => {
  for (const { id, Icon } of NAV_GROUPS) {
    if (id === "work") continue;
    expect(NAV_DESTINATIONS.map((item) => item.Icon)).not.toContain(Icon);
  }
});

it("starts unknown and Home routes in Chats with Home first", () => {
  pathname = "/chat";
  render(<Fixture />);
  const chats = screen.getByRole("link", { name: "chats" });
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

it("gives every group a 16px glyph, Work the ListTodo icon", () => {
  render(<Fixture />);
  const rail = within(screen.getByRole("navigation"));
  for (const button of [
    ...rail.getAllByRole("button"),
    ...rail.getAllByRole("link"),
  ].filter((el) => !el.hasAttribute("aria-expanded"))) {
    expect(button).toHaveClass("h-12", "w-16");
    const icon = button.querySelector("svg");
    expect(icon).toHaveAttribute("stroke-width", "2");
    expect(icon).toHaveClass("size-4", "md:size-3.5");
    if (button.getAttribute("aria-label") === "groups.work") {
      expect(icon).toHaveClass("lucide-list-todo");
    }
  }
});

it("collapses the rail, keeps the state for the next load and expands again", () => {
  const html = document.documentElement;
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "collapseRail" }));
  expect(html).toHaveAttribute(RAIL_COLLAPSED_ATTRIBUTE);

  html.removeAttribute(RAIL_COLLAPSED_ATTRIBUTE);
  new Function(RAIL_COLLAPSED_BOOT_SCRIPT)();
  expect(html).toHaveAttribute(RAIL_COLLAPSED_ATTRIBUTE);

  fireEvent.click(screen.getByRole("button", { name: "expandRail" }));
  expect(html).not.toHaveAttribute(RAIL_COLLAPSED_ATTRIBUTE);
  new Function(RAIL_COLLAPSED_BOOT_SCRIPT)();
  expect(html).not.toHaveAttribute(RAIL_COLLAPSED_ATTRIBUTE);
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

it("links Company to Overview when the stored Fundraising page is hidden", () => {
  rememberSidebarDestination(SCOPE, "company", "company-fundraising");
  render(<Fixture railProps={{ scope: SCOPE, companyManage: false }} />);

  expect(screen.getByRole("link", { name: "groups.company" })).toHaveAttribute(
    "href",
    "/company",
  );
});

it("uses panel controls until the loading shell has a workspace scope", () => {
  const { rerender } = render(<Fixture railProps={{}} />);
  fireEvent.click(screen.getByLabelText("groups.marketing"));
  rerender(<Fixture railProps={{}} />);

  expect(pathname).toBe("/chat/rooms/test");
  expect(screen.getByText("marketing links")).toBeVisible();
});

it("reopens the last chat from Chats after another section and a reload", () => {
  const { rerender, unmount } = render(<Fixture />);
  pathname = "/company/holidays";
  rerender(<Fixture />);
  unmount();
  render(<Fixture />);

  fireEvent.click(screen.getByLabelText("chats"));

  expect(pathname).toBe("/chat/rooms/test");
  expect(screen.getByText("Room list")).toBeVisible();
});

it("keeps the workspace's last chat when an Elsewhere room of another workspace opens", () => {
  const { rerender } = render(<Fixture />);
  pathname = "/chat/rooms/elsewhere";
  rerender(<Fixture />);
  pathname = "/company";
  rerender(<Fixture />);

  expect(screen.getByRole("link", { name: "chats" })).toHaveAttribute(
    "href",
    "/chat/rooms/test",
  );
});

it.each([
  ["nothing to open or manage", false, [], false],
  [
    "a Mailbox to open",
    true,
    [
      {
        id: "mb-1",
        displayName: "Support",
        address: "support@mail.test",
        unreadThreadCount: 0,
      },
    ],
    false,
  ],
  ["only Mailboxes to manage", true, [], true],
])(
  "gives Mailboxes a section by what the reader has: %s",
  (_, open, openable, manages) => {
    const mailboxes = { openable, manages };
    render(<Fixture railProps={{ mailboxes }} />);

    const rail = screen.getByRole("navigation");
    const labels = within(rail)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    const calendar = labels.indexOf("groups.calendar");
    expect(labels[calendar + 1]).toBe(
      open ? "groups.mailboxes" : "groups.records",
    );
    if (open) {
      fireEvent.click(
        within(rail).getByRole("button", { name: "groups.mailboxes" }),
      );
      expect(pushMock).toHaveBeenLastCalledWith("/mailboxes");
    }
  },
);

it.each([false, true])(
  "marks Mailboxes with a dot, and no number, while one has unread mail (phone: %s)",
  (phone) => {
    mobile = phone;
    const rail = (unreadThreadCount: number) => ({
      mailboxes: {
        openable: [
          {
            id: "mb-1",
            displayName: "Support",
            address: "support@mail.test",
            unreadThreadCount: 0,
          },
          {
            id: "mb-2",
            displayName: "Sales",
            address: "sales@mail.test",
            unreadThreadCount,
          },
        ],
        manages: false,
      },
    });
    const { rerender } = render(<Fixture railProps={rail(12)} />);
    if (phone)
      fireEvent.click(screen.getByRole("button", { name: "Open drawer" }));
    const icon = screen.getByRole("button", {
      name: "groups.mailboxes, unreadMail",
    });
    expect(icon.querySelector(".rounded-full")).not.toBeNull();
    expect(icon).not.toHaveTextContent("12");

    rerender(<Fixture railProps={rail(0)} />);
    expect(
      screen
        .getByRole("button", { name: "groups.mailboxes" })
        .querySelector(".rounded-full"),
    ).toBeNull();
  },
);

it("shows the phone rail's Mailboxes icon to a manager who can open none", () => {
  mobile = true;
  render(
    <Fixture railProps={{ mailboxes: { openable: [], manages: true } }} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open drawer" }));

  expect(
    screen.getByRole("button", { name: "groups.mailboxes" }),
  ).toBeInTheDocument();
});
