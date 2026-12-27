import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LIST_MOBILE_CREATE_FAB_CLEARANCE } from "@/app/components/mobile-create-fab-geometry";

import { SocialPageShell } from "./social-page-shell";

describe("SocialPageShell", () => {
  it("clears the mobile create button and leaves the title to the page header", () => {
    const { container } = render(
      <SocialPageShell>
        <p>Calendar</p>
      </SocialPageShell>,
    );

    expect(container.firstElementChild).toHaveClass(
      ...LIST_MOBILE_CREATE_FAB_CLEARANCE.split(" "),
    );
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByText("Calendar")).toBeInTheDocument();
  });
});
