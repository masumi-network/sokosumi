import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import de from "@/../messages/de.json";
import en from "@/../messages/en.json";
import es from "@/../messages/es.json";

const mocks = vi.hoisted(() => ({
  cancel: vi.fn(),
  openProjectScope: vi.fn(),
  openScopeCreate: vi.fn(),
  setScopeCreateOpen: vi.fn(),
  select: vi.fn(),
  useHasAnyScopeProject: vi.fn(),
  useScopeProjects: vi.fn(),
}));

vi.mock("./use-project-scope", () => ({
  useProjectScopeSwitch: () => ({ select: mocks.select }),
}));

vi.mock("./sidebar-project-scope-state", () => ({
  openProjectScope: mocks.openProjectScope,
  openScopeCreate: mocks.openScopeCreate,
  setScopeCreateOpen: mocks.setScopeCreateOpen,
}));

vi.mock("./use-scope-projects", () => ({
  useHasAnyScopeProject: mocks.useHasAnyScopeProject,
  useScopeProjects: mocks.useScopeProjects,
}));

import { scopeProjectsState } from "./project-scope-fixtures";
import {
  ProjectScopeRequired,
  RequireProjectScope,
} from "./project-scope-required";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.openProjectScope.mockReturnValue(mocks.cancel);
  mocks.useHasAnyScopeProject.mockReturnValue({
    isPending: false,
    hasProjects: true,
  });
  mocks.useScopeProjects.mockReturnValue(scopeProjectsState());
});

const PROJECTS = [
  { id: "p-1", name: "Acme", logo: null },
  { id: "p-2", name: "Beta", logo: null },
];

const LOCALES = { en, de, es };

function renderPicker(
  props: Partial<React.ComponentProps<typeof ProjectScopeRequired>> = {},
  locale: keyof typeof LOCALES = "en",
) {
  return render(
    <NextIntlClientProvider locale={locale} messages={LOCALES[locale]}>
      <ProjectScopeRequired body="A project is needed." {...props} />
    </NextIntlClientProvider>,
  );
}

