import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getProjectWorkspaceLabels,
  ProjectWorkspaceShell,
} from "@/app/projects/components/project-workspace-shell";
import { PROJECTS_WORKSPACE_SHELL_CLASS } from "@/app/projects/constants";
import messages from "@/messages/en.json";

/**
 * A project page laid out like every page the sidebar opens: the page header
 * with the name, actions and tabs, then the Properties line and the content.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/projects/p1/memory",
}));

const { listSharedMock, activeOrganizationMock } = vi.hoisted(() => ({
  listSharedMock: vi.fn(),
  activeOrganizationMock: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/services/soko-bot.service", () => ({
  sokoBotService: { listShared: listSharedMock },
}));
vi.mock("@/lib/services/user.service", () => ({
  userService: { getActiveOrganizationId: activeOrganizationMock },
}));

const LABELS = {
  ariaLabel: "Project sections",
  design: "Design",
  memory: "Memory",
  overview: "Overview",
  properties: {
    title: "Properties",
    identifier: "Identifier",
    website: "Website",
    updated: "Updated",
    created: "Created",
  },
};

function renderShell(labels: typeof LABELS & { bots?: string } = LABELS) {
  return render(
    <ProjectWorkspaceShell
      createdAt="Yesterday"
      identifier="SOK"
      labels={labels}
      projectId="p1"
      projectName="Example project"
      updatedAt="Today"
      websiteUrl="https://example.com"
    >
      <p>area content</p>
    </ProjectWorkspaceShell>,
  );
}

function tabLinks() {
  const nav = screen.getByRole("navigation", { name: "Project sections" });
  return within(nav).getAllByRole("link");
}

describe("the project detail layout", () => {
  it("fills the page's width, with no card and no rail", () => {
    const { container } = renderShell();

    const shell = container.firstElementChild as HTMLElement;
    expect(shell).toHaveClass(...PROJECTS_WORKSPACE_SHELL_CLASS.split(" "));
    // The tabs' own switch in the header is the only grey ground.
    const cards = [...container.querySelectorAll(".bg-card-background")];
    expect(cards.filter((card) => !card.closest("header"))).toEqual([]);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("holds the name, the actions and the tabs in the page header", () => {
    render(
      <ProjectWorkspaceShell
        actions={<button type="button">Pin</button>}
        createdAt="Yesterday"
        labels={LABELS}
        projectId="p1"
        projectName="Example project"
        updatedAt="Today"
      >
        <p>area content</p>
      </ProjectWorkspaceShell>,
    );

    const heading = screen.getByRole("heading", { level: 1 });
    // A long name truncates; its title keeps it readable.
    expect(within(heading).getByText("Example project")).toHaveAttribute(
      "title",
      "Example project",
    );
    const header = heading.closest("header") as HTMLElement;
    expect(header).toContainElement(
      screen.getByRole("button", { name: "Pin" }),
    );
    expect(header).toContainElement(
      screen.getByRole("navigation", { name: "Project sections" }),
    );
    expect(header).not.toContainElement(screen.getByText("area content"));
  });

  it("shows the Properties as one line under the header", () => {
    renderShell();

    const line = screen.getByLabelText("Properties");
    expect(line.tagName).toBe("DL");
    expect(within(line).getByText("SOK")).toBeInTheDocument();
    expect(
      within(line).getByRole("link", { name: /example\.com/ }),
    ).toBeInTheDocument();
    expect(within(line).getByText("Updated")).toBeInTheDocument();
    expect(within(line).getByText("Today")).toBeInTheDocument();
    // One row, dot-separated, like the mock.
    expect(line.classList).toContain("whitespace-nowrap");
    expect(line.className).toContain("before:content-['·']");
  });

  it("shows the dates without the time, which their titles hold", () => {
    render(
      <ProjectWorkspaceShell
        createdAt="Nov 21, 11:56 PM"
        createdOn="Nov 21"
        labels={LABELS}
        projectId="p1"
        projectName="Example project"
        updatedAt="Nov 22, 9:00 AM"
        updatedOn="Nov 22"
      >
        <p>area content</p>
      </ProjectWorkspaceShell>,
    );

    const line = screen.getByLabelText("Properties");
    expect(within(line).getByText("Nov 22")).toHaveAttribute(
      "title",
      "Nov 22, 9:00 AM",
    );
    expect(within(line).getByText("Nov 21")).toHaveAttribute(
      "title",
      "Nov 21, 11:56 PM",
    );
  });

  it("orders name, tabs, Properties, content and panels", () => {
    render(
      <ProjectWorkspaceShell
        createdAt="Yesterday"
        labels={LABELS}
        projectId="p1"
        projectName="Example project"
        updatedAt="Today"
        panels={<p>panels</p>}
      >
        <p>area content</p>
      </ProjectWorkspaceShell>,
    );

    const order = [
      screen.getByRole("heading", { level: 1 }),
      screen.getByRole("navigation", { name: "Project sections" }),
      screen.getByLabelText("Properties"),
      screen.getByText("area content"),
      screen.getByText("panels"),
    ];
    for (const [index, node] of order.slice(1).entries()) {
      expect(
        order[index].compareDocumentPosition(node) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it.each([{ find: true }, { find: false }])(
    "offers Find on this page only where the page asks for it: $find",
    ({ find }) => {
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <ProjectWorkspaceShell
            createdAt="Yesterday"
            find={find}
            labels={LABELS}
            projectId="p1"
            projectName="Example project"
            updatedAt="Today"
          >
            <p>area content</p>
          </ProjectWorkspaceShell>
        </NextIntlClientProvider>,
      );

      expect(screen.queryAllByRole("searchbox")).toHaveLength(find ? 1 : 0);
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    },
  );

  it("marks the current tab", () => {
    renderShell();

    expect(screen.getByRole("link", { name: "Memory" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("navigates the three views a project actually has, and nothing else", () => {
    renderShell();

    // The studio, the calendar and Social are top-level destinations now: none
    // of them is an area *of* a project, so none of them is a tab here.
    expect(
      tabLinks().map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Overview", "/projects/p1"],
      ["Design", "/projects/p1/design-md"],
      ["Memory", "/projects/p1/memory"],
    ]);
    expect(screen.queryByRole("link", { name: "Social" })).toBeNull();
  });

  it("adds the Bots tab when the labels carry one", () => {
    renderShell({ ...LABELS, bots: "Bots" });

    expect(tabLinks().at(-1)?.getAttribute("href")).toBe("/projects/p1/bots");
  });
});

describe("getProjectWorkspaceLabels", () => {
  beforeEach(() => {
    listSharedMock.mockResolvedValue(null);
    activeOrganizationMock.mockResolvedValue(null);
  });

  it("has no Newsletter tab: Newsletter is its own section", async () => {
    listSharedMock.mockResolvedValue([]);
    activeOrganizationMock.mockResolvedValue("org-1");
    renderShell(await getProjectWorkspaceLabels());

    expect(
      screen.queryByRole("link", { name: /newsletter/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href")),
    ).not.toContain("/projects/p1/newsletter");
  });

  it("offers the Bots tab when Core lists shared bots in an organization", async () => {
    listSharedMock.mockResolvedValue([]);
    activeOrganizationMock.mockResolvedValue("org-1");

    expect((await getProjectWorkspaceLabels()).bots).toBe("tabs.bots");
  });

  it("hides the Bots tab while Core sends no shared bots", async () => {
    listSharedMock.mockResolvedValue(null);
    activeOrganizationMock.mockResolvedValue("org-1");

    expect((await getProjectWorkspaceLabels()).bots).toBeUndefined();
  });

  it("hides the Bots tab when the shared-bot read fails", async () => {
    listSharedMock.mockRejectedValue(new Error("Core down"));
    activeOrganizationMock.mockResolvedValue("org-1");

    expect((await getProjectWorkspaceLabels()).bots).toBeUndefined();
  });

  it("hides the Bots tab in a personal workspace", async () => {
    listSharedMock.mockResolvedValue([]);
    activeOrganizationMock.mockResolvedValue(null);

    expect((await getProjectWorkspaceLabels()).bots).toBeUndefined();
  });
});
