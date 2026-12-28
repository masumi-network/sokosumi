import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useConnectionReturn } from "./use-connection-return";

describe("useConnectionReturn", () => {
  it("runs only when provider is present, ignores callback identity changes, and calls the latest callback on provider change", () => {
    const firstCallback = vi.fn();
    const secondCallback = vi.fn();
    const thirdCallback = vi.fn();

    const { rerender } = renderHook(
      ({
        provider,
        onReturn,
      }: {
        provider: string | null;
        onReturn: (provider: string) => void;
      }) => useConnectionReturn(provider, onReturn),
      {
        initialProps: {
          provider: null as string | null,
          onReturn: firstCallback,
        },
      },
    );

    expect(firstCallback).not.toHaveBeenCalled();

    rerender({ provider: "github", onReturn: firstCallback });
    expect(firstCallback).toHaveBeenCalledTimes(1);
    expect(firstCallback).toHaveBeenCalledWith("github");

    // Unrelated rerender with a fresh callback identity must not re-run for the same provider.
    rerender({ provider: "github", onReturn: secondCallback });
    expect(firstCallback).toHaveBeenCalledTimes(1);
    expect(secondCallback).not.toHaveBeenCalled();

    // A new provider runs using the latest callback.
    rerender({ provider: "slack", onReturn: thirdCallback });
    expect(thirdCallback).toHaveBeenCalledTimes(1);
    expect(thirdCallback).toHaveBeenCalledWith("slack");
  });
});
