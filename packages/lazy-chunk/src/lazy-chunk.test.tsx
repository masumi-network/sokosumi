import { act, cleanup, render, screen } from "@testing-library/react";
import { type ComponentType, lazy, useEffect } from "react";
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

describe("lazyChunk", () => {
  it("renders a preloaded chunk in the same pass, without the loading frame", async () => {
    const load = vi.fn(async () => View);
    const chunk = lazyChunk(
      lazy(() => load().then((component) => ({ default: component }))),
      load,
    );
    expect(chunk.ready()).toBe(false);
    await chunk.preload();
    expect(chunk.ready()).toBe(true);

    render(
      <ChunkBoundary
        chunks={[chunk]}
        loading={<p>Loading</p>}
        fallback={() => null}
      >
        <chunk.Component name="Calendar" />
      </ChunkBoundary>,
    );
    expect(screen.queryByText("Loading")).toBeNull();
    expect(screen.getByText("Calendar")).toBeTruthy();
  });

  it("keeps what a mounted view first rendered when a preload lands later", async () => {
    const mounts = vi.fn();
    function Counting({ name }: { name: string }) {
      useEffect(() => mounts(), []);
      return <p>{name}</p>;
    }
    const load = vi.fn(async () => Counting);
    const chunk = lazyChunk(Counting, load);

    const view = render(<chunk.Component name="Calendar" />);
    await act(() => chunk.preload());
    view.rerender(<chunk.Component name="Calendar, again" />);

    expect(screen.getByText("Calendar, again")).toBeTruthy();
    expect(mounts).toHaveBeenCalledTimes(1);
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
