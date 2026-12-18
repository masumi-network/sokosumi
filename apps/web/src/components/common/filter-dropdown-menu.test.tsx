import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Folder } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import {
  FILTER_DROPDOWN_OPTION_LABEL_CLASS,
  FilterDropdownMenu,
} from "@/components/common/filter-dropdown-menu";

const filterDropdownMenuSource = readFileSync(
  join(import.meta.dirname, "./filter-dropdown-menu.tsx"),
  "utf8",
);

const longTaskName =
  "Pararoot Visual Identity + Social Media Assets — Option A with an intentionally long title";

describe("FilterDropdownMenu", () => {
  it("uses a short selected label with a full tooltip and wrapping options", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const full = "Central European Summer Time (Prague)";
    render(
      <FilterDropdownMenu
        buttonLabel="Filter"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        sections={[
          {
            id: "timezone",
            label: "Time zone",
            icon: Folder,
            value: "Europe/Prague",
            onChange,
            options: [
              {
                value: "Europe/Prague",
                label: full,
                shortLabel: "GMT+2",
                searchKeywords: ["Europe/Prague"],
              },
            ],
          },
        ]}
      />,
    );
    await user.click(screen.getByLabelText("Filter"));
    const selected = screen.getByRole("button", { name: "Time zone GMT+2" });
    await user.hover(selected);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(full);
    await user.click(selected);
    await user.type(
      screen.getByRole("combobox", { name: "Search..." }),
      "Europe/Prague",
    );
    expect(screen.getByRole("option", { name: full })).toBeVisible();
    expect(screen.getByRole("option", { name: full })).toHaveTextContent(full);
    expect(
      screen.getByRole("option", { name: full }).querySelector("span"),
    ).toHaveClass("whitespace-normal");
    await user.click(screen.getByRole("option", { name: full }));
    expect(onChange).toHaveBeenCalledWith("Europe/Prague");
  });

  it("shows a person's initials as the Task cards do", async () => {
    const user = userEvent.setup();
    render(
      <FilterDropdownMenu
        buttonLabel="Filter"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        sections={[
          {
            id: "coworker",
            label: "Coworker",
            icon: Folder,
            value: null,
            onChange: vi.fn(),
            options: [
              {
                value: "u-1",
                label: "Mira Tester",
                avatarLabel: "Mira Tester",
              },
            ],
          },
        ]}
      />,
    );
    await user.click(screen.getByLabelText("Filter"));
    await user.click(screen.getByRole("button", { name: /^Coworker/ }));
    expect(
      screen.getByRole("option", { name: /Mira Tester/ }),
    ).toHaveTextContent("MT");
  });

  it("ends the menu and the sheet with Reset, which resets and closes", async () => {
    const user = userEvent.setup();
    const onReset = vi.fn();
    render(
      <FilterDropdownMenu
        buttonLabel="Filter"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        sections={[
          {
            id: "status",
            label: "Status",
            icon: Folder,
            value: null,
            onChange: vi.fn(),
            options: [{ value: "done", label: "Done" }],
          },
        ]}
        resetAction={{ label: "Reset filters", onReset }}
      />,
    );
    const [desktop, mobile] = screen.getAllByRole("button", { name: "Filter" });

    await user.click(desktop as HTMLElement);
    await user.click(screen.getByRole("menuitem", { name: "Reset filters" }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(mobile as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(onReset).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opts mobile sheet scroll area into shrinkable content width", () => {
    expect(filterDropdownMenuSource).toContain("shrinkContent");
    expect(filterDropdownMenuSource).toContain("max-w-[100vw]");
  });

  it("truncates long mobile option labels instead of overflowing the sheet", async () => {
    const user = userEvent.setup();

    render(
      <FilterDropdownMenu
        buttonLabel="Filter"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        sections={[
          {
            id: "task",
            label: "Task",
            icon: Folder,
            value: null,
            allLabel: "All",
            onChange: vi.fn(),
            options: [{ value: "task-1", label: longTaskName }],
          },
        ]}
      />,
    );

    await user.click(screen.getByLabelText("Filter"));
    await user.click(screen.getByRole("button", { name: /Task/i }));

    const scrollArea = document.querySelector('[data-slot="scroll-area"]');
    expect(scrollArea).toHaveAttribute("data-scroll-area-shrink-content");

    const optionLabel = screen.getByText(longTaskName);
    expect(optionLabel).toHaveClass(FILTER_DROPDOWN_OPTION_LABEL_CLASS);
  });

  it("shows the active filter count on both triggers and names it", () => {
    render(
      <FilterDropdownMenu
        buttonLabel="Filters"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        activeCount={{ count: 2, label: "2 active" }}
        sections={[
          {
            id: "task",
            label: "Task",
            icon: Folder,
            value: null,
            onChange: vi.fn(),
            options: [],
          },
        ]}
      />,
    );

    const triggers = screen.getAllByRole("button", {
      name: "Filters, 2 active",
    });
    expect(triggers).toHaveLength(2);
    for (const trigger of triggers) {
      expect(trigger).toHaveTextContent("2");
    }
  });

  it("supports a controlled sheet without the built-in mobile trigger", async () => {
    const user = userEvent.setup();
    const onSheetOpenChange = vi.fn();

    const { rerender } = render(
      <FilterDropdownMenu
        buttonLabel="Filter"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        hideMobileTrigger
        sheetOpen={false}
        onSheetOpenChange={onSheetOpenChange}
        sections={[
          {
            id: "task",
            label: "Task",
            icon: Folder,
            value: null,
            allLabel: "All",
            onChange: vi.fn(),
            options: [{ value: "task-1", label: "Task One" }],
          },
        ]}
      />,
    );

    expect(screen.queryByLabelText("Filter")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(
      <FilterDropdownMenu
        buttonLabel="Filter"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        hideMobileTrigger
        sheetOpen
        onSheetOpenChange={onSheetOpenChange}
        sections={[
          {
            id: "task",
            label: "Task",
            icon: Folder,
            value: null,
            allLabel: "All",
            onChange: vi.fn(),
            options: [{ value: "task-1", label: "Task One" }],
          },
        ]}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Filter" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /close/i }));
    expect(onSheetOpenChange).toHaveBeenCalledWith(false);
  });

  it("finds grouped options by their group heading and Enter picks the best match", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <FilterDropdownMenu
        buttonLabel="Filter"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        sections={[
          {
            id: "status",
            label: "Status",
            icon: Folder,
            value: null,
            allLabel: "All",
            onChange,
            options: [
              {
                value: "AUTHENTICATION_REQUIRED",
                label: "Authentication required",
                group: "Input required",
              },
              { value: "COMPLETED", label: "Completed", group: "Done" },
              { value: "CANCELED", label: "Canceled", group: "Done" },
            ],
          },
        ]}
      />,
    );
    await user.click(screen.getByLabelText("Filter"));
    await user.click(screen.getByRole("button", { name: "Status All" }));
    await user.type(
      screen.getByRole("combobox", { name: "Search..." }),
      "Done",
    );

    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Completed", "Canceled"]);
    expect(screen.getByRole("group", { name: "Done" })).toBeVisible();

    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("COMPLETED");
  });

  it("exposes aria-expanded on mobile sections and resets expanded state when the sheet closes", async () => {
    const user = userEvent.setup();
    render(
      <FilterDropdownMenu
        buttonLabel="Filter"
        searchPlaceholder="Search..."
        emptyResultsLabel="No results"
        sections={[
          {
            id: "status",
            label: "Status",
            icon: Folder,
            value: null,
            onChange: vi.fn(),
            options: [{ value: "done", label: "Done" }],
          },
        ]}
      />,
    );

    const mobileTrigger = screen.getByLabelText("Filter");
    await user.click(mobileTrigger);

    const sectionButton = screen.getByRole("button", { name: /^Status/ });
    expect(sectionButton).toHaveAttribute("aria-expanded", "false");

    await user.click(sectionButton);
    expect(sectionButton).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: /close/i }));
    await user.click(mobileTrigger);

    expect(screen.getByRole("button", { name: /^Status/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});
