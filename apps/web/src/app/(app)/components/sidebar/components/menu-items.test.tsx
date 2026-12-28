vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null, isPending: false }),
}));

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { pathnameRef, searchRef, routerPrefetchMock } = vi.hoisted(() => ({
  pathnameRef: { current: "/projects" },
  searchRef: { current: "" },
  routerPrefetchMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameRef.current,
  useSearchParams: () => new URLSearchParams(searchRef.current),
  useRouter: () => ({ prefetch: routerPrefetchMock }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/components/ui/sheet", async () => {
  const { Slot } = await import("radix-ui");
  return {
    SheetClose: ({
      asChild: _asChild,
      ...props
    }: ComponentProps<typeof Slot.Root> & { asChild?: boolean }) => (
      <Slot.Root {...props} />
    ),
  };
});

// Only mock the viewport. The real sidebar primitives pass the leading
// icon slot and the active state through to the rendered link.
vi.mock("@/components/ui/sidebar", async () => ({
  ...(await vi.importActual<typeof import("@/components/ui/sidebar")>(
    "@/components/ui/sidebar",
  )),
  useSidebar: () => ({ isMobile: sidebarIsMobile }),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import MenuItems from "@/app/components/sidebar/components/menu-items";
import { NavigationProgress } from "@/components/navigation-progress.client";
import { HOVER_DWELL_MS } from "@/components/resting-intent-link";
import { OrganizationSeatContext } from "@/contexts/organization-seat-context";
import { approachElement } from "@/test/approach-element";
import { startNavigation } from "@/test/pending-navigation";
import { TestQueryProvider } from "@/test/query-provider";

let sidebarIsMobile = true;

function renderMenu(
  hasAssignedSeat = true,
  isMobile = true,
  newsletterEnabled = false,
  companyManage = false,
  omiBetaEnabled = false,
  openable: {
    id: string;
    displayName: string;
    address: string;
    unreadThreadCount: number;
  }[] = [],
  manages = false,
) {
  sidebarIsMobile = isMobile;
  return render(
    <TestQueryProvider>
      <OrganizationSeatContext value={hasAssignedSeat}>
        <MenuItems
          newsletterEnabled={newsletterEnabled}
          companyManage={companyManage}
          omiBetaEnabled={omiBetaEnabled}
          mailboxes={{ openable, manages }}
        />
      </OrganizationSeatContext>
    </TestQueryProvider>,
  );
}

describe("MenuItems", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sidebarIsMobile = true;
    pathnameRef.current = "/projects";
    searchRef.current = "";
  });

  it("no longer lists Credit History in the sidebar", () => {
    renderMenu();

    expect(screen.queryByRole("link", { name: /history/i })).toBeNull();
  });

  // New task is the sidebar header's action (`SidebarNewTaskButton`).
  it("has no New task row, and no separator under one", () => {
    const { container } = renderMenu();

    expect(screen.queryByRole("link", { name: /newTask/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /newTask/i })).toBeNull();
    expect(container.querySelector('li[aria-hidden="true"]')).toBeNull();
  });

  it("leaves Search to the app header", () => {
    renderMenu();

    expect(screen.queryByRole("button", { name: /search/i })).toBeNull();
  });

  it("keeps product destinations when the member has no assigned seat", () => {
    renderMenu(false);

    expect(
      screen.getByRole("link", { name: /taskManager/i }),
    ).toBeInTheDocument();
  });

  // The phone sheet has no Calendar filters and its rail icon opens no page,
  // so these rows are the way in there.
  it("shows the Calendar page and its connections on the phone sheet", () => {
    pathnameRef.current = "/calendar";
    renderMenu();

    expect(screen.getByRole("link", { name: "calendarPage" })).toHaveAttribute(
      "href",
      "/calendar",
    );
    expect(
      screen.getByRole("link", { name: "calendarConnections" }),
    ).toHaveAttribute("href", "/calendar/connections");
  });

  it("shows Schedules to everyone", () => {
    renderMenu();

    expect(screen.getByRole("link", { name: /schedules/i })).toHaveAttribute(
      "href",
      "/schedules",
    );
  });

  it("shows Files in Records on mobile", () => {
    pathnameRef.current = "/contacts";
    renderMenu(true, true);

    expect(screen.getByRole("link", { name: "drive" })).toHaveAttribute(
      "href",
      "/drive",
    );
  });

  it("orders the Work destinations", () => {
    const { container } = renderMenu(true);
    const menuLabels = Array.from(container.querySelectorAll("button, a")).map(
      (element) => element.textContent ?? "",
    );

    const primaryOrder = [
      "taskManager",
      "schedules",
      "agentsNav",
      "sokoBotNav",
      "connections",
    ];
    const positions = primaryOrder.map((label) =>
      menuLabels.findIndex((text) => text.includes(label)),
    );

    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("shows Social by default", () => {
    pathnameRef.current = "/studio";
    renderMenu();
    expect(screen.getByRole("link", { name: /social/i })).toBeInTheDocument();
  });

  it("names the Social destination Social posts", () => {
    pathnameRef.current = "/studio";
    renderMenu();

    expect(screen.getByRole("link", { name: "social" })).toHaveAttribute(
      "href",
      "/social",
    );
  });

  it("shows public Social scoped like the rows above it", () => {
    pathnameRef.current = "/studio";
    searchRef.current = "projectId=project-1";
    renderMenu(true, true);
    pathnameRef.current = "/projects";
    searchRef.current = "";

    // `hrefFor` carries the reader's project across, the way Tasks and the
    // studio do, so switching project does not drop them back to no scope.
    expect(screen.getByRole("link", { name: /social/i })).toHaveAttribute(
      "href",
      "/social?projectId=project-1",
    );
  });

  it("shows Ads by default, scoped to the reader's project", () => {
    pathnameRef.current = "/studio";
    searchRef.current = "projectId=project-1";
    renderMenu(true, true);
    pathnameRef.current = "/projects";
    searchRef.current = "";

    expect(screen.getByRole("link", { name: /ads/i })).toHaveAttribute(
      "href",
      "/ads?projectId=project-1",
    );
  });

  it("puts each destination's icon in the shared row slot", () => {
    render(
      <TestQueryProvider>
        <MenuItems />
      </TestQueryProvider>,
    );
    const link = screen.getByRole("link", { name: "sokoBotNav" });
    // The icon rides the shared 24px slot, so a nav mark sits on the same
    // axis a room's mark does — and the label after it on the same column.
    const slot = link.querySelector('[data-slot="sidebar-row-slot"]');
    expect(slot?.querySelector("svg")).not.toBeNull();
    expect(slot?.nextElementSibling).toHaveTextContent("sokoBotNav");
  });
});

function destinationsUnder(label: string) {
  const group = screen.getByRole("navigation", { name: label });
  return within(group)
    .getAllByRole("link")
    .map((link) => link.textContent);
}

function dividedSectionsUnder(label: string) {
  const nav = screen.getByRole("navigation", { name: label });
  const content = nav.querySelector('[data-slot="sidebar-group-content"]');
  if (!content) throw new Error(`Missing sidebar group content for ${label}`);

  return Array.from(content.children).map((child) => {
    const slot = child.getAttribute("data-slot");
    if (slot === "sidebar-separator") return "divider";
    if (slot === "sidebar-menu") {
      return within(child as HTMLElement)
        .getAllByRole("link")
        .map((link) => link.textContent);
    }
    return slot ?? child.tagName.toLowerCase();
  });
}

function subGroupsUnder(label: string) {
  const nav = screen.getByRole("navigation", { name: label });
  const headings = within(nav).getAllByRole("heading");
  expect(within(nav).getAllByRole("list")).toHaveLength(headings.length);

  return headings.map((heading) => {
    const name = heading.textContent ?? "";
    const list = within(nav).getByRole("list", { name });
    return [
      name,
      within(list)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ];
  });
}

describe("MenuItems groups", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/projects";
    searchRef.current = "";
  });

  it("lists destinations in each section's named navigation landmark", () => {
    const { unmount } = renderMenu(true, false);

    expect(dividedSectionsUnder("groups.work")).toEqual([
      ["taskManager", "schedules"],
      "divider",
      ["agentsNav", "sokoBotNav"],
      "divider",
      ["connections"],
    ]);
    unmount();
    pathnameRef.current = "/drive";
    const records = renderMenu(true, false);
    expect(destinationsUnder("groups.records")).toEqual([
      "drive",
      "tables",
      "contacts",
    ]);
    records.unmount();
    pathnameRef.current = "/company/team";
    const company = renderMenu(true, false, false, true);
    expect(destinationsUnder("groups.company")).toEqual([
      "companyOverview",
      "companyTeam",
      "companyProfile",
      "companyHolidays",
      "companyDataRooms",
      "companyFundraising",
    ]);
    company.unmount();
    // A member keeps the rows that are theirs; Fundraising and Profile are the owner's.
    const member = renderMenu(true, false);
    expect(destinationsUnder("groups.company")).toEqual([
      "companyOverview",
      "companyTeam",
      "companyHolidays",
      "companyDataRooms",
    ]);
    member.unmount();
    pathnameRef.current = "/seo/audit";
    renderMenu(true, false);
    expect(subGroupsUnder("groups.marketing")).toEqual([
      ["subGroups.create", ["contentStudio", "tiktokStudio"]],
      ["subGroups.publish", ["social", "ads"]],
      ["subGroups.research", ["seo", "competitors"]],
    ]);
  });

  // The rail icon opens Calendar and the column's "Manage" opens the
  // connections, so the desktop column starts with the page's own filters.
  it.each(["/calendar", "/calendar/connections"])(
    "starts the desktop Calendar column with its filters, not nav rows, on %s",
    (path) => {
      pathnameRef.current = path;
      renderMenu(true, false);

      const nav = screen.getByRole("navigation", { name: "groups.calendar" });
      expect(within(nav).queryAllByRole("link")).toEqual([]);
      expect(
        within(nav).getByTestId("calendar-sidebar-slot"),
      ).toBeInTheDocument();
    },
  );

  it.each([false, true])(
    "names the Company landmark without a title row (mobile: %s)",
    (isMobile) => {
      pathnameRef.current = "/company/holidays";
      renderMenu(true, isMobile, false, true);

      const nav = screen.getByRole("navigation", { name: "groups.company" });
      expect(screen.queryByText("groups.company")).toBeNull();
      expect(within(nav).getAllByRole("link")[0]).toHaveTextContent(
        "companyOverview",
      );
    },
  );

  // Soko Bot is current on its own page only; the team's Agents page has its
  // own row, and so does a shared bot's console (/soko-bots redirects there).
  it.each([
    ["/personal-assistant", ""],
    ["/personal-assistant/bot-1", ""],
  ])("keeps the Soko Bot row current on %s?%s", (path, search) => {
    pathnameRef.current = path;
    searchRef.current = search;
    renderMenu(true, false);
    expect(screen.getByRole("link", { name: "sokoBotNav" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "agentsNav" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it.each([
    ["/soko-bots", ""],
    ["/soko-bots/bot-1", ""],
    ["/agents", ""],
    ["/agents", "section=bots"],
    ["/agents/soko-bots/bot-1", ""],
    ["/agents/coworkers/c-1", ""],
  ])("keeps the Agents row current on %s?%s", (path, search) => {
    pathnameRef.current = path;
    searchRef.current = search;
    renderMenu(true, false);
    expect(screen.getByRole("link", { name: "agentsNav" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(
      screen.getByRole("link", { name: "sokoBotNav" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("leaves the Soko Bot row alone on other pages", () => {
    pathnameRef.current = "/tasks";
    renderMenu(true, false);
    expect(
      screen.getByRole("link", { name: "sokoBotNav" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("marks Connections current under Agents", () => {
    pathnameRef.current = "/connections";
    renderMenu(true, false);
    expect(screen.getByRole("link", { name: "connections" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("leaves the Omi Beta row hidden by default and shows it only when omiBetaEnabled is true", () => {
    const { unmount } = renderMenu(true, false, false, false, false);
    expect(screen.queryByRole("link", { name: /omi/i })).toBeNull();
    unmount();

    renderMenu(true, false, false, false, true);
    const omiLink = screen.getByRole("link", { name: /omi.*beta/i });
    expect(omiLink).toHaveAttribute("href", "/omi");
  });

  // Closed by default (ADR 0098): only Core's availability shows the row.
  const mailbox = (id: string, displayName: string) => ({
    id,
    displayName,
    address: `${displayName.toLowerCase()}@mail.test`,
    unreadThreadCount: 0,
  });
  const support = mailbox("mb-1", "Support");
  const sales = mailbox("mb-2", "Sales");

  it.each([
    ["one", false, [support]],
    ["one", true, [support]],
    ["several", false, [support, sales]],
    ["several", true, [support, sales]],
  ])("lists %s openable Mailbox by name (phone: %s)", (_, phone, list) => {
    pathnameRef.current = "/mailboxes";
    renderMenu(true, phone, false, false, false, list);

    const nav = screen.getByRole("navigation", { name: "groups.mailboxes" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual(
      list.map(({ id, displayName, address }) => [
        `${displayName}, ${address}`,
        `/mailboxes/${id}`,
      ]),
    );
    expect(nav.querySelector("[aria-current]")).toBeNull();
  });

  // The phone's rail icon opens no page, so managers get a row to the overview.
  it.each([
    ["none", []],
    ["one", [support]],
  ])("leads a phone manager who can open %s to the overview", (_, list) => {
    pathnameRef.current = "/mailboxes";
    renderMenu(true, true, false, false, false, list, true);

    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/mailboxes",
      ...list.map(({ id }) => `/mailboxes/${id}`),
    ]);
    expect(links[0]).toHaveTextContent("allMailboxes");
    expect(links[0]).toHaveAttribute("aria-current", "page");
  });

  it("does not mark the overview current on a Mailbox's own pages", () => {
    pathnameRef.current = "/mailboxes/mb-9/members";
    renderMenu(true, true, false, false, false, [], true);

    expect(screen.getByRole("link")).not.toHaveAttribute("aria-current");
  });

  it("counts a Mailbox's unread threads on its row, in words too", () => {
    pathnameRef.current = "/mailboxes";
    renderMenu(true, false, false, false, false, [
      { ...support, unreadThreadCount: 120 },
      { ...sales, unreadThreadCount: 3 },
    ]);
    const [first, second] = screen.getAllByRole("link");
    expect(first).toHaveAccessibleName(
      /^Support ?, ?support@mail\.test ?, unreadMailThreadsCapped$/,
    );
    expect(first).toHaveTextContent("99+");
    expect(second).toHaveAccessibleName(
      /^Sales ?, ?sales@mail\.test ?, unreadMailThreads$/,
    );
    expect(second).toHaveTextContent("3");
  });

  it.each(["", "Team@Mail.test"])(
    "shows the address once for the display name %j",
    (displayName) => {
      pathnameRef.current = "/mailboxes";
      renderMenu(true, true, false, false, false, [
        { ...mailbox("mb-1", "Team"), displayName, address: "team@mail.test" },
      ]);

      const link = screen.getByRole("link");
      expect(link.textContent).toBe("team@mail.test");
      expect(within(link).getByTitle("team@mail.test")).toBeInTheDocument();
    },
  );

  it("lists only openable Mailboxes in a manager's desktop column", () => {
    pathnameRef.current = "/mailboxes";
    renderMenu(true, false, false, false, false, [support], true);

    expect(screen.getByRole("link")).toHaveAttribute("href", "/mailboxes/mb-1");
  });

  it.each(["/mailboxes/mb-2", "/mailboxes/mb-2/threads/t-1"])(
    "marks the open Mailbox current on %s",
    (path) => {
      pathnameRef.current = path;
      renderMenu(true, false, false, false, false, [support, sales]);

      expect(screen.getByRole("link", { name: /^Sales/ })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(
        screen.getByRole("link", { name: /^Support/ }),
      ).not.toHaveAttribute("aria-current");
    },
  );

  // The phone keeps Home on the Sokosumi icon in its top bar.
  it("groups the phone sheet the same way, without Home", () => {
    const { unmount } = renderMenu(true, true);

    expect(dividedSectionsUnder("groups.work")).toEqual([
      ["taskManager", "schedules"],
      "divider",
      ["agentsNav", "sokoBotNav"],
      "divider",
      ["connections"],
    ]);
    unmount();

    pathnameRef.current = "/studio";
    renderMenu(true, true);
    expect(subGroupsUnder("groups.marketing")).toEqual([
      ["subGroups.create", ["contentStudio", "tiktokStudio"]],
      ["subGroups.publish", ["social", "ads"]],
      ["subGroups.research", ["seo", "competitors"]],
    ]);
  });
});

describe("MenuItems newsletter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/projects";
    searchRef.current = "";
  });

  it("leaves Newsletter out of the Instant Nav shell by default", () => {
    pathnameRef.current = "/studio";
    render(
      <TestQueryProvider>
        <MenuItems />
      </TestQueryProvider>,
    );

    expect(screen.queryByRole("link", { name: "newsletter" })).toBeNull();
  });

  it("shows Newsletter when enabled, alongside Ads", () => {
    pathnameRef.current = "/studio";
    renderMenu(true, false, true);

    expect(screen.getByRole("link", { name: "newsletter" })).toHaveAttribute(
      "href",
      "/newsletter",
    );
    expect(screen.getByRole("link", { name: "ads" })).toBeInTheDocument();
  });

  it("carries the selected project to Newsletter", () => {
    pathnameRef.current = "/studio";
    searchRef.current = "projectId=project-1";
    renderMenu(true, true, true);

    expect(screen.getByRole("link", { name: "newsletter" })).toHaveAttribute(
      "href",
      "/newsletter?projectId=project-1",
    );
  });

  it("files Newsletter under Marketing Publish, between Social posts and Ads", () => {
    pathnameRef.current = "/studio";
    renderMenu(true, false, true);

    expect(subGroupsUnder("groups.marketing")).toEqual([
      ["subGroups.create", ["contentStudio", "tiktokStudio"]],
      ["subGroups.publish", ["social", "newsletter", "ads"]],
      ["subGroups.research", ["seo", "competitors"]],
    ]);
  });

  it.each([
    "/newsletter",
    "/newsletter/issues",
    "/newsletter/issues/issue-1",
    "/newsletter/subscribers",
    "/newsletter/signup-form",
    "/newsletter/settings",
  ])("marks Newsletter current on %s", (pathname) => {
    pathnameRef.current = pathname;
    renderMenu(true, false, true);

    expect(screen.getByRole("link", { name: "newsletter" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it.each(["/projects/project-1/newsletter", "/newsletter-archive"])(
    "does not mark Newsletter current on %s",
    (pathname) => {
      pathnameRef.current = pathname;
      renderMenu(true, false, true);

      expect(screen.queryByRole("link", { name: "newsletter" })).toBeNull();
    },
  );
});

describe("MenuItems current destination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sidebarIsMobile = false;
    pathnameRef.current = "/projects";
  });

  it("marks exactly the destination the reader is on", () => {
    pathnameRef.current = "/tasks";
    renderMenu();
    expect(markedHrefs()).toEqual(["/tasks"]);
  });

  it("marks the destination from one of its own pages too", () => {
    pathnameRef.current = "/tasks/task-1";
    renderMenu();
    expect(markedHrefs()).toEqual(["/tasks"]);
  });

  it.each([
    ["/company/holidays", "companyHolidays"],
    ["/company/fundraising", "companyFundraising"],
  ])("highlights only the current Company row on %s", (path, label) => {
    pathnameRef.current = path;
    renderMenu(true, false, false, true);

    expect(markedHrefs()).toEqual([path]);
    expect(
      screen
        .getAllByRole("link")
        .filter((link) => link.dataset.active === "true"),
    ).toEqual([screen.getByRole("link", { name: label })]);
  });

  // A route no destination owns has nothing open.
  it("marks nothing on a route no nav item owns", () => {
    pathnameRef.current = "/account";
    renderMenu(true, false);
    expect(markedHrefs()).toEqual([]);
  });
});

// A count alone would pass with the mark on the wrong row, which is the one
// way this can fail without looking broken.
function markedHrefs() {
  return [...document.querySelectorAll('a[aria-current="page"]')].map((link) =>
    link.getAttribute("href"),
  );
}

describe("MenuItems during a navigation", () => {
  it("marks the row a click is heading for, then the page on screen again", async () => {
    pathnameRef.current = "/tasks";
    searchRef.current = "";
    sidebarIsMobile = false;
    render(
      <NavigationProgress>
        <TestQueryProvider>
          <OrganizationSeatContext value>
            <MenuItems />
          </OrganizationSeatContext>
        </TestQueryProvider>
      </NavigationProgress>,
    );
    expect(markedHrefs()).toEqual(["/tasks"]);

    const arrive = await startNavigation("/schedules");
    try {
      expect(markedHrefs()).toEqual(["/schedules"]);
    } finally {
      await arrive();
    }

    // The mocked pathname stays on Tasks, as after a navigation that failed.
    expect(markedHrefs()).toEqual(["/tasks"]);
  });
});

describe("MenuItems project scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/tasks";
    searchRef.current = "";
  });

  it("leaves the workspace project list to the project picker", () => {
    pathnameRef.current = "/projects";
    renderMenu(true, false);

    expect(screen.queryByRole("link", { name: "projects" })).toBeNull();
    expect(markedHrefs()).toEqual([]);
  });

  it("leaves the selected project's Overview to the project picker", () => {
    searchRef.current = "projectId=p-1";
    renderMenu(true, false);

    expect(screen.queryByRole("link", { name: "overview" })).toBeNull();
    expect(
      screen
        .getAllByRole("link")
        .some((link) => link.getAttribute("href") === "/projects/p-1"),
    ).toBe(false);
  });

  it("keeps plain destination links in the workspace view", () => {
    for (const [name, href, pathname = "/tasks"] of [
      ["taskManager", "/tasks"],
      ["schedules", "/schedules"],
      ["ads", "/ads", "/studio"],
      ["seo", "/seo", "/studio"],
      ["contacts", "/contacts", "/contacts"],
      ["contentStudio", "/studio", "/studio"],
      ["drive", "/drive", "/drive"],
    ]) {
      pathnameRef.current = pathname;
      const { unmount } = renderMenu(true, false);
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
      unmount();
    }
  });

  it("carries the selected project to scoped destinations", () => {
    searchRef.current = "projectId=p-1";
    for (const [name, href, pathname = "/tasks"] of [
      ["taskManager", "/tasks?projectId=p-1"],
      ["schedules", "/schedules?projectId=p-1"],
      // Contacts belong to the workspace, not a project.
      ["contacts", "/contacts", "/contacts"],
      ["contentStudio", "/studio?projectId=p-1", "/studio"],
      ["drive", "/drive?view=tasks&projectId=p-1", "/drive"],
    ]) {
      pathnameRef.current = pathname;
      const { unmount } = renderMenu(true, false);
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
      unmount();
    }
    pathnameRef.current = "/tasks";
    renderMenu(true, false);
    expect(screen.getByRole("link", { name: "sokoBotNav" })).toHaveAttribute(
      "href",
      "/personal-assistant",
    );
  });

  it("keeps the project when navigating from its overview", () => {
    pathnameRef.current = "/projects/p-1";
    renderMenu(true, false);

    expect(screen.getByRole("link", { name: "taskManager" })).toHaveAttribute(
      "href",
      "/tasks?projectId=p-1",
    );
  });
});

describe("MenuItems prefetch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/projects";
    searchRef.current = "";
    vi.useFakeTimers();
    return () => {
      vi.useRealTimers();
    };
  });

  function restOn(name: RegExp) {
    fireEvent.pointerEnter(screen.getByRole("link", { name }), {
      pointerType: "mouse",
    });
    vi.advanceTimersByTime(HOVER_DWELL_MS);
  }

  // Tasks reads are private-cached, so its prefetch carries the page.
  it("loads the Tasks page content on a resting hover", () => {
    renderMenu(true, false);

    restOn(/taskManager/);

    expect(routerPrefetchMock).toHaveBeenCalledExactlyOnceWith(
      "/tasks",
      expect.objectContaining({ kind: "full" }),
    );
  });

  // These pages' reads are private-cached too.
  it.each([
    ["schedules", "/schedules"],
    ["ads", "/ads"],
    ["seo", "/seo"],
    ["social", "/social"],
    ["contentStudio", "/studio"],
  ])("loads the %s page content on a resting hover", (label, href) => {
    if (["ads", "seo", "social"].includes(label))
      pathnameRef.current = "/studio";
    if (label === "contentStudio") pathnameRef.current = "/social";
    renderMenu(true, false);

    restOn(new RegExp(`^${label}$`));

    expect(routerPrefetchMock).toHaveBeenCalledExactlyOnceWith(
      href,
      expect.objectContaining({ kind: "full" }),
    );
  });

  // A page whose reads are not cached would render on the server for nothing.
  it("loads only the shell for a page without cached reads", () => {
    pathnameRef.current = "/drive";
    renderMenu(true, false);

    restOn(/^contacts$/);

    expect(routerPrefetchMock).toHaveBeenCalledExactlyOnceWith("/contacts");
  });

  // The page on screen would render on the server again for nothing.
  it("loads only the shell for the Tasks page already on screen", () => {
    pathnameRef.current = "/tasks";
    renderMenu(true, false);

    restOn(/taskManager/);

    expect(routerPrefetchMock).toHaveBeenCalledExactlyOnceWith("/tasks");
  });

  // The cursor's path predicts the click, so the page is ready before the
  // pointer arrives.
  it("loads the Tasks page content when the reader heads for it", async () => {
    renderMenu(true, false);

    await act(async () =>
      approachElement(screen.getByRole("link", { name: /taskManager/ })),
    );

    expect(routerPrefetchMock).toHaveBeenCalledExactlyOnceWith(
      "/tasks",
      expect.objectContaining({ kind: "full" }),
    );
  });

  // Back to the list from a task is the common way to reach it.
  it("loads the Tasks page content from a task detail page", () => {
    pathnameRef.current = "/tasks/task-1";
    renderMenu(true, false);

    restOn(/taskManager/);

    expect(routerPrefetchMock).toHaveBeenCalledExactlyOnceWith(
      "/tasks",
      expect.objectContaining({ kind: "full" }),
    );
  });
});
