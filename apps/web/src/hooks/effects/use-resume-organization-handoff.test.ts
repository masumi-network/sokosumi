import { renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";

import { useResumeOrganizationHandoff } from "./use-resume-organization-handoff";

describe("useResumeOrganizationHandoff", () => {
  it("does nothing without an organization to resume", () => {
    const onResume = vi.fn();
    renderHook(() => useResumeOrganizationHandoff(null, onResume));
    expect(onResume).not.toHaveBeenCalled();
  });

  it("resumes once, under StrictMode and across rerenders", () => {
    const onResume = vi.fn();
    const { rerender } = renderHook(
      ({ handler }) => useResumeOrganizationHandoff("org-a", handler),
      { initialProps: { handler: onResume }, wrapper: StrictMode },
    );
    rerender({ handler: vi.fn() });
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onResume).toHaveBeenCalledWith("org-a");
  });
});
