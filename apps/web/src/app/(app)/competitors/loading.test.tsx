import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import CompetitorsLoading from "./loading";

describe("CompetitorsLoading", () => {
  // A bone is `bg-accent`, the panel's own gray in light mode: straight on
  // the panel it does not show, so the panels loaded as empty gray blocks.
  it("puts every bone inside a panel on a white item", async () => {
    const { container } = render(await CompetitorsLoading());
    const panelClass = `.${HOLDER_CLASS.split(" ")[0]}`;
    const bones = [
      ...container.querySelectorAll(`${panelClass} [data-slot="skeleton"]`),
    ];

    expect(bones.length).toBeGreaterThan(0);
    for (const bone of bones) {
      expect(bone.parentElement).toHaveClass("bg-background");
    }
  });
});
