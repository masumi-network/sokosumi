import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  TASKS_RETURN_PATH_SESSION_KEY,
  TASKS_RETURN_TASK_SESSION_KEY,
} from "@/app/tasks/components/task-navigation";

let mockPathname = "/";
let mockSearchParams = new URLSearchParams();
const routerReplaceMock = vi.fn();
const routerBackMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({
    push: vi.fn(),
    replace: routerReplaceMock,
    back: routerBackMock,
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { name: string }) =>
    values ? `${key} ${values.name}` : key,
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

vi.mock(
  "@/app/components/workspace-switcher/workspace-switcher-menu.client",
  () => ({
    default: ({ placement }: { placement: string }) => (
      <button type="button">switcher {placement}</button>
    ),
  }),
);

import { MarkAgentUnavailable } from "@/app/components/unavailable-agent.client";
import { HeaderLeadingControl } from "./header-leading-control.client";

describe("HeaderLeadingControl", () => {
  beforeEach(() => {
    mockPathname = "/";
    mockSearchParams = new URLSearchParams();
    window.sessionStorage.clear();
    routerReplaceMock.mockClear();
    routerBackMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubHistory(...paths: string[]) {
    const entries = paths.map((path, index) => ({
      key: `k${index}`,
      url: `${window.location.origin}${path}`,
      sameDocument: true,
    }));
    vi.stubGlobal("navigation", {
      currentEntry: entries.at(-1),
      entries: () => entries,
    });
  }

  it("keeps the newsletter project when returning from an issue", () => {
    mockPathname = "/newsletter/issues/issue-1";
    mockSearchParams = new URLSearchParams(
      "projectId=project%2Fone&draftedBySokoBot=true",
    );
    render(<HeaderLeadingControl />);
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/newsletter/issues?projectId=project%2Fone",
    );
  });

  it.each(["/", "/chat", "/tasks", "/chat/rooms", "/projects", "/you"])(
    "shows the workspace switcher and no Back on the tab %s",
    (pathname) => {
      mockPathname = pathname;
      // A leftover query leaves a tab a tab.
      mockSearchParams = new URLSearchParams("dm=new");
      render(<HeaderLeadingControl />);
      expect(
        screen.getByRole("button", { name: "switcher topBar" }),
      ).toBeVisible();
      expect(screen.queryByRole("link")).toBeNull();
    },
  );

  it("shows back to chats on room", () => {
    mockPathname = "/chat/rooms/r1";
    render(<HeaderLeadingControl />);
    const back = screen.getByRole("link", { name: "backToChats" });
    expect(back).toHaveAttribute("href", "/chat/rooms");
  });

  describe("room back, against the tab's history", () => {
    // A pushed list would leave the room behind it: swipe back reopened it.
    it("pops back to the chat list the room was opened from", () => {
      mockPathname = "/chat/rooms/r1";
      stubHistory("/", "/chat/rooms", "/chat/rooms/r1");
      render(<HeaderLeadingControl />);

      fireEvent.click(screen.getByRole("link", { name: "backToChats" }));

      expect(routerBackMock).toHaveBeenCalledOnce();
      expect(routerReplaceMock).not.toHaveBeenCalled();
    });

    it("swaps a room opened from a notification for the chat list", () => {
      mockPathname = "/chat/rooms/r1";
      stubHistory("/chat/rooms/r1");
      render(<HeaderLeadingControl />);

      fireEvent.click(screen.getByRole("link", { name: "backToChats" }));

      expect(routerReplaceMock).toHaveBeenCalledWith("/chat/rooms");
      expect(routerBackMock).not.toHaveBeenCalled();
    });
  });

  it("shows back to You on account (not sidebar trigger)", () => {
    mockPathname = "/account";
    render(<HeaderLeadingControl />);
    const back = screen.getByRole("link", { name: "backToYou" });
    expect(back).toHaveAttribute("href", "/you");
    expect(
      screen.queryByRole("button", { name: "sidebar-trigger" }),
    ).toBeNull();
  });

  it("shows back to You on billing", () => {
    mockPathname = "/billing";
    render(<HeaderLeadingControl />);
    const back = screen.getByRole("link", { name: "backToYou" });
    expect(back).toHaveAttribute("href", "/you");
  });

  it("shows back to the Developer menu on a developer section", () => {
    mockPathname = "/developer/api-keys";
    render(<HeaderLeadingControl />);
    const back = screen.getByRole("link");
    expect(back).toHaveAttribute("href", "/you/developer");
  });

  // Opened from anywhere, with any query: Back is one level up.
  it.each([
    ["/contacts", "contact=c1"],
    ["/history", ""],
    ["/agents", ""],
    ["/social", "projectId=p1&tab=accounts"],
    ["/personal-assistant", ""],
    ["/mailboxes/m1", ""],
  ])("shows a named back to Menu on %s?%s", (pathname, search) => {
    mockPathname = pathname;
    mockSearchParams = new URLSearchParams(search);
    render(<HeaderLeadingControl />);
    const back = screen.getByRole("link", { name: "backToYou" });
    expect(back).toHaveAttribute("href", "/you");
    expect(back).toHaveTextContent("you");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    ["/chat/rooms/r1", "backToChats", "chats"],
    ["/notifications", "goHome", "home"],
    ["/tasks/t1", "backTo tasks", "tasks"],
    ["/projects/p1", "backTo projects", "projects"],
    // The project's name is already the title of each of its tabs.
    ["/projects/p1/memory", "backTo overview", "overview"],
    ["/projects/p1/design-md/edit", "backTo design", "design"],
    ["/drive/files/f1", "backTo drive", "drive"],
    ["/schedules/s1", "backTo schedules", "schedules"],
    ["/newsletter/issues/i1", "backTo newsletter", "newsletter"],
    ["/tasks/archived/t1", "backTo title", "title"],
    ["/admin/users", "backTo admin", "admin"],
    ["/account/design-md/edit", "backTo account", "account"],
    ["/organizations/o1/design-md/edit", "backTo organization", "organization"],
    ["/developer/api-keys", "backTo developer", "developer"],
    ["/company", "backTo groups.company", "groups.company"],
    ["/company/team", "backTo groups.company", "groups.company"],
    ["/company/data-rooms/r1", "backTo companyDataRooms", "companyDataRooms"],
    ["/developer/coworkers/c1", "backTo coworkers", "coworkers"],
    // Records and admin sections have no name here.
    ["/tasks/t1/edit", "back", "back"],
    ["/admin/users/u1", "back", "back"],
  ])("names the parent of %s: %s", (pathname, name, text) => {
    mockPathname = pathname;
    render(<HeaderLeadingControl />);
    expect(screen.getByRole("link")).toHaveAccessibleName(name);
    expect(screen.getByRole("link")).toHaveTextContent(new RegExp(`^${text}$`));
  });

  it("returns from an agent's job to that agent", () => {
    mockPathname = "/agents/a1/jobs/j1";
    render(<HeaderLeadingControl />);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/agents/a1");
  });

  it("returns from an unavailable agent's job to the catalog", () => {
    mockPathname = "/agents/a1/jobs/j1";
    const { unmount } = render(
      <>
        <HeaderLeadingControl />
        <MarkAgentUnavailable agentId="a1" />
      </>,
    );
    expect(screen.getByRole("link")).toHaveAttribute("href", "/agents");
    expect(screen.getByRole("link")).toHaveAccessibleName("backTo agentsNav");
    // Leaving the jobs layout clears the mark for the next visit.
    unmount();
    render(<HeaderLeadingControl />);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/agents/a1");
  });

  it("shows back to list root on nested tasks", () => {
    mockPathname = "/tasks/t1";
    render(<HeaderLeadingControl />);
    const back = screen.getByRole("link");
    expect(back).toHaveAttribute("href", "/tasks");
  });

  it("shows back to You on You submenu stacks", () => {
    for (const path of [
      "/you/company",
      "/you/developer",
      "/you/help",
      "/you/legal",
    ]) {
      mockPathname = path;
      const { unmount } = render(<HeaderLeadingControl />);
      const back = screen.getByRole("link", { name: "backToYou" });
      expect(back).toHaveAttribute("href", "/you");
      unmount();
    }
  });

  it("restores stored tasks view and filters on nested tasks back", async () => {
    window.sessionStorage.setItem(
      TASKS_RETURN_PATH_SESSION_KEY,
      "/tasks?view=list&status=todo",
    );
    mockPathname = "/tasks/t1";
    render(<HeaderLeadingControl />);

    await waitFor(() => {
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "/tasks?view=list&status=todo",
      );
    });
  });

  it("re-reads stored return path after list→detail without remounting header", async () => {
    // Header chrome stays mounted across navigations. Mount on the list first
    // (empty storage → /tasks), then store filters and move to detail.
    mockPathname = "/tasks";
    const { rerender } = render(<HeaderLeadingControl />);

    window.sessionStorage.setItem(
      TASKS_RETURN_PATH_SESSION_KEY,
      "/tasks?view=list&status=todo",
    );
    mockPathname = "/tasks/t1";
    rerender(<HeaderLeadingControl />);

    await waitFor(() => {
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "/tasks?view=list&status=todo",
      );
    });

    fireEvent.click(screen.getByRole("link"));
    expect(routerReplaceMock).toHaveBeenCalledWith(
      "/tasks?view=list&status=todo",
    );
  });

  describe("a task's Back, against the tab's history", () => {
    const CALENDAR = "/calendar?view=agenda";

    it("pops back to the Calendar view the task was opened from", async () => {
      mockPathname = "/tasks/task-a";
      stubHistory(CALENDAR, "/tasks/task-a");
      render(<HeaderLeadingControl />);

      const back = screen.getByRole("link");
      await waitFor(() => expect(back).toHaveAttribute("href", CALENDAR));
      expect(back).toHaveAccessibleName("backTo calendarPage");
      fireEvent.click(back);
      expect(routerBackMock).toHaveBeenCalledOnce();
      expect(routerReplaceMock).not.toHaveBeenCalled();
    });

    it.each([
      ["reopened later", "/tasks/task-a", [CALENDAR, "/tasks/task-a", "/chat"]],
      ["not on its own page", "/tasks/archived", [CALENDAR]],
    ])("goes to the board from a task %s", (_, pathname, earlier) => {
      // A Calendar stored for the task is for the wider screens' button.
      window.sessionStorage.setItem(TASKS_RETURN_PATH_SESSION_KEY, CALENDAR);
      window.sessionStorage.setItem(TASKS_RETURN_TASK_SESSION_KEY, pathname);
      mockPathname = pathname;
      stubHistory(...earlier, pathname);
      render(<HeaderLeadingControl />);

      const back = screen.getByRole("link");
      expect(back).toHaveAttribute("href", "/tasks");
      fireEvent.click(back);
      expect(routerReplaceMock).toHaveBeenCalledWith("/tasks");
    });
  });
});