describe("ProjectScopeRequired as a page", () => {
  it.each([
    { locale: "en", title: "Select a project", create: "New project" },
    { locale: "de", title: "Projekt auswählen", create: "Neues Projekt" },
    { locale: "es", title: "Selecciona un proyecto", create: "Nuevo proyecto" },
  ] as const)(
    "lists the projects in $locale without opening the selector",
    ({ locale, title, create }) => {
      mocks.useScopeProjects.mockReturnValue(
        scopeProjectsState({ rows: PROJECTS, pinnedIds: new Set(["p-2"]) }),
      );
      renderPicker({ pageTitle: "Ads", testId: "ads-no-project" }, locale);

      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(
        screen.getByRole("heading", { level: 1, name: "Ads" }),
      ).toBeVisible();
      expect(
        screen.getByRole("heading", { level: 2, name: title }),
      ).toBeVisible();
      expect(screen.getByText("A project is needed.")).toBeVisible();
      expect(screen.getByRole("button", { name: create })).toBeVisible();
      const picker = screen.getByTestId("ads-no-project");
      expect(within(picker).getByText("Acme")).toBeVisible();
      expect(within(picker).getByText("Beta")).toBeVisible();
      expect(mocks.openProjectScope).not.toHaveBeenCalled();
      expect(mocks.openScopeCreate).not.toHaveBeenCalled();
    },
  );

  it("switches the page to the picked project", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "Acme" }));

    expect(mocks.select).toHaveBeenCalledExactlyOnceWith("p-1");
  });

  it("hands the pick to the page that asked for it", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderPicker({ onSelect });

    await user.click(screen.getByRole("button", { name: "Acme" }));

    expect(onSelect).toHaveBeenCalledExactlyOnceWith("p-1");
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it("keeps the search field when the search itself fails", async () => {
    const user = userEvent.setup();
    mocks.useScopeProjects.mockImplementation(({ search }) =>
      scopeProjectsState(
        search ? { rows: [], isError: true, isSearching: true } : {},
      ),
    );
    renderPicker({ pageTitle: "Ads" });

    await user.type(screen.getByRole("searchbox"), "x");
    await user.clear(screen.getByRole("searchbox"));

    expect(screen.getByRole("button", { name: "Acme" })).toBeVisible();
  });

  it("puts New project and the search into a tabbed page's own header", () => {
    const slot = document.createElement("div");
    document.body.append(slot);
    renderPicker({ headerSlot: slot });

    expect(
      within(slot).getByRole("button", { name: "New project" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New project" })).toHaveLength(
      1,
    );
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    slot.remove();
  });

  it.each([
    { locale: "en", title: "No projects yet", create: "New project" },
    { locale: "de", title: "Noch keine Projekte", create: "Neues Projekt" },
    { locale: "es", title: "Aún no hay proyectos", create: "Nuevo proyecto" },
  ] as const)(
    "says in $locale why an empty workspace needs a project",
    ({ locale, title, create }) => {
      mocks.useScopeProjects.mockReturnValue(scopeProjectsState({ rows: [] }));
      renderPicker({ page: "ads", pageTitle: "Ads" }, locale);

      expect(screen.getByText(title)).toBeVisible();
      expect(
        screen.getByText(LOCALES[locale].App.ProjectScope.picker.why.ads),
      ).toBeVisible();
      // One way to create, and nothing to search.
      expect(screen.getAllByRole("button", { name: create })).toHaveLength(1);
      expect(screen.queryByRole("searchbox")).toBeNull();
      expect(mocks.openScopeCreate).not.toHaveBeenCalled();
    },
  );

  it.each([{ rows: PROJECTS }, { rows: [] }])(
    "seeds the required scope before New project opens Create, and cleans up: %#",
    async ({ rows }) => {
      const user = userEvent.setup();
      const onSelect = vi.fn();
      mocks.useScopeProjects.mockReturnValue(scopeProjectsState({ rows }));
      const { unmount } = renderPicker({ onSelect });

      const button = screen.getByRole("button", { name: "New project" });
      await user.click(button);

      expect(mocks.openProjectScope).toHaveBeenCalledExactlyOnceWith({
        required: true,
        reason: "A project is needed.",
        onSelect,
      });
      expect(mocks.openScopeCreate).toHaveBeenCalledExactlyOnceWith(button);
      expect(mocks.openProjectScope).toHaveBeenCalledBefore(
        mocks.openScopeCreate,
      );
      expect(mocks.cancel).not.toHaveBeenCalled();

      unmount();
      expect(mocks.cancel).toHaveBeenCalledOnce();
      expect(mocks.setScopeCreateOpen).toHaveBeenCalledExactlyOnceWith(false);
    },
  );

  it("does not call a workspace empty before its projects loaded", () => {
    mocks.useScopeProjects.mockReturnValue(
      scopeProjectsState({ rows: [], isPending: true }),
    );
    renderPicker();

    expect(
      screen.getByRole("status", { name: "Loading projects..." }),
    ).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).toBeNull();
    expect(screen.queryByRole("button", { name: "New project" })).toBeNull();
  });

  it("offers a retry when the projects did not load", async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    mocks.useScopeProjects.mockReturnValue(
      scopeProjectsState({ rows: [], isError: true, refetch }),
    );
    renderPicker();

    expect(screen.getByText("The projects did not load")).toBeVisible();
    expect(screen.queryByText("No projects yet")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("clears a search nothing matches", async () => {
    const user = userEvent.setup();
    mocks.useScopeProjects.mockImplementation(({ search }) =>
      scopeProjectsState(search ? { rows: [], isSearching: true } : {}),
    );
    renderPicker({ pageTitle: "Ads" });

    await user.type(
      screen.getByRole("searchbox", { name: "Search projects" }),
      "zzz",
    );
    expect(screen.getByText("No matches")).toBeVisible();
    expect(screen.getByText("Nothing here matches “zzz”.")).toBeVisible();

    const [clear] = screen
      .getAllByRole("button", { name: "Clear search" })
      .slice(-1);
    await user.click(clear);
    expect(screen.getByRole("button", { name: "Acme" })).toBeVisible();
  });
});

describe("ProjectScopeRequired", () => {
  it.each([
    { locale: "en", messages: en, hasProjects: true, label: "Select project" },
    {
      locale: "de",
      messages: de,
      hasProjects: true,
      label: "Projekt auswählen",
    },
    {
      locale: "es",
      messages: es,
      hasProjects: true,
      label: "Seleccionar proyecto",
    },
    { locale: "en", messages: en, hasProjects: false, label: "Create project" },
    {
      locale: "de",
      messages: de,
      hasProjects: false,
      label: "Projekt erstellen",
    },
    { locale: "es", messages: es, hasProjects: false, label: "Crear proyecto" },
  ])(
    "offers $label in $locale without opening on arrival",
    ({ locale, messages, hasProjects, label }) => {
      mocks.useHasAnyScopeProject.mockReturnValue({
        isPending: false,
        hasProjects,
      });
      render(
        <NextIntlClientProvider locale={locale} messages={messages}>
          <ProjectScopeRequired body="A project is needed." variant="action" />
        </NextIntlClientProvider>,
      );

      expect(mocks.openProjectScope).not.toHaveBeenCalled();
      expect(mocks.openScopeCreate).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: label })).toHaveClass(
        "bg-primary",
      );
      expect(screen.queryByTestId("project-scope-backdrop")).toBeNull();
    },
  );

  it.each([
    { hasProjects: true, label: "Select project" },
    { hasProjects: false, label: "Create project" },
  ])(
    "renders only $label in action mode without prompt chrome",
    ({ hasProjects, label }) => {
      mocks.useHasAnyScopeProject.mockReturnValue({
        isPending: false,
        hasProjects,
      });
      const { container } = render(
        <NextIntlClientProvider locale="en" messages={en}>
          <ProjectScopeRequired
            body="Choose a project to continue."
            testId="compact-project-action"
            title="Choose a project"
            variant="action"
          >
            <div data-testid="creative-backdrop" />
          </ProjectScopeRequired>
        </NextIntlClientProvider>,
      );

      expect(screen.getByRole("button", { name: label })).toHaveClass(
        "bg-primary",
      );
      expect(screen.queryByRole("heading")).toBeNull();
      expect(screen.queryByText("Choose a project to continue.")).toBeNull();
      expect(screen.queryByTestId("creative-backdrop")).toBeNull();
      expect(container.querySelector("svg")).toBeNull();
      const wrapper = screen.getByTestId("compact-project-action");
      expect(wrapper.tagName).toBe("DIV");
      expect(wrapper).toHaveClass("contents");
      expect(wrapper).not.toHaveClass(
        "py-10",
        "sm:py-16",
        "bg-card-background",
      );
      expect(wrapper).not.toHaveAttribute("aria-labelledby");
      expect(mocks.openProjectScope).not.toHaveBeenCalled();
      expect(mocks.openScopeCreate).not.toHaveBeenCalled();
    },
  );

  it("seeds required scope before opening Create in action mode on click and cleans up on unmount", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    mocks.useHasAnyScopeProject.mockReturnValue({
      isPending: false,
      hasProjects: false,
    });
    const { unmount } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ProjectScopeRequired
          body="Choose a project to continue."
          onSelect={onSelect}
          variant="action"
        />
      </NextIntlClientProvider>,
    );

    const button = screen.getByRole("button", { name: "Create project" });
    expect(button).toHaveAttribute(
      "data-testid",
      "project-scope-select-button",
    );
    await user.click(button);

    expect(mocks.openProjectScope).toHaveBeenCalledExactlyOnceWith({
      required: true,
      reason: "Choose a project to continue.",
      onSelect,
    });
    expect(mocks.openScopeCreate).toHaveBeenCalledExactlyOnceWith(button);
    expect(mocks.openProjectScope).toHaveBeenCalledBefore(
      mocks.openScopeCreate,
    );
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.setScopeCreateOpen).not.toHaveBeenCalled();

    unmount();
    expect(mocks.cancel).toHaveBeenCalledOnce();
    expect(mocks.setScopeCreateOpen).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([false, true])(
    "keeps a button while pending and after availability resolves to hasProjects=%s without opening",
    (hasProjects) => {
      mocks.useHasAnyScopeProject.mockReturnValue({
        isPending: true,
        hasProjects: false,
      });
      const content = () => (
        <NextIntlClientProvider locale="en" messages={en}>
          <ProjectScopeRequired
            body="Choose a project to continue."
            variant="action"
          />
        </NextIntlClientProvider>
      );
      const { rerender } = render(content());

      const button = screen.getByRole("button", { name: "Select project" });
      expect(button).toBeVisible();
      expect(mocks.openProjectScope).not.toHaveBeenCalled();
      expect(mocks.openScopeCreate).not.toHaveBeenCalled();

      mocks.useHasAnyScopeProject.mockReturnValue({
        isPending: false,
        hasProjects,
      });
      rerender(content());

      expect(
        screen.getByRole("button", {
          name: hasProjects ? "Select project" : "Create project",
        }),
      ).toBe(button);
      expect(mocks.openProjectScope).not.toHaveBeenCalled();
      expect(mocks.openScopeCreate).not.toHaveBeenCalled();
    },
  );

  describe("action mode", () => {
    it.each([
      { isPending: false, hasProjects: true },
      { isPending: true, hasProjects: false },
      { isPending: true, hasProjects: true },
    ])(
      "opens only the required selector on click when availability is $isPending/$hasProjects",
      async (availability) => {
        const user = userEvent.setup();
        const onSelect = vi.fn();
        mocks.useHasAnyScopeProject.mockReturnValue(availability);
        const { unmount } = render(
          <NextIntlClientProvider locale="en" messages={en}>
            <ProjectScopeRequired
              body="Choose a project to continue."
              onSelect={onSelect}
              variant="action"
            />
          </NextIntlClientProvider>,
        );

        const button = screen.getByRole("button", { name: "Select project" });
        expect(button).toHaveAttribute(
          "data-testid",
          "project-scope-select-button",
        );
        expect(mocks.openProjectScope).not.toHaveBeenCalled();
        expect(mocks.openScopeCreate).not.toHaveBeenCalled();

        await user.click(button);

        expect(mocks.openProjectScope).toHaveBeenCalledExactlyOnceWith({
          required: true,
          reason: "Choose a project to continue.",
          onSelect,
        });
        expect(mocks.openScopeCreate).not.toHaveBeenCalled();
        expect(mocks.cancel).not.toHaveBeenCalled();

        unmount();
        expect(mocks.cancel).toHaveBeenCalledOnce();
      },
    );
  });

  it("leaves other create dialogs alone when the prompt unmounts without a click", () => {
    const { unmount } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ProjectScopeRequired body="Choose a project to continue." />
      </NextIntlClientProvider>,
    );

    unmount();

    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.setScopeCreateOpen).not.toHaveBeenCalled();
  });

  it.each([
    { isPending: false, hasProjects: false },
    { isPending: false, hasProjects: true },
    { isPending: true, hasProjects: false },
    { isPending: true, hasProjects: true },
  ])(
    "keeps explicit autoOpen working with availability $isPending/$hasProjects",
    (availability) => {
      mocks.useHasAnyScopeProject.mockReturnValue(availability);
      const { unmount } = render(
        <NextIntlClientProvider locale="en" messages={en}>
          <ProjectScopeRequired
            autoOpen
            body="An explicit action needs a project."
          />
        </NextIntlClientProvider>,
      );

      expect(mocks.openProjectScope).toHaveBeenCalledExactlyOnceWith({
        required: true,
        reason: "An explicit action needs a project.",
        onSelect: undefined,
      });
      expect(screen.queryByTestId("project-scope-select-button")).toBeNull();
      expect(mocks.openScopeCreate).not.toHaveBeenCalled();

      unmount();
      expect(mocks.cancel).toHaveBeenCalledOnce();
      expect(mocks.setScopeCreateOpen).not.toHaveBeenCalled();
    },
  );
});

it("keeps RequireProjectScope opening required scope for explicit actions", () => {
  const onSelect = vi.fn();
  const onDismiss = vi.fn();
  const { unmount } = render(
    <RequireProjectScope
      reason="Compose a post."
      onSelect={onSelect}
      onDismiss={onDismiss}
    />,
  );

  expect(mocks.openProjectScope).toHaveBeenCalledExactlyOnceWith({
    required: true,
    reason: "Compose a post.",
    onSelect,
    onDismiss,
  });

  unmount();
  expect(mocks.cancel).toHaveBeenCalledOnce();
});
