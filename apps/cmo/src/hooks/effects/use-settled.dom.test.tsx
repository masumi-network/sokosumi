// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSettled } from "./use-settled";

describe("useSettled (CMO)", () => {
  let container: HTMLDivElement;
  let root: Root;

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
    promise,
    onValue,
    onError,
  }: {
    promise: Promise<string> | null;
    onValue: (value: string) => void;
    onError: () => void;
  }) {
    useSettled(promise, onValue, onError);
    return null;
  }

  it("hands on the value of the promise it waits for", async () => {
    const onValue = vi.fn();
    const onError = vi.fn();
    await act(async () =>
      root.render(
        <Probe
          promise={Promise.resolve("month")}
          onValue={onValue}
          onError={onError}
        />,
      ),
    );
    expect(onValue).toHaveBeenCalledExactlyOnceWith("month");
    expect(onError).not.toHaveBeenCalled();
  });

  it("says a rejected promise failed", async () => {
    const onValue = vi.fn();
    const onError = vi.fn();
    await act(async () =>
      root.render(
        <Probe
          promise={Promise.reject(new Error("down"))}
          onValue={onValue}
          onError={onError}
        />,
      ),
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onValue).not.toHaveBeenCalled();
  });

  it("drops a promise replaced before it settled", async () => {
    const onValue = vi.fn();
    let resolveFirst: (value: string) => void = () => undefined;
    const first = new Promise<string>((resolve) => {
      resolveFirst = resolve;
    });
    await act(async () =>
      root.render(
        <Probe promise={first} onValue={onValue} onError={() => undefined} />,
      ),
    );
    await act(async () =>
      root.render(
        <Probe
          promise={Promise.resolve("second")}
          onValue={onValue}
          onError={() => undefined}
        />,
      ),
    );
    await act(async () => resolveFirst("first"));
    expect(onValue).toHaveBeenCalledExactlyOnceWith("second");
  });
});
