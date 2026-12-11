import { render, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { Activity } from "react";
import { describe, expect, it, vi } from "vitest";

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
    ["?view=week", "Europe/Oslo", true],
    ["?view=week", "UTC", false],
    ["?view=week", undefined, false],
    ["?view=week&timezone=garbage", "Europe/Oslo", true],
  ])(
    "normalizes %s when the server rendered in %s",
    async (params, rendered, shallow) => {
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
      expect(update.options.shallow).toBe(shallow);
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
    rerender(tree("", "visible", "Europe/Oslo"));
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalledTimes(1));
    const [update] = onUrlUpdate.mock.calls[0];
    expect(update.searchParams.get("timezone")).toBe("Europe/Oslo");
    expect(update.options.shallow).toBe(true);
  });
});
