import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const pending = vi.hoisted(() => ({ pathname: null as string | null }));
vi.mock("@/components/navigation-progress.client", () => ({
  usePendingPathname: () => pending.pathname,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/history" }));

import { HistoryBusyRegion } from "./history-busy-region";

const BAR = '[data-slot="button-loading-bar"]';

describe("HistoryBusyRegion", () => {
  afterEach(() => {
    pending.pathname = null;
  });

  it("marks the old summary and results busy until the new ones arrive", () => {
    pending.pathname = "/history";
    const { container } = render(
      <HistoryBusyRegion>
        <p>23 credits spent</p>
      </HistoryBusyRegion>,
    );
    const region = container.firstElementChild;
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(region?.querySelector(BAR)).not.toBeNull();
    // Dimmed text fails contrast; the bar is the cue.
    expect(region?.className).not.toMatch(/opacity-/);
  });

  it("leaves them alone while another page opens", () => {
    pending.pathname = "/tasks";
    const { container } = render(
      <HistoryBusyRegion>
        <p>23 credits spent</p>
      </HistoryBusyRegion>,
    );
    expect(container.firstElementChild).not.toHaveAttribute("aria-busy");
    expect(container.querySelector(BAR)).toBeNull();
  });
});
