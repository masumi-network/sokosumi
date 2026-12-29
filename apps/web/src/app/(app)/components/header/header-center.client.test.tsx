import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let mockPathname = "/chat";

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

import {
  HeaderCenter,
  HeaderMobileActions,
  HeaderMobileNewTask,
} from "./header-center.client";

describe("HeaderCenter", () => {
  beforeEach(() => {
    mockPathname = "/chat";
  });

  it("hides the empty room slot on non-room routes", () => {
    render(
      <HeaderCenter>
        <span>scope</span>
      </HeaderCenter>,
    );

    const roomSlot = screen.getByTestId("header-room-slot");
    const roomSlotClasses = roomSlot.className.split(/\s+/);

    expect(roomSlotClasses).toContain("hidden");
    expect(roomSlotClasses).not.toContain("flex");
    expect(roomSlot).not.toHaveAttribute("data-mobile-room");
  });

  it("shows the room slot below md on room routes", () => {
    mockPathname = "/chat/rooms/room-1";
    render(
      <HeaderCenter>
        <span>scope</span>
      </HeaderCenter>,
    );

    const roomSlot = screen.getByTestId("header-room-slot");
    const roomSlotClasses = roomSlot.className.split(/\s+/);

    expect(roomSlot).toHaveAttribute("data-mobile-room", "true");
    expect(roomSlotClasses).toContain("flex");
    expect(roomSlotClasses).toContain("md:hidden");
    expect(roomSlotClasses).not.toContain("hidden");
  });

  it("claims the selector's space from md, never beside the room slot", () => {
    mockPathname = "/chat/rooms/room-1";
    render(
      <HeaderCenter>
        <span>scope</span>
      </HeaderCenter>,
    );

    const scope = screen.getByTestId("header-scope");
    const scopeClasses = scope.className.split(/\s+/);

    expect(scope).toHaveTextContent("scope");
    expect(scopeClasses).toContain("hidden");
    expect(scopeClasses).toContain("md:flex");
    expect(scopeClasses).not.toContain("sm:flex");
  });

  it("hides the phone's global actions on a room, where the room's title needs the row", () => {
    const actions = () =>
      render(
        <HeaderMobileActions>
          <button type="button">Search</button>
        </HeaderMobileActions>,
      );

    const { unmount } = actions();
    expect(screen.getByTestId("header-mobile-actions")).not.toHaveClass(
      "hidden",
    );
    unmount();

    mockPathname = "/chat/rooms/room-1";
    actions();
    expect(screen.getByTestId("header-mobile-actions")).toHaveClass("hidden");
    // Still mounted: New task's Alt+N listener lives in its button.
    expect(
      screen.getByRole("button", { name: "Search", hidden: true }),
    ).toBeInTheDocument();
  });

  it.each([
    ["/tasks", true],
    ["/tasks/archived", false],
    ["/chat", false],
  ])("on %s, hides New task but keeps it mounted: %s", (pathname, hidden) => {
    mockPathname = pathname;
    render(
      <HeaderMobileNewTask>
        <button type="button">New task</button>
      </HeaderMobileNewTask>,
    );
    const slot = screen.getByTestId("header-mobile-new-task");
    expect(slot.classList.contains("hidden")).toBe(hidden);
    expect(slot).toContainElement(
      screen.getByRole("button", { name: "New task", hidden: true }),
    );
  });
});
