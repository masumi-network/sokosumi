import { PassThrough } from "node:stream";
import { render } from "ink";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CmoHarness } from "../src/harness/engine.js";
import { useCusoWait } from "../src/onboarding/steps/use-cuso-wait.js";

afterEach(() => {
  vi.useRealTimers();
});

it("retries 3 s after an error, waits again until done, and aborts on unmount", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const callTool = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ data: { reached: false } })
    .mockResolvedValueOnce({ data: { reached: true } })
    .mockReturnValue(new Promise(() => {}));
  const harness: CmoHarness = Object.create(CmoHarness.prototype, {
    client: { value: { callTool } },
  });
  const onRefresh = vi.fn(async () => null);
  const onError = vi.fn();
  const isDone = vi.fn((_next: unknown, reached: boolean) => reached);

  function Probe({ projectId }: { projectId: string }) {
    useCusoWait({
      harness,
      projectId,
      target: "subscription",
      enabled: true,
      onRefresh,
      isDone,
      onError,
    });
    return null;
  }

  const stdout = new PassThrough() as PassThrough & NodeJS.WriteStream;
  const instance = render(createElement(Probe, { projectId: "one" }), {
    debug: true,
    stdout,
    patchConsole: false,
  });
  try {
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("offline"));
    await vi.advanceTimersByTimeAsync(2_900);
    expect(callTool).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(isDone).toHaveBeenCalledTimes(2));
    expect(callTool).toHaveBeenCalledTimes(3);
    expect(onRefresh).toHaveBeenCalledTimes(2);

    instance.rerender(createElement(Probe, { projectId: "two" }));
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledTimes(4));
    const signal: AbortSignal = callTool.mock.lastCall?.[2].signal;
    expect(signal.aborted).toBe(false);
    instance.unmount();
    expect(signal.aborted).toBe(true);
  } finally {
    instance.unmount();
    instance.cleanup();
  }
});
