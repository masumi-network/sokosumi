import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ProjectsPageSkeleton } from "@/app/projects/components/projects-loading-view";

describe("ProjectsPageSkeleton", () => {
  it("renders Instant page shell without labels or copy", () => {
    const { container } = render(<ProjectsPageSkeleton />);

    const shell = screen.getByTestId("projects-loading");
    expect(container.firstElementChild).toBe(shell);
    expect(shell).toHaveClass("w-full");
    expect(shell.className).not.toContain("px-2");
    expect(shell.className).not.toContain("-mx-4");
    expect(container.textContent?.trim()).toBe("");
    // Nothing a screen reader or the keyboard could reach: no unnamed heading,
    // no button without a label.
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("hides the create placeholder below md and pads for the mobile FAB", () => {
    render(<ProjectsPageSkeleton />);

    const shell = screen.getByTestId("projects-loading");
    expect(shell).toHaveClass("pb-[calc(3.5rem+1rem)]", "md:pb-0");
    const titleRow = shell.querySelector("[data-page-header]")
      ?.firstElementChild as HTMLElement;
    const [, create, search] = titleRow.children;
    expect(create).toHaveClass("hidden", "md:block");
    expect(search).toHaveClass("size-10", "md:size-8");
  });

  it("reserves the header's two rows and the list to limit Instant swap CLS", () => {
    render(<ProjectsPageSkeleton />);

    const [header, list] = screen.getByTestId("projects-loading").children;
    expect(header?.querySelector("[data-page-header]")?.children).toHaveLength(
      2,
    );
    // The head and eight rows, at a live row's height.
    expect(list?.children).toHaveLength(9);
    expect(list?.firstElementChild).toHaveClass("h-8");
    expect(list?.lastElementChild).toHaveClass("h-12");
  });
});
