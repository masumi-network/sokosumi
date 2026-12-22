import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  markPagesOlderThanSave,
  useRefreshAfterSave,
} from "./use-refresh-after-save";

const refresh = vi.fn();
const router = { refresh };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

describe("useRefreshAfterSave", () => {
  beforeEach(() => refresh.mockReset());

  it("refreshes only a page read before the save", () => {
    const { rerender } = renderHook(({ at }) => useRefreshAfterSave(at), {
      initialProps: { at: 1 },
    });
    rerender({ at: 2 });
    rerender({ at: 1 });
    expect(refresh).not.toHaveBeenCalled();

    markPagesOlderThanSave();
    // The saved day came from the server.
    rerender({ at: 3 });
    expect(refresh).not.toHaveBeenCalled();
    // A copy the browser kept, shown again, also by a new Calendar.
    rerender({ at: 2 });
    expect(refresh).toHaveBeenCalledTimes(1);
    renderHook(() => useRefreshAfterSave(1));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
