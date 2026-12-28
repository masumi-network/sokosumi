import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InlineCreateProjectModal } from "@/app/projects/components/inline-create-project-modal";
import { SidebarProvider } from "@/components/ui/sidebar";

type CreateModalProps = ComponentProps<typeof InlineCreateProjectModal>;

const mocks = vi.hoisted(() => ({
  pathname: "/tasks",
  search: "",
  isMobile: false,
  push: vi.fn(),
  fetch: vi.fn(),
  loadActivity: vi.fn(),
  modal: { current: null as CreateModalProps | null },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(mocks.search),
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/hooks/use-mobile", () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobile: () => mocks.isMobile,
}));
vi.mock("@/lib/utils/notification-time", () => ({
  useNotificationTimeFormatter: () => () => "2 minutes ago",
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: {
      user: { id: "user-1" },
      session: { activeOrganizationId: "org-1" },
    },
    isPending: false,
    error: null,
  }),
}));
vi.mock("@/lib/project-scope-list.client", () => ({
  fetchScopeList: (path: string) => {
    if (path === "/api/project-scope/activity") return mocks.loadActivity();
    return path.startsWith("/api/project-scope/pinned")
      ? Promise.resolve([])
      : Promise.resolve({ projects: [], nextCursor: null });
  },
}));
// The wizard pulls in the whole Create flow. The stub keeps the props, so a
// test can finish or cancel Create the way the real dialog does.
vi.mock("@/app/projects/components/inline-create-project-modal", () => ({
  InlineCreateProjectModal: (props: CreateModalProps) => {
    mocks.modal.current = props;
    return props.open ? (
      <div role="dialog" aria-label="create-project" />
    ) : null;
  },
}));
vi.mock("@/app/projects/components/project-avatar", () => ({
  ProjectAvatar: () => <span aria-hidden />,
}));

import { HeaderProjectScope } from "./header-project-scope";
import { closedScopeProjectResponse } from "./project-scope-fixtures";
import { ProjectScopeRequired } from "./project-scope-required";
import { SidebarProjectScope as SidebarTop } from "./sidebar-project-scope";
import { SidebarScopeMobileChip } from "./sidebar-project-scope-mobile";
import {
  openProjectScope,
  openScopeCreate,
  openScopeSheet,
  resetScopeDialogs,
} from "./sidebar-project-scope-state";
import { useRememberWebsite } from "./use-remember-website";

function Harness({
  chip = true,
  prompt = false,
  onSelect,
}: {
  chip?: boolean;
  prompt?: boolean;
  onSelect?: (projectId: string) => void;
}) {
  return (
    <SidebarProvider>
      <header>
        <button type="button">header-home</button>
      </header>
      <HeaderProjectScope />
      <SidebarTop />
      {chip ? <SidebarScopeMobileChip /> : null}
      {prompt ? (
        <ProjectScopeRequired body="Ads need a project" onSelect={onSelect} />
      ) : null}
    </SidebarProvider>
  );
}

function renderHarness({
  prompt = false,
  onSelect,
}: {
  prompt?: boolean;
  onSelect?: (projectId: string) => void;
} = {}) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <Harness prompt={prompt} onSelect={onSelect} />
    </QueryClientProvider>,
  );
  return {
    ...view,
    setChip(chip: boolean) {
      view.rerender(
        <QueryClientProvider client={client}>
          <Harness chip={chip} prompt={prompt} onSelect={onSelect} />
        </QueryClientProvider>,
      );
    },
    setPrompt(nextPrompt: boolean) {
      view.rerender(
        <QueryClientProvider client={client}>
          <Harness prompt={nextPrompt} onSelect={onSelect} />
        </QueryClientProvider>,
      );
    },
  };
}

function title() {
  return screen.getByTestId("project-scope-sidebar-title");
}

function headerTrigger() {
  return screen.getByTestId("project-scope-header-trigger");
}

function chip() {
  return screen.getByTestId("project-scope-sidebar-chip");
}

function modal() {
  if (!mocks.modal.current) throw new Error("Create dialog never rendered");
  return mocks.modal.current;
}

/** The close event Radix hands to onCloseAutoFocus. */
function closeEvent() {
  return new Event("focusout", { cancelable: true });
}

