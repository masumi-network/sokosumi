import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useSeoPlanPick } from "./use-seo-plan-pick";

it("drops a picked plan when the timeline moves, and does not bring it back on the way back", () => {
  const { result, rerender } = renderHook(({ to }) => useSeoPlanPick(to), {
    initialProps: { to: null as string | null },
  });
  act(() => result.current.setPickedPlanId("older-plan"));
  expect(result.current.pickedPlanId).toBe("older-plan");

  rerender({ to: "2026-12-04" });
  expect(result.current.pickedPlanId).toBeNull();

  rerender({ to: null });
  expect(result.current.pickedPlanId).toBeNull();
});
