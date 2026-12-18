import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePageSearchToolbarReset } from "./use-page-search-toolbar-reset";

function Harness({ onReset }: { onReset: () => void }) {
  usePageSearchToolbarReset(onReset);
  return null;
}

describe("usePageSearchToolbarReset", () => {
  it("runs the latest reset callback only on unmount", () => {
    const firstReset = vi.fn();
    const secondReset = vi.fn();

    const { rerender, unmount } = render(<Harness onReset={firstReset} />);
    expect(firstReset).not.toHaveBeenCalled();

    rerender(<Harness onReset={secondReset} />);
    expect(firstReset).not.toHaveBeenCalled();
    expect(secondReset).not.toHaveBeenCalled();

    unmount();
    expect(firstReset).not.toHaveBeenCalled();
    expect(secondReset).toHaveBeenCalledTimes(1);
  });
});