/** Cancels Create project: the dialog closes, then asks where focus goes. */
function cancelCreate() {
  const event = closeEvent();
  act(() => modal().onOpenChange(false));
  (document.activeElement as HTMLElement | null)?.blur();
  act(() => modal().onCloseAutoFocus?.(event));
  return event;
}

async function openCreateFrom(trigger: HTMLElement) {
  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(await screen.findByTestId("project-scope-create"));
  await screen.findByRole("dialog", { name: "create-project" });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadActivity.mockResolvedValue([]);
  mocks.pathname = "/tasks";
  mocks.search = "";
  mocks.isMobile = false;
  mocks.modal.current = null;
  mocks.fetch.mockImplementation(() =>
    Promise.resolve(
      Response.json({ project: { id: "p-1", name: "Acme", logo: null } }),
    ),
  );
  vi.stubGlobal("fetch", mocks.fetch);
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sidebar project scope store", () => {
  it.each(["/studio", "/ads"])(
    "prefills a first project on %s from the previous SEO site",
    async (path) => {
      mocks.pathname = path;
      const user = userEvent.setup();
      const saved = renderHook(() => useRememberWebsite());
      act(() =>
        saved.result.current("https://www.example.org/landing-page?ref=123"),
      );
      renderHarness({ prompt: true });
      const button = await screen.findByTestId("project-scope-select-button");
      await waitFor(() => expect(button).toHaveAccessibleName("picker.new"));
      await user.click(button);
      expect(modal().suggestedWebsite).toBe("https://www.example.org");
      expect(modal().suggestedName).toBe("example.org");
    },
  );

  it("resets the store when the chip unmounts", async () => {
    const user = userEvent.setup();
    const view = renderHarness();
    await user.click(title());
    await user.click(await screen.findByTestId("project-scope-create"));
    await screen.findByRole("dialog", { name: "create-project" });

    view.setChip(false);
    view.setChip(true);

    expect(
      screen.queryByRole("dialog", { name: "create-project" }),
    ).not.toBeInTheDocument();
  });

  it("closes both the sheet and Create when the chip unmounts", async () => {
    mocks.isMobile = true;
    const view = renderHarness();
    act(() => {
      openScopeCreate();
      openScopeSheet();
    });
    expect(
      await screen.findByRole("dialog", { name: "switchLabel" }),
    ).toBeInTheDocument();
    expect(title()).toHaveAttribute("aria-expanded", "true");
    // The open sheet hides the rest of the page from role queries.
    expect(modal().open).toBe(true);

    view.setChip(false);

    // The title reads the store with no chip mounted.
    expect(title()).toHaveAttribute("aria-expanded", "false");

    view.setChip(true);

    expect(
      screen.queryByRole("dialog", { name: "switchLabel" }),
    ).not.toBeInTheDocument();
    expect(modal().open).toBe(false);
  });
});

