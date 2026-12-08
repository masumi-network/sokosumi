import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AnimatedTaskActivityRow } from "./task-result-action";

describe("AnimatedTaskActivityRow", () => {
  it("renders entered classes with @starting-style entry transition and reduced-motion guards", () => {
    render(
      <AnimatedTaskActivityRow>
        <span>New comment</span>
      </AnimatedTaskActivityRow>,
    );

    const wrapper = screen.getByText("New comment").parentElement;
    expect(wrapper).toHaveClass(
      "overflow-hidden",
      "max-h-[600px]",
      "translate-y-0",
      "opacity-100",
      "starting:max-h-0",
      "starting:-translate-y-2",
      "starting:opacity-0",
      "motion-reduce:transition-none",
      "motion-reduce:starting:translate-y-0",
    );
  });
});
