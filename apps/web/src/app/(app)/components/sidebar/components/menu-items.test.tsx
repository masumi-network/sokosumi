vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null, isPending: false }),
}));

import { act, fireEvent, render, screen, within } from "@testing-library/react";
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

vi.mock("@/components/ui/sheet", () => ({
  SheetClose: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// The real module under the overrides, so `SidebarRowSlot` — the shared
// leading slot every row sits its mark in — is the one the app ships.
vi.mock("@/components/ui/sidebar", async () => ({
  ...(await vi.importActual<typeof import("@/components/ui/sidebar")>(
    "@/components/ui/sidebar",
  )),
  SidebarGroup: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarGroupContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarMenu: ({ children }: { children: React.ReactNode }) => (
    <ul>{children}</ul>
  ),
  SidebarMenuButton: ({
    children,
    onClick,
    asChild: _asChild,
    isActive: _isActive,
    ...props
  }: {
    children: React.ReactNode;
    onClick?: () => void;
    asChild?: boolean;
    isActive?: boolean;
  }) => (
    <button type="button" onClick={onClick} {...props}>
      {children}
    </button>
  ),
  // Props ride through, so the separator item keeps its own `<li>` markup.
  SidebarMenuItem: ({ children, ...props }: { children: React.ReactNode }) => (
    <li {...props}>{children}</li>
  ),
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

const switcher = vi.hoisted(() => ({
  organizationWorkspaces: [] as { id: string; name: string }[],
  openCreateWorkspace: vi.fn(),
  isBusy: false,
}));

vi.mock(
  "@/app/components/workspace-switcher/workspace-switcher.client",
  () => ({ useWorkspaceSwitcherState: () => switcher }),
);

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
  personalWorkspace = false,
) {
  sidebarIsMobile = isMobile;
  return render(
    <TestQueryProvider>
      <OrganizationSeatContext value={hasAssignedSeat}>
        <MenuItems
          newsletterEnabled={newsletterEnabled}
          companyManage={companyManage}
          personalWorkspace={personalWorkspace}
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

  it("shows the Calendar page and its connections to everyone, as their own group", () => {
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

    const primaryOrder = ["sokoBotNav", "taskManager", "schedules"];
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

/** The destinations a nav heading folds, in order, by its `aria-controls`. */
function destinationsUnder(heading: string) {
  const button = screen.getByRole("button", { name: heading });
  const group = document.getElementById(
    button.getAttribute("aria-controls") ?? "",
  );
  if (!group) return [];
  return within(group)
    .getAllByRole("link")
    .map((link) => link.textContent);
}

describe("MenuItems groups", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/projects";
    searchRef.current = "";
  });

  it("files each destination under its Agents, Records, Company or Marketing heading", () => {
    const { unmount } = renderMenu(true, false);

    expect(destinationsUnder("groups.work")).toEqual([
      "sokoBotNav",
      "agentsNav",
      "taskManager",
      "schedules",
      "connections",
    ]);
    unmount();
    pathnameRef.current = "/calendar";
    const calendar = renderMenu(true, false);
    expect(destinationsUnder("groups.calendar")).toEqual([
      "calendarPage",
      "calendarConnections",
    ]);
    calendar.unmount();
    pathnameRef.current = "/drive";
    const records = renderMenu(true, false);
    expect(destinationsUnder("groups.records")).toEqual([
      "contacts",
      "tables",
      "drive",
    ]);
    records.unmount();
    pathnameRef.current = "/company/team";
    const company = renderMenu(true, false, false, true);
    expect(destinationsUnder("groups.company")).toEqual([
      "companyOverview",
      "companyDataRooms",
      "companyTeam",
      "companyHolidays",
      "companyFundraising",
      "companyProfile",
    ]);
    company.unmount();
    // A member keeps the rows that are theirs; Fundraising and Profile are the owner's.
    const member = renderMenu(true, false);
    expect(destinationsUnder("groups.company")).toEqual([
      "companyOverview",
      "companyDataRooms",
      "companyTeam",
      "companyHolidays",
    ]);
    member.unmount();
    pathnameRef.current = "/seo/audit";
    renderMenu(true, false);
    expect(destinationsUnder("groups.marketing")).toEqual([
      "contentStudio",
      "tiktokStudio",
      "social",
      "seo",
      "ads",
      "competitors",
    ]);
  });

  it("marks Company rows organization-only in a personal workspace, with a way to create one", () => {
    switcher.organizationWorkspaces = [];
    pathnameRef.current = "/company";
    renderMenu(true, false, false, false, true);

    // The pill is styling; the name carries "organization only" in words.
    for (const label of [
      "companyOverview",
      "companyDataRooms",
      "companyTeam",
      "companyHolidays",
    ]) {
      expect(
        screen.getByRole("link", {
          name: new RegExp(`^${label}\\s*, orgOnlyLabel$`),
        }),
      ).toBeInTheDocument();
    }
    expect(screen.getByText("companyNote")).toBeInTheDocument();
    const create = screen.getByRole("button", {
      name: "companyCreateOrganization",
    });
    fireEvent.click(create);
    expect(switcher.openCreateWorkspace).toHaveBeenCalledWith(create);
  });

  it("leaves the choice to the switcher when the reader already has an organization", () => {
    switcher.organizationWorkspaces = [{ id: "org-1", name: "Acme" }];
    pathnameRef.current = "/company";
    renderMenu(true, false, false, false, true);

    expect(screen.getByText("companyNote")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "companyCreateOrganization" }),
    ).toBeNull();
  });

  it("shows no organization note in an organization workspace", () => {
    pathnameRef.current = "/company";
    renderMenu(true, false);

    expect(screen.queryByText("companyNote")).toBeNull();
    expect(destinationsUnder("groups.company")[0]).toBe("companyOverview");
  });

  it("shows only the active section heading", () => {
    renderMenu(true, false);

    const headings = screen
      .getAllByRole("button", { name: /^groups\./ })
      .map((button) => button.textContent);
    expect(headings).toEqual(["groups.work"]);
  });

  it("folds a group from its heading and opens it again", () => {
    pathnameRef.current = "/studio";
    renderMenu(true, false);
    const heading = screen.getByRole("button", { name: "groups.marketing" });
    expect(heading).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(heading);

    expect(heading).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "contentStudio" })).toBeNull();
    expect(screen.queryByRole("link", { name: "social" })).toBeNull();

    fireEvent.click(heading);

    expect(heading).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("link", { name: "contentStudio" }),
    ).toBeInTheDocument();
  });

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

  // The phone keeps Home on the Sokosumi icon in its top bar.
  it("groups the phone sheet the same way, without Home", () => {
    renderMenu(true, true);

    expect(destinationsUnder("groups.work")).toEqual([
      "sokoBotNav",
      "agentsNav",
      "taskManager",
      "schedules",
      "connections",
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

  it("files Newsletter under Marketing, after Social and Ads", () => {
    pathnameRef.current = "/studio";
    renderMenu(true, false, true);

    expect(destinationsUnder("groups.marketing")).toEqual([
      "contentStudio",
      "tiktokStudio",
      "social",
      "seo",
      "ads",
      "competitors",
      "newsletter",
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

    const arrive = await startNavigation("/calendar");
    try {
      expect(markedHrefs()).toEqual(["/calendar"]);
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
      ["calendarPage", "/calendar", "/calendar"],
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
      ["calendarPage", "/calendar?projectId=p-1", "/calendar"],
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
    ["calendarPage", "/calendar"],
    ["social", "/social"],
    ["contentStudio", "/studio"],
  ])("loads the %s page content on a resting hover", (label, href) => {
    if (["ads", "seo", "social"].includes(label))
      pathnameRef.current = "/studio";
    if (label === "contentStudio") pathnameRef.current = "/social";
    // The Calendar rows show in their own group; from the connections page the Calendar row is another page.
    if (label === "calendarPage") pathnameRef.current = "/calendar/connections";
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