describe("sidebar project scope scope name", () => {
  it("names the workspace view All projects when no project is scoped", () => {
    renderHarness();

    // One name for the view, from one key: the sidebar title, the header chip
    // and the picker's own row all say "All projects".
    expect(title()).toHaveAccessibleName("label: allProjects");
    expect(chip()).toHaveAccessibleName("label: allProjects");
    expect(chip()).toHaveTextContent("allProjects");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('reads "Project" while the project loads, then its name', async () => {
    let answer: (response: Response) => void = () => {};
    mocks.fetch.mockReturnValue(
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    );
    mocks.search = "projectId=p-1";
    renderHarness();

    expect(title()).toHaveAccessibleName("label: label");
    expect(chip()).toHaveAccessibleName("label: label");

    answer(Response.json({ project: { id: "p-1", name: "Acme", logo: null } }));
    await waitFor(() => expect(title()).toHaveAccessibleName("label: Acme"));
    expect(chip()).toHaveAccessibleName("label: Acme");
    expect(mocks.fetch).toHaveBeenCalledWith(
      "/api/project-scope/p-1",
      expect.anything(),
    );
  });
});

describe("sidebar project scope chip", () => {
  it("keeps the Projects page reachable on phones without loading the second column", async () => {
    mocks.isMobile = true;
    const user = userEvent.setup();
    renderHarness();
    await user.click(chip());

    expect(
      await screen.findByRole("link", { name: "openProjectsPage" }),
    ).toHaveAttribute("href", "/projects");
    expect(mocks.loadActivity).not.toHaveBeenCalled();
  });

  it("clears the picked project back to All projects with the chip's ×", async () => {
    const user = userEvent.setup();
    mocks.search = "projectId=p-1";
    renderHarness();

    const clear = screen.getByTestId("project-scope-chip-clear");
    expect(clear).toHaveAccessibleName("clearProject");
    await user.click(clear);

    expect(mocks.push).toHaveBeenCalledExactlyOnceWith("/tasks");
    expect(chip()).toHaveFocus();
  });

  it("shows only the mark on phones in the workspace view", () => {
    renderHarness();
    expect(chip().querySelector(".truncate")).toHaveClass("max-sm:hidden");
  });

  it.each([
    ["/tasks", true],
    ["/social", true],
    ["/history", true],
    ["/tasks/t-1", false],
    ["/projects/p-1", false],
    ["/you", false],
    ["/contacts", false],
    ["/chat/rooms/r-1", false],
  ])(
    "on %s, shows the chip only if the filter changes the page: %s",
    (pathname, shown) => {
      mocks.pathname = pathname;
      renderHarness();
      expect(chip().closest(".hidden") === null).toBe(shown);
    },
  );

  describe("on Menu, whose links keep the picked project", () => {
    /** Picks a project on Tasks, then opens Menu. */
    function openMenuWithProject() {
      mocks.search = "projectId=p-1";
      const view = renderHarness();
      mocks.pathname = "/you";
      mocks.search = "";
      view.setChip(true);
      // happy-dom has no layout, so `hidden` says whether the chip has a box.
      vi.spyOn(chip(), "getClientRects").mockImplementation(
        () =>
          ({
            length: chip().closest(".hidden") ? 0 : 1,
          }) as unknown as DOMRectList,
      );
    }

    it("shows the chip, and the sheet's All projects clears it", async () => {
      const user = userEvent.setup();
      mocks.isMobile = true;
      openMenuWithProject();
      await waitFor(() => expect(chip()).toHaveAccessibleName("label: Acme"));
      expect(chip().closest(".hidden")).toBeNull();

      await user.click(chip());
      await user.click(await screen.findByTestId("project-scope-all"));

      await waitFor(() => expect(chip().closest(".hidden")).not.toBeNull());
      expect(chip()).toHaveAccessibleName("label: allProjects");
    });

    it("moves focus to the header when the × hides the chip", async () => {
      const user = userEvent.setup();
      openMenuWithProject();

      await user.click(screen.getByTestId("project-scope-chip-clear"));

      expect(chip().closest(".hidden")).not.toBeNull();
      expect(screen.getByRole("button", { name: "header-home" })).toHaveFocus();
    });
  });

  // The picker still offers All projects there.
  it("drops the × on the narrowest phones, for Back's name", () => {
    mocks.search = "projectId=p-1";
    renderHarness();
    expect(screen.getByTestId("project-scope-chip-clear")).toHaveClass(
      "max-[360px]:hidden",
    );
  });

  // The visible name is part of the accessible name (WCAG 2.5.3).
  it("names the chip by its text, not an aria-label", async () => {
    mocks.search = "projectId=p-1";
    renderHarness();

    await waitFor(() => expect(chip()).toHaveAccessibleName("label: Acme"));
    expect(chip()).not.toHaveAttribute("aria-label");
  });

  it("shows no × on the chip in the workspace view", () => {
    renderHarness();

    expect(screen.queryByTestId("project-scope-chip-clear")).toBeNull();
  });

  it("badges a Closed project on the chip", async () => {
    mocks.fetch.mockImplementation(closedScopeProjectResponse);
    mocks.search = "projectId=p-1";
    renderHarness();

    await waitFor(() =>
      expect(chip()).toHaveAccessibleName("label: Acme, closed"),
    );
    expect(
      within(chip()).getByTestId("project-scope-closed-badge"),
    ).toHaveTextContent("closed");
  });

  it("keeps the dialog reachable where the chip is hidden", async () => {
    const user = userEvent.setup();
    mocks.pathname = "/chat/rooms/r-1";
    renderHarness();

    expect(chip().closest(".hidden")).not.toBeNull();

    await user.click(title());
    await user.click(await screen.findByTestId("project-scope-create"));
    expect(
      await screen.findByRole("dialog", { name: "create-project" }),
    ).toBeInTheDocument();
  });

  it("sends focus to a visible header control when the hidden chip's sheet closes", async () => {
    const user = userEvent.setup();
    mocks.isMobile = true;
    mocks.pathname = "/chat/rooms/r-1";
    renderHarness();
    // happy-dom gives every element one rect; a `display: none` chip has none.
    vi.spyOn(chip(), "getClientRects").mockReturnValue({
      length: 0,
    } as DOMRectList);

    await user.click(title());
    await screen.findByRole("dialog", { name: "switchLabel" });
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "switchLabel" }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "header-home" }),
      ),
    );
  });
});

