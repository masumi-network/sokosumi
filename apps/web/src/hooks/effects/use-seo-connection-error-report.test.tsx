import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSeoConnectionErrorReport } from "./use-seo-connection-error-report";

describe("useSeoConnectionErrorReport", () => {
  it("hands each error to the view and clears it when the control leaves", () => {
    const onError = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ reported }) => useSeoConnectionErrorReport(onError, reported),
      { initialProps: { reported: "Connection failed" as string | null } },
    );
    expect(onError).toHaveBeenLastCalledWith("Connection failed");
    rerender({ reported: null });
    expect(onError).toHaveBeenLastCalledWith(null);
    rerender({ reported: "Try again" });
    expect(onError).toHaveBeenLastCalledWith("Try again");
    unmount();
    expect(onError).toHaveBeenLastCalledWith(null);
  });
});
