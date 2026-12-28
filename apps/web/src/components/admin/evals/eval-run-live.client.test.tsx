import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EvalRunRefresh } from "./eval-run-live.client";

const navigation = vi.hoisted(() => ({ useRouter: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: navigation.useRouter }));
vi.mock("@/lib/actions/admin-evals/action", () => ({
  cancelAdminEvalRunAction: vi.fn(),
}));

describe("EvalRunRefresh", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes the router every 15 seconds, rebinds on router change, and clears on unmount", () => {
    vi.useFakeTimers();
    const routerA = { refresh: vi.fn() };
    const routerB = { refresh: vi.fn() };

    navigation.useRouter.mockReturnValue(routerA);
    const { rerender, unmount } = render(<EvalRunRefresh />);
    vi.advanceTimersByTime(15_000);
    expect(routerA.refresh).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5_000);
    navigation.useRouter.mockReturnValue(routerB);
    rerender(<EvalRunRefresh />);
    vi.advanceTimersByTime(14_999);
    expect(routerB.refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(routerA.refresh).toHaveBeenCalledTimes(1);
    expect(routerB.refresh).toHaveBeenCalledTimes(1);

    unmount();
    vi.advanceTimersByTime(30_000);
    expect(routerB.refresh).toHaveBeenCalledTimes(1);
  });
});
