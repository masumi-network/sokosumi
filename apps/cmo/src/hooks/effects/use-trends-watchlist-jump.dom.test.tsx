// @vitest-environment happy-dom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTrendsWatchlistJump } from "./use-trends-watchlist-jump";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "/trends");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.replaceState(null, "", "/trends");
  vi.unstubAllGlobals();
});

function Harness({
  onHashMatch,
  focusSeq,
  watchlistVisible,
}: {
  onHashMatch: () => void;
  focusSeq: number;
  watchlistVisible: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useTrendsWatchlistJump({
    hash: "#trend-watchlist",
    onHashMatch,
    focusSeq,
    watchlistVisible,
    inputRef,
  });
  return watchlistVisible ? <input ref={inputRef} aria-label="Handle" /> : null;
}

describe("useTrendsWatchlistJump", () => {
  it("triggers onHashMatch on mount and hashchange and focuses the input when requested", async () => {
    window.history.replaceState(null, "", "/trends#trend-watchlist");
    const onHashMatch = vi.fn();

    await act(async () => {
      root.render(
        <Harness
          onHashMatch={onHashMatch}
          focusSeq={0}
          watchlistVisible={false}
        />,
      );
    });
    expect(onHashMatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(
        <Harness
          onHashMatch={onHashMatch}
          focusSeq={1}
          watchlistVisible={true}
        />,
      );
    });
    const input = container.querySelector("input");
    expect(document.activeElement).toBe(input);

    onHashMatch.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("hashchange"));
    });
    expect(onHashMatch).toHaveBeenCalledTimes(1);
  });
});
