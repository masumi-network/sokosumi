// @vitest-environment happy-dom

import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLatestRef } from "./use-latest-ref";

describe("useLatestRef (CMO)", () => {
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

  it("keeps the same ref object and updates its current value before sibling layout effects", async () => {
    const refs: unknown[] = [];
    const observed: string[] = [];

    function Probe({ value }: { value: string }) {
      const ref = useLatestRef(value);
      refs.push(ref);
      useLayoutEffect(() => {
        observed.push(ref.current);
      });
      return null;
    }

    await act(async () => root.render(<Probe value="first" />));
    await act(async () => root.render(<Probe value="second" />));

    expect(refs[0]).toBe(refs[1]);
    expect(observed).toEqual(["first", "second"]);
  });
});