describe("sidebar project scope Create project", () => {
  it("switches to the project that Create made", async () => {
    renderHarness();
    await openCreateFrom(title());
    // Analytics tell switcher creates apart from the task form's.
    expect(modal().creationSource).toBe("project_switcher");

    act(() => modal().onCreated({ projectId: "p-new", name: "New" }));

    expect(mocks.push).toHaveBeenCalledWith("/tasks?projectId=p-new");
  });

  it("returns focus to the header selector on cancel", async () => {
    renderHarness();
    await openCreateFrom(headerTrigger());

    const event = cancelCreate();

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(headerTrigger());
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("returns focus to the chip on cancel", async () => {
    mocks.isMobile = true;
    renderHarness();
    await openCreateFrom(chip());

    const event = cancelCreate();

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(chip());
  });

  it("sends focus to the header when the opener is hidden", async () => {
    mocks.isMobile = true;
    mocks.pathname = "/chat/rooms/r-1";
    renderHarness();
    vi.spyOn(chip(), "getClientRects").mockReturnValue({
      length: 0,
    } as DOMRectList);
    // The title hands off to the hidden chip's sheet, so the chip is the opener.
    await openCreateFrom(title());

    const event = cancelCreate();

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "header-home" }),
    );
  });
});

describe("sidebar project scope when a page asks for a project", () => {
  afterEach(() => {
    act(() => resetScopeDialogs());
  });

  it.each([375, 1280])(
    "opens Create directly from an empty workspace at width %i without leaving the selector open",
    async (width) => {
      vi.stubGlobal("innerWidth", width);
      mocks.isMobile = width < 768;
      const user = userEvent.setup();
      const onSelect = vi.fn();
      renderHarness({ prompt: true, onSelect });

      const button = await screen.findByTestId("project-scope-select-button");
      await waitFor(() => expect(button).toHaveAccessibleName("picker.new"));
      await user.click(button);

      expect(modal().open).toBe(true);
      await waitFor(() =>
        expect(
          document.querySelector(
            '[data-slot="sheet-content"], [data-slot="popover-content"]',
          ),
        ).toBeNull(),
      );

      act(() => {
        modal().onCreated({ projectId: "p-new", name: "New" });
        modal().onOpenChange(false);
      });

      expect(onSelect).toHaveBeenCalledExactlyOnceWith("p-new");
      expect(mocks.push).not.toHaveBeenCalled();
      expect(modal().open).toBe(false);
    },
  );

  it("closes the prompt's Create dialog on cancel or when the prompt unmounts", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const view = renderHarness({ prompt: true, onSelect });
    const button = await screen.findByTestId("project-scope-select-button");
    await waitFor(() => expect(button).toHaveAccessibleName("picker.new"));
    await user.click(button);

    cancelCreate();

    expect(modal().open).toBe(false);
    expect(button).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();

    await user.click(button);
    expect(modal().open).toBe(true);

    view.setPrompt(false);

    expect(modal().open).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("opens the sheet below md, required, with its own scrim", async () => {
    vi.stubGlobal("innerWidth", 375);
    renderHarness();

    act(() => {
      openProjectScope({ required: true, reason: "Ads need a project" });
    });

    const sheet = await screen.findByRole("dialog", { name: "switchLabel" });
    expect(sheet).toHaveAttribute("data-required", "true");
    expect(sheet).toHaveAccessibleDescription("Ads need a project");
    expect(
      document.querySelector('[data-slot="sheet-overlay"]'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("project-scope-backdrop")).toBeNull();
  });

  it("opens the header's menu from md, not the sheet", async () => {
    vi.stubGlobal("innerWidth", 1280);
    renderHarness();

    act(() => {
      openProjectScope({ required: true });
    });

    await screen.findByRole("dialog", { name: "switchLabel" });
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull();
    expect(screen.getByTestId("project-scope-backdrop")).toBeInTheDocument();
  });
});
