import { act, render, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { Activity } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { useUrlTimezone } from "./use-url-timezone";

vi.mock("@/lib/schedules/timezones", () => ({
  getDefaultTimezone: () => "Europe/Oslo",
}));

function Probe({ renderedTimezone }: { renderedTimezone?: string }) {
  const timezone = useUrlTimezone(renderedTimezone);
  return <output data-testid="timezone">{timezone}</output>;
}

describe("useUrlTimezone", () => {
  it.each([
    ["?view=week", "UTC"],
    ["?view=week", undefined],
    ["?view=week&timezone=garbage", "UTC"],
  ])(
    "asks the server again for %s when it rendered in %s",
    async (params, rendered) => {
      const onUrlUpdate = vi.fn();
      render(
        <NuqsTestingAdapter
          searchParams={params}
          onUrlUpdate={onUrlUpdate}
          hasMemory
        >
          <Probe renderedTimezone={rendered} />
        </NuqsTestingAdapter>,
      );

      expect(screen.getByTestId("timezone")).toHaveTextContent("Europe/Oslo");
      await waitFor(() => expect(onUrlUpdate).toHaveBeenCalledTimes(1));
      const [update] = onUrlUpdate.mock.calls[0];
      expect(update.searchParams.get("timezone")).toBe("Europe/Oslo");
      expect(update.searchParams.get("view")).toBe("week");
      expect(update.options.shallow).toBe(false);
    },
  );

  it.each(["?view=week", "?view=week&timezone=garbage"])(
    "leaves %s alone when the server rendered in the browser's zone",
    async (params) => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const onUrlUpdate = vi.fn();
      render(
        <NuqsTestingAdapter searchParams={params} onUrlUpdate={onUrlUpdate}>
          <Probe renderedTimezone="Europe/Oslo" />
        </NuqsTestingAdapter>,
      );
      // nuqs writes from a timer.
      await act(() => vi.runAllTimersAsync());

      expect(screen.getByTestId("timezone")).toHaveTextContent("Europe/Oslo");
      expect(onUrlUpdate).not.toHaveBeenCalled();
    },
  );

  it("uses a valid URL zone and normalizes a missing zone only on reveal", async () => {
    const onUrlUpdate = vi.fn();
    const tree = (
      params: string,
      mode: "hidden" | "visible",
      rendered: string,
    ) => (
      <NuqsTestingAdapter
        searchParams={params}
        onUrlUpdate={onUrlUpdate}
        hasMemory
      >
        <Activity mode={mode}>
          <Probe renderedTimezone={rendered} />
        </Activity>
      </NuqsTestingAdapter>
    );
    const { rerender } = render(tree("?timezone=Asia/Tokyo", "visible", "UTC"));
    expect(screen.getByTestId("timezone")).toHaveTextContent("Asia/Tokyo");
    expect(onUrlUpdate).not.toHaveBeenCalled();

    rerender(tree("", "visible", "UTC"));
    expect(screen.getByTestId("timezone")).toHaveTextContent("Europe/Oslo");
    expect(onUrlUpdate).not.toHaveBeenCalled();

    rerender(tree("", "hidden", "UTC"));
    rerender(tree("", "visible", "UTC"));
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalledTimes(1));
    const [update] = onUrlUpdate.mock.calls[0];
    expect(update.searchParams.get("timezone")).toBe("Europe/Oslo");
    expect(update.options.shallow).toBe(false);
  });
});
