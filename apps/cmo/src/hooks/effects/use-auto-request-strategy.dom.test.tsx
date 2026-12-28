// @vitest-environment happy-dom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAutoRequestStrategy } from "./use-auto-request-strategy";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function Harness({
  enabled,
  projectId,
  run,
}: {
  enabled: boolean;
  projectId: string;
  run: () => void;
}) {
  const attemptedRef = useRef<string | null>(null);
  useAutoRequestStrategy(enabled, projectId, attemptedRef, run);
  return null;
}

describe("useAutoRequestStrategy", () => {
  it("runs once per project when enabled and re-runs only when the project changes", async () => {
    const run = vi.fn();

    await act(async () => {
      root.render(<Harness enabled={false} projectId="p1" run={run} />);
    });
    expect(run).not.toHaveBeenCalled();

    await act(async () => {
      root.render(<Harness enabled={true} projectId="p1" run={run} />);
    });
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(<Harness enabled={true} projectId="p1" run={run} />);
    });
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(<Harness enabled={true} projectId="p2" run={run} />);
    });
    expect(run).toHaveBeenCalledTimes(2);
  });
});
