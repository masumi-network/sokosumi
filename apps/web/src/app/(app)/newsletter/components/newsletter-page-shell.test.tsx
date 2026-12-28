import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { NewsletterPageShell } from "./newsletter-page-shell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/newsletter/issues",
}));

const TABS = [
  { id: "issues", href: "/newsletter/issues?projectId=p1", label: "Issues" },
  {
    id: "settings",
    href: "/newsletter/settings?projectId=p1",
    label: "Settings",
  },
];

describe("NewsletterPageShell", () => {
  it("heads the page with its one title and the switch", () => {
    const { container } = render(
      <NewsletterPageShell
        navigationLabel="Newsletter sections"
        tabs={TABS}
        title="Newsletter"
      >
        <p>Content</p>
      </NewsletterPageShell>,
    );

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("Newsletter");
    expect(heading).not.toHaveClass("sr-only");
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();

    const nav = screen.getByRole("navigation", { name: "Newsletter sections" });
    expect(container.querySelector("header")).toContainElement(nav);
    expect(screen.getByText("Content")).toBeInTheDocument();
  });

  it("leaves the switch out while there is only one section", () => {
    render(
      <NewsletterPageShell
        navigationLabel="Newsletter sections"
        tabs={TABS.slice(1)}
        title="Newsletter"
      >
        <p>Content</p>
      </NewsletterPageShell>,
    );

    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.getByText("Content")).toBeInTheDocument();
  });

  it("draws no second title when the page has its own header", () => {
    render(
      <NewsletterPageShell ownHeader>
        <p>Content</p>
      </NewsletterPageShell>,
    );

    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByText("Content")).toBeInTheDocument();
  });
});
