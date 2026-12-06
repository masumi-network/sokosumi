import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SokoBotSetupHeader } from "./setup-steps";

describe("SokoBotSetupHeader", () => {
  it("marks the empty face spot with a bot icon, hidden from screen readers", () => {
    const { container } = render(
      <SokoBotSetupHeader title="Name your Soko Bot" hint="Hint" />,
    );
    const disc = container.querySelector("header > span");
    expect(disc?.getAttribute("aria-hidden")).toBe("true");
    expect(disc?.querySelector("svg.lucide-bot")).not.toBeNull();
  });
});
