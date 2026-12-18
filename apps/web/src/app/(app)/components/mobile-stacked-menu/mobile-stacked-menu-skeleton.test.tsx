import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MobileStackedMenuSkeleton } from "./mobile-stacked-menu-skeleton";

describe("MobileStackedMenuSkeleton", () => {
  it("draws one grouped card with the screen's row count, like the loaded list", () => {
    render(<MobileStackedMenuSkeleton rows={2} />);

    const shell = screen.getByTestId("mobile-stacked-menu-loading");
    const card = shell.querySelector(".rounded-lg.border");

    expect(card?.children).toHaveLength(2);
    expect(card?.firstElementChild).toHaveClass("h-11");
  });
});
