import { act, cleanup, render, screen } from "@testing-library/react";
import { type ComponentType, lazy } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChunkBoundary, lazyChunk, preloadChunk } from "./lazy-chunk.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function View({ name }: { name: string }) {
  return <p>{name}</p>;
}

/** A chunk whose first load fails, the way a dropped connection or a stale deploy does, and whose later loads work. */
function flakyChunk() {
  const load = vi
    .fn<() => Promise<ComponentType<{ name: string }>>>()
    .mockRejectedValueOnce(new Error("chunk failed"))
    .mockResolvedValue(View);
  const initial = lazy(() =>
    load().then((component) => ({ default: component })),
  );
  return { chunk: lazyChunk(initial, load), load };
}

function Boundary({
  chunk,
  onError,
}: {
  chunk: ReturnType<typeof flakyChunk>["chunk"];
  onError?: () => void;
}) {
  return (
    <ChunkBoundary
      chunks={[chunk]}
      loading={<p>Loading</p>}
      fallback={(retry) => (
        <button type="button" onClick={retry}>
          Try again
        </button>
      )}
      onError={onError}
    >
      <chunk.Component name="Calendar" />
    </ChunkBoundary>
  );
}

describe("ChunkBoundary", () => {
  it("shows the loading frame, then the fallback when the chunk fails, and loads it again on retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { chunk, load } = flakyChunk();
    const onError = vi.fn();

    render(<Boundary chunk={chunk} onError={onError} />);
    expect(screen.getByText("Loading")).toBeTruthy();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(onError).toHaveBeenCalledTimes(1);

    await act(async () => retry.click());
    expect(await screen.findByText("Calendar")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("loads a failed chunk afresh when the boundary mounts again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { chunk, load } = flakyChunk();

    const first = render(<Boundary chunk={chunk} />);
    await screen.findByRole("button", { name: "Try again" });
    first.unmount();

    render(<Boundary chunk={chunk} />);
    expect(await screen.findByText("Calendar")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("preloadChunk", () => {
  it("swallows a load that rejects or throws", async () => {
    await expect(
      preloadChunk(() => Promise.reject(new Error("offline"))),
    ).resolves.toBeUndefined();
    await expect(
      preloadChunk(() => {
        throw new Error("offline");
      }),
    ).resolves.toBeUndefined();
  });
});
