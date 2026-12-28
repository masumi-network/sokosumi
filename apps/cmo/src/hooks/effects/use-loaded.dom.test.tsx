// @vitest-environment happy-dom

import { Activity, act, type Dispatch, type SetStateAction } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type UseLoadedOptions, useLoaded } from "./use-loaded";

describe("useLoaded (CMO)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let seen: {
    value: string | null;
    setValue: Dispatch<SetStateAction<string | null>>;
    loading: boolean;
    failed: boolean;
    reload: () => void;
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function Probe({
    load,
    options,
  }: {
    load: (() => Promise<string | null>) | null | undefined;
    options?: UseLoadedOptions;
  }) {
    seen = useLoaded(load, options);
    return null;
  }

  it("loads on mount, again on reload, exposes setValue, and marks failure on null or rejection", async () => {
    const load = vi.fn(async () => "pictures");
    await act(async () => root.render(<Probe load={load} />));
    expect(seen.value).toBe("pictures");
    expect(seen.loading).toBe(false);
    expect(seen.failed).toBe(false);

    await act(async () => seen.setValue("updated"));
    expect(seen.value).toBe("updated");

    await act(async () => seen.reload());
    expect(load).toHaveBeenCalledTimes(2);
    expect(seen.value).toBe("pictures");

    const empty = async () => null;
    await act(async () => root.render(<Probe load={empty} />));
    expect(seen.failed).toBe(true);
    expect(seen.loading).toBe(false);

    const rejecting = async () => {
      throw new Error("boom");
    };
    await act(async () => root.render(<Probe load={rejecting} />));
    expect(seen.failed).toBe(true);
    expect(seen.loading).toBe(false);
  });

  it("skips loading when load is null or undefined", async () => {
    await act(async () => root.render(<Probe load={null} />));
    expect(seen.value).toBeNull();
    expect(seen.loading).toBe(false);
    expect(seen.failed).toBe(false);

    await act(async () => root.render(<Probe load={undefined} />));
    expect(seen.value).toBeNull();
    expect(seen.loading).toBe(false);
    expect(seen.failed).toBe(false);
  });

  it("drops a load that a newer one overtook, or after unmount or Activity hide", async () => {
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    const third = Promise.withResolvers<string>();

    await act(async () =>
      root.render(
        <Activity mode="visible">
          <Probe load={() => first.promise} />
        </Activity>,
      ),
    );
    await act(async () =>
      root.render(
        <Activity mode="visible">
          <Probe load={() => second.promise} />
        </Activity>,
      ),
    );
    await act(async () => {
      first.resolve("old");
      await Promise.resolve();
    });
    expect(seen.value).toBeNull();

    await act(async () =>
      root.render(
        <Activity mode="hidden">
          <Probe load={() => second.promise} />
        </Activity>,
      ),
    );
    await act(async () => {
      second.resolve("hidden");
      await Promise.resolve();
    });
    expect(seen.value).toBeNull();

    await act(async () =>
      root.render(
        <Activity mode="visible">
          <Probe load={() => third.promise} />
        </Activity>,
      ),
    );
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => {
      third.resolve("unmounted");
      await Promise.resolve();
    });
    expect(seen.value).toBeNull();
  });

  it("clears value immediately during render when resetOnChange is true and load or resetKey changes", async () => {
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    const load = vi
      .fn<() => Promise<string | null>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const snapshots: Array<{ value: string | null; loading: boolean }> = [];

    function TrackingProbe({ resetKey }: { resetKey: string }) {
      const state = useLoaded(load, { resetKey, resetOnChange: true });
      seen = state;
      snapshots.push({ value: state.value, loading: state.loading });
      return null;
    }

    await act(async () => root.render(<TrackingProbe resetKey="p-1" />));
    expect(seen.loading).toBe(true);
    expect(seen.value).toBeNull();

    await act(async () => {
      first.resolve("project 1");
      await Promise.resolve();
    });
    expect(seen.loading).toBe(false);
    expect(seen.value).toBe("project 1");

    snapshots.length = 0;
    await act(async () => root.render(<TrackingProbe resetKey="p-2" />));
    // Even the very first render under p-2 must not show p-1's value.
    expect(snapshots[0]).toEqual({ value: null, loading: true });
    expect(seen.value).toBeNull();
    expect(seen.loading).toBe(true);

    await act(async () => {
      second.resolve("project 2");
      await Promise.resolve();
    });
    expect(seen.value).toBe("project 2");
    expect(seen.loading).toBe(false);
  });
});
