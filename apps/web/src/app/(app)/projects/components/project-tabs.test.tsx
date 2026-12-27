import { render, screen } from "@testing-library/react";
import { Activity } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { activeProjectTabId, ProjectTabs } from "./project-tabs";

const pathname = vi.hoisted(() => ({ current: "/projects/p1" }));

vi.mock("next/navigation", () => ({
  usePathname: () => pathname.current,
}));

const linkStatus = vi.hoisted(() => ({ pending: false }));

vi.mock("next/link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/link")>()),
  useLinkStatus: () => linkStatus,
}));

const TABS = [
  { id: "overview", href: "/projects/p1", label: "Overview", exact: true },
  { id: "studio", href: "/projects/p1/studio", label: "Image studio" },
  { id: "calendar", href: "/projects/p1/calendar", label: "Calendar" },
];

describe("activeProjectTabId", () => {
  it("picks the longest matching tab, not the first", () => {
    // Overview's href is a prefix of every other tab's, so a first-match
    // rule would light up Overview on every subpage.
    expect(activeProjectTabId("/projects/p1/studio", TABS)).toBe("studio");
    expect(activeProjectTabId("/projects/p1", TABS)).toBe("overview");
  });

  it("keeps a tab lit below its own route", () => {
    expect(activeProjectTabId("/projects/p1/calendar/2026-09", TABS)).toBe(
      "calendar",
    );
  });

  it("lights nothing on a route that is not a tab", () => {
    expect(activeProjectTabId("/projects/p1/edit", TABS)).toBeNull();
    expect(activeProjectTabId("/tasks", TABS)).toBeNull();
  });

  it("does not match a sibling project whose id merely starts the same", () => {
    expect(activeProjectTabId("/projects/p10/studio", TABS)).toBeNull();
  });

  it("matches a tab whose href carries a query by its path", () => {
    const tabs = [
      {
        id: "issues",
        href: "/newsletter/issues?projectId=p1",
        label: "Issues",
      },
      {
        id: "signup-form",
        href: "/newsletter/signup-form?projectId=p1",
        label: "Signup form",
      },
      {
        id: "settings",
        href: "/newsletter/settings?projectId=p1",
        label: "Settings",
      },
    ];
    expect(activeProjectTabId("/newsletter/settings", tabs)).toBe("settings");
    expect(activeProjectTabId("/newsletter/issues/i1", tabs)).toBe("issues");
    expect(activeProjectTabId("/newsletter/signup-form", tabs)).toBe(
      "signup-form",
    );
    expect(activeProjectTabId("/newsletter/subscribers", tabs)).toBeNull();
  });
});

describe("ProjectTabs", () => {
  it("marks only the current tab for assistive technology", () => {
    pathname.current = "/projects/p1/studio";
    render(<ProjectTabs ariaLabel="Project sections" tabs={TABS} />);

    expect(screen.getByRole("link", { name: "Image studio" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Overview" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("is the segmented switch every page has, and scrolls in its own row", () => {
    pathname.current = "/projects/p1/studio";
    const { container } = render(
      <ProjectTabs ariaLabel="Project sections" tabs={TABS} />,
    );

    const nav = container.querySelector("nav");
    expect(nav).toHaveClass("max-w-full", "overflow-x-auto");
    expect(nav).not.toHaveClass("border-b");
    const list = container.querySelector("ul");
    // Wrapped tabs would make the page header two rows high.
    expect(list).toHaveClass("h-10", "w-max", "md:h-8");
    expect(list).not.toHaveClass("flex-wrap");
    expect(screen.getByRole("link", { name: "Image studio" })).toHaveAttribute(
      "data-state",
      "active",
    );
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute(
      "data-state",
      "inactive",
    );
  });

  it("renders real links, so a tab can be opened in a new window", () => {
    pathname.current = "/projects/p1";
    render(<ProjectTabs ariaLabel="Project sections" tabs={TABS} />);

    expect(screen.getByRole("link", { name: "Calendar" })).toHaveAttribute(
      "href",
      "/projects/p1/calendar",
    );
  });
});

describe("ProjectTabs pending cue", () => {
  it("pulses the clicked tab's underline until its route renders", () => {
    linkStatus.pending = true;
    const { container, unmount } = render(
      <ProjectTabs ariaLabel="Project" tabs={TABS.slice(0, 1)} />,
    );
    const link = screen.getByRole("link", { name: "Overview" });
    expect(link.querySelector("[data-pending]")).toHaveClass("opacity-100");
    unmount();

    linkStatus.pending = false;
    render(<ProjectTabs ariaLabel="Project" tabs={TABS.slice(0, 1)} />);
    expect(container.ownerDocument.querySelector("[data-pending]")).toBeNull();
  });
});

describe("ProjectTabs focus after a route change", () => {
  // Every subpage renders its own row of tabs, so following a tab, or coming
  // back from Edit, removes the focused control with the old page and focus
  // falls to the body.
  it("puts focus on the current tab when the route change dropped it", () => {
    pathname.current = "/projects/p1/studio";
    expect(document.activeElement).toBe(document.body);

    render(<ProjectTabs ariaLabel="Project sections" tabs={TABS} />);

    expect(screen.getByRole("link", { name: "Image studio" })).toHaveFocus();
  });

  it("leaves focus alone when another control holds it", () => {
    pathname.current = "/projects/p1/studio";
    const search = document.createElement("input");
    document.body.append(search);
    search.focus();

    render(<ProjectTabs ariaLabel="Project sections" tabs={TABS} />);

    expect(search).toHaveFocus();
    search.remove();
  });

  it("does not take focus on a fresh page load", () => {
    pathname.current = "/projects/p1/studio";
    const ui = <ProjectTabs ariaLabel="Project sections" tabs={TABS} />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(ui);
    document.body.append(container);

    render(ui, { container, hydrate: true });

    expect(document.activeElement).toBe(document.body);
  });

  // Next keeps a visited page in a hidden Activity and shows it again on
  // Back, so a row first hydrated on a fresh load comes back by navigation.
  it("puts focus back on the current tab when a kept page is shown again", () => {
    pathname.current = "/projects/p1";
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <ProjectTabs ariaLabel="Project sections" tabs={TABS} />
      </Activity>
    );
    const container = document.createElement("div");
    container.innerHTML = renderToString(page("visible"));
    document.body.append(container);
    const { rerender } = render(page("visible"), { container, hydrate: true });
    expect(document.activeElement).toBe(document.body);

    rerender(page("hidden"));
    rerender(page("visible"));

    expect(screen.getByRole("link", { name: "Overview" })).toHaveFocus();
  });
});
